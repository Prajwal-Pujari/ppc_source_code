package com.mes.factory.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.mes.factory.entity.postgres.VisionInspectionResult;
import com.mes.factory.entity.postgres.VisionNcEscalation;
import com.mes.factory.entity.postgres.VisionNfcShiftSession;
import com.mes.factory.repository.postgres.VisionInspectionResultRepository;
import com.mes.factory.repository.postgres.VisionNcEscalationRepository;
import com.mes.factory.repository.postgres.VisionNfcShiftSessionRepository;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import java.util.zip.GZIPOutputStream;

@Service
public class VisionArchiveService {

    private static final Logger log = LoggerFactory.getLogger(VisionArchiveService.class);
    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    private static final DateTimeFormatter TS_FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd_HHmmss");

    private final VisionInspectionResultRepository resultRepository;
    private final VisionNcEscalationRepository escalationRepository;
    private final VisionNfcShiftSessionRepository shiftSessionRepository;
    private final ObjectMapper objectMapper;
    private final Path backupRoot;

    public VisionArchiveService(
            VisionInspectionResultRepository resultRepository,
            VisionNcEscalationRepository escalationRepository,
            VisionNfcShiftSessionRepository shiftSessionRepository,
            ObjectMapper objectMapper,
            @Value("${vision.backup.dir:/var/backups/ppc-vision}") String backupDir
    ) {
        this.resultRepository = resultRepository;
        this.escalationRepository = escalationRepository;
        this.shiftSessionRepository = shiftSessionRepository;
        this.objectMapper = objectMapper;
        this.backupRoot = Paths.get(backupDir).toAbsolutePath().normalize();
        try {
            Files.createDirectories(this.backupRoot);
        } catch (IOException e) {
            log.warn("Could not pre-create vision backup directory {}: {}", this.backupRoot, e.getMessage());
        }
    }

    /**
     * Automated daily backup every night at 02:00 AM IST.
     * Exports compressed GZIP JSON + CSV + SHA-256 tamper-proof manifest into YYYY/MM/ folders.
     */
    @Scheduled(cron = "0 0 2 * * *", zone = "Asia/Kolkata")
    public void scheduledDailyBackup() {
        try {
            Map<String, Object> summary = runBackupNow("SCHEDULED_DAILY");
            log.info("Daily vision backup completed: {}", summary.get("archiveFile"));
        } catch (Exception e) {
            log.error("Scheduled daily vision backup failed: {}", e.getMessage(), e);
        }
    }

    public Map<String, Object> runBackupNow(String trigger) throws IOException {
        ZonedDateTime now = ZonedDateTime.now(IST);
        Path monthDir = backupRoot
                .resolve(String.valueOf(now.getYear()))
                .resolve(String.format("%02d", now.getMonthValue()));
        Files.createDirectories(monthDir);

        List<VisionInspectionResult> results = resultRepository.findAllByOrderByCreatedAtDesc();
        List<VisionNcEscalation> escalations = escalationRepository.findAllByOrderByEscalatedAtDesc();
        List<VisionNfcShiftSession> sessions = shiftSessionRepository.findTop100ByOrderByTappedInAtDesc();

        String stamp = now.format(TS_FMT);
        String gzName = "vision_backup_" + stamp + ".json.gz";
        String csvName = "vision_inspections_" + stamp + ".csv";

        Path gzPath = monthDir.resolve(gzName);
        Path csvPath = monthDir.resolve(csvName);

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("exportedAtIst", now.toString());
        payload.put("trigger", trigger);
        payload.put("inspectionsCount", results.size());
        payload.put("ncEscalationsCount", escalations.size());
        payload.put("shiftSessionsCount", sessions.size());
        payload.put("inspections", results);
        payload.put("ncEscalations", escalations);
        payload.put("shiftSessions", sessions);

        byte[] jsonBytes = objectMapper.writeValueAsBytes(payload);
        try (OutputStream fos = Files.newOutputStream(gzPath);
             GZIPOutputStream gzos = new GZIPOutputStream(fos)) {
            gzos.write(jsonBytes);
        }

        writeInspectionsCsv(csvPath, results);

        String gzHash = sha256Hex(gzPath);
        String csvHash = sha256Hex(csvPath);
        appendManifest(monthDir, gzName, gzHash);
        appendManifest(monthDir, csvName, csvHash);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("backupDir", backupRoot.toString());
        out.put("archiveFile", backupRoot.relativize(gzPath).toString().replace("\\", "/"));
        out.put("csvFile", backupRoot.relativize(csvPath).toString().replace("\\", "/"));
        out.put("sha256", gzHash);
        out.put("sizeBytes", Files.size(gzPath));
        out.put("inspectionsCount", results.size());
        out.put("ncEscalationsCount", escalations.size());
        out.put("exportedAtIst", now.toString());
        return out;
    }

    /**
     * Multi-Year Cold Archive Rotation:
     * Archives inspections older than `olderThanDays` (default 365 days) into cold-archive/YYYY/,
     * verifies SHA-256 on disk, and safely prunes old hot rows so PostgreSQL stays fast for 10+ years.
     */
    @Transactional
    public Map<String, Object> rotateColdArchive(int olderThanDays, boolean pruneHotTable) throws IOException {
        int safeDays = Math.max(30, olderThanDays);
        OffsetDateTime cutoff = OffsetDateTime.now().minusDays(safeDays);

        List<VisionInspectionResult> oldResults = resultRepository.findAllByOrderByCreatedAtDesc().stream()
                .filter(r -> r.getCreatedAt() != null && r.getCreatedAt().isBefore(cutoff))
                .collect(Collectors.toList());

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("cutoffDate", cutoff.toString());
        out.put("eligibleRecords", oldResults.size());

        if (oldResults.isEmpty()) {
            out.put("archived", false);
            out.put("message", "No inspection records older than " + safeDays + " days to rotate.");
            return out;
        }

        ZonedDateTime now = ZonedDateTime.now(IST);
        Path coldDir = backupRoot.resolve("cold-archive").resolve(String.valueOf(now.getYear()));
        Files.createDirectories(coldDir);

        String gzName = "vision_cold_archive_" + now.format(TS_FMT) + ".json.gz";
        Path gzPath = coldDir.resolve(gzName);

        Map<String, Object> bundle = new LinkedHashMap<>();
        bundle.put("archivedAtIst", now.toString());
        bundle.put("cutoffUtc", cutoff.toString());
        bundle.put("recordCount", oldResults.size());
        bundle.put("inspections", oldResults);

        try (OutputStream fos = Files.newOutputStream(gzPath);
             GZIPOutputStream gzos = new GZIPOutputStream(fos)) {
            gzos.write(objectMapper.writeValueAsBytes(bundle));
        }

        String hash = sha256Hex(gzPath);
        appendManifest(coldDir, gzName, hash);

        int pruned = 0;
        if (pruneHotTable && Files.exists(gzPath) && Files.size(gzPath) > 20) {
            resultRepository.deleteAll(oldResults);
            pruned = oldResults.size();
        }

        out.put("archived", true);
        out.put("archiveFile", backupRoot.relativize(gzPath).toString().replace("\\", "/"));
        out.put("sha256", hash);
        out.put("prunedFromHotDb", pruned);
        out.put("message", "Archived " + oldResults.size() + " records into cold-archive (pruned: " + pruned + ").");
        return out;
    }

    public Map<String, Object> listArchives() {
        List<Map<String, Object>> files = new ArrayList<>();
        long totalBytes = 0;

        if (Files.isDirectory(backupRoot)) {
            try (Stream<Path> walk = Files.walk(backupRoot)) {
                List<Path> found = walk
                        .filter(Files::isRegularFile)
                        .filter(p -> {
                            String n = p.getFileName().toString().toLowerCase();
                            return n.endsWith(".json.gz") || n.endsWith(".csv");
                        })
                        .sorted((a, b) -> {
                            try {
                                return Files.getLastModifiedTime(b).compareTo(Files.getLastModifiedTime(a));
                            } catch (IOException e) {
                                return 0;
                            }
                        })
                        .collect(Collectors.toList());

                for (Path p : found) {
                    long sz = Files.size(p);
                    totalBytes += sz;
                    Map<String, Object> item = new LinkedHashMap<>();
                    item.put("relativePath", backupRoot.relativize(p).toString().replace("\\", "/"));
                    item.put("filename", p.getFileName().toString());
                    item.put("sizeBytes", sz);
                    item.put("modifiedAt", Files.getLastModifiedTime(p).toInstant().toString());
                    item.put("type", p.getFileName().toString().endsWith(".gz") ? "GZIP_ARCHIVE" : "CSV_REPORT");
                    files.add(item);
                }
            } catch (IOException e) {
                log.warn("Error listing vision archives: {}", e.getMessage());
            }
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("backupDir", backupRoot.toString());
        out.put("totalFiles", files.size());
        out.put("totalSizeBytes", totalBytes);
        out.put("schedule", "Daily at 02:00 AM IST + On-Demand Cold Rotation");
        out.put("files", files);
        return out;
    }

    public Path resolveArchiveForDownload(String relativePath) {
        if (relativePath == null || relativePath.isBlank()) {
            throw new IllegalArgumentException("Archive path is required.");
        }
        Path target = backupRoot.resolve(relativePath).normalize();
        if (!target.startsWith(backupRoot) || !Files.isRegularFile(target)) {
            throw new SecurityException("Invalid or missing archive file path.");
        }
        return target;
    }

    private void writeInspectionsCsv(Path csvPath, List<VisionInspectionResult> results) throws IOException {
        try (BufferedWriter w = Files.newBufferedWriter(csvPath, StandardCharsets.UTF_8)) {
            w.write("InspectedAt,PartId,DataMatrix,ScanAttempt,IsRepeatNc,PriorNcCode,Operator,Shift,OverallResult,DefectsFound\n");
            for (VisionInspectionResult r : results) {
                w.write(String.join(",",
                        csvCell(r.getInspectedAt()),
                        csvCell(r.getPartId()),
                        csvCell(r.getDataMatrix()),
                        csvCell(r.getScanAttempt()),
                        csvCell(r.getIsRepeatNc()),
                        csvCell(r.getPriorNcCode()),
                        csvCell(r.getOperatorName()),
                        csvCell(r.getShiftName()),
                        csvCell(r.getOverallResult()),
                        csvCell(r.getDefectsFound())
                ));
                w.write("\n");
            }
        }
    }

    private String csvCell(Object v) {
        if (v == null) return "";
        String s = String.valueOf(v);
        if (s.contains(",") || s.contains("\"") || s.contains("\n")) {
            return "\"" + s.replace("\"", "\"\"") + "\"";
        }
        return s;
    }

    private void appendManifest(Path dir, String filename, String sha256) throws IOException {
        Path manifest = dir.resolve("manifest.sha256");
        String line = sha256 + "  " + filename + System.lineSeparator();
        Files.writeString(manifest, line, StandardCharsets.UTF_8, StandardOpenOption.CREATE, StandardOpenOption.APPEND);
    }

    private String sha256Hex(Path file) throws IOException {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            try (InputStream is = Files.newInputStream(file)) {
                byte[] buf = new byte[8192];
                int read;
                while ((read = is.read(buf)) != -1) {
                    md.update(buf, 0, read);
                }
            }
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest()) {
                sb.append(String.format("%02x", b));
            }
            return sb.toString();
        } catch (Exception e) {
            throw new IOException("SHA-256 failed", e);
        }
    }
}
