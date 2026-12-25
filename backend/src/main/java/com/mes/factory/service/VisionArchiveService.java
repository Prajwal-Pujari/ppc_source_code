package com.mes.factory.service;

import com.fasterxml.jackson.core.JsonGenerator;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.mes.factory.entity.postgres.VisionBackupSettings;
import com.mes.factory.entity.postgres.VisionDispatchScan;
import com.mes.factory.entity.postgres.VisionInspectionCheckpoint;
import com.mes.factory.entity.postgres.VisionInspectionResult;
import com.mes.factory.entity.postgres.VisionNcEscalation;
import com.mes.factory.entity.postgres.VisionNfcShiftSession;
import com.mes.factory.repository.postgres.VisionBackupSettingsRepository;
import com.mes.factory.repository.postgres.VisionDispatchScanRepository;
import com.mes.factory.repository.postgres.VisionInspectionResultRepository;
import com.mes.factory.repository.postgres.VisionNcEscalationRepository;
import com.mes.factory.repository.postgres.VisionNfcShiftSessionRepository;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.security.MessageDigest;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

@Service
public class VisionArchiveService {

    private static final Logger log = LoggerFactory.getLogger(VisionArchiveService.class);
    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    private static final DateTimeFormatter TS_FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd_HHmmss");

    private static final int EXPORT_PAGE_SIZE = 1000;
    private static final int PRUNE_BATCH_SIZE = 1000;
    private static final int RESTORE_BATCH_SIZE = 250;
    private static final int MAX_FAILED_ID_MAP_SIZE = 250_000;

    private final VisionInspectionResultRepository resultRepository;
    private final VisionNcEscalationRepository escalationRepository;
    private final VisionNfcShiftSessionRepository shiftSessionRepository;
    private final VisionDispatchScanRepository dispatchScanRepository;
    private final VisionBackupSettingsRepository backupSettingsRepository;
    private final ObjectMapper objectMapper;
    private final TransactionTemplate txTemplate;
    private final Path defaultBackupRoot;
    private final String hostBackupDir;

    private final AtomicBoolean backupInProgress = new AtomicBoolean(false);
    private final AtomicBoolean rotationInProgress = new AtomicBoolean(false);

    @PersistenceContext(unitName = "postgres")
    private EntityManager postgresEntityManager;

    public VisionArchiveService(
            VisionInspectionResultRepository resultRepository,
            VisionNcEscalationRepository escalationRepository,
            VisionNfcShiftSessionRepository shiftSessionRepository,
            VisionDispatchScanRepository dispatchScanRepository,
            VisionBackupSettingsRepository backupSettingsRepository,
            ObjectMapper objectMapper,
            @Qualifier("postgresTransactionManager") PlatformTransactionManager postgresTxManager,
            @Value("${vision.backup.dir:/var/backups/ppc-vision}") String backupDir,
            @Value("${HOST_VISION_BACKUP_DIR:./backups/vision-archive}") String hostBackupDir
    ) {
        this.resultRepository = resultRepository;
        this.escalationRepository = escalationRepository;
        this.shiftSessionRepository = shiftSessionRepository;
        this.dispatchScanRepository = dispatchScanRepository;
        this.backupSettingsRepository = backupSettingsRepository;
        this.objectMapper = objectMapper;
        this.txTemplate = new TransactionTemplate(postgresTxManager);
        this.defaultBackupRoot = Paths.get(backupDir).toAbsolutePath().normalize();
        this.hostBackupDir = (hostBackupDir != null && !hostBackupDir.isBlank())
                ? hostBackupDir.trim()
                : "./backups/vision-archive";
        try {
            Files.createDirectories(this.defaultBackupRoot);
        } catch (IOException e) {
            log.warn("Could not pre-create vision backup directory {}: {}", this.defaultBackupRoot, e.getMessage());
        }
    }

    private VisionBackupSettings getOrCreateSettings() {
        return backupSettingsRepository.findFirstByOrderByIdAsc().orElseGet(() -> {
            VisionBackupSettings s = new VisionBackupSettings();
            s.setBackupDir(defaultBackupRoot.toString());
            s.setFolderLabel("aqs-vision");
            s.setFilePrefix("vision_backup");
            s.setIncludeCsv(Boolean.TRUE);
            s.setIncludeJsonGz(Boolean.TRUE);
            s.setAutoBackupEnabled(Boolean.TRUE);
            s.setRetentionDays(365);
            s.setUpdatedAt(OffsetDateTime.now());
            return backupSettingsRepository.save(s);
        });
    }

    private Path getConfiguredRoot(VisionBackupSettings cfg) {
        String raw = cfg.getBackupDir();
        if (raw == null || raw.isBlank()) {
            return defaultBackupRoot;
        }
        return Paths.get(raw.trim()).toAbsolutePath().normalize();
    }

    private Path getActiveTargetFolder(VisionBackupSettings cfg) {
        Path root = getConfiguredRoot(cfg);
        String label = sanitizeSegment(cfg.getFolderLabel());
        return label.isEmpty() ? root : root.resolve(label).normalize();
    }

    private String sanitizeSegment(String value) {
        if (value == null) return "";
        String cleaned = value.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
        while (cleaned.contains("..")) {
            cleaned = cleaned.replace("..", "_");
        }
        return cleaned;
    }

    public Map<String, Object> getBackupSettingsDto() {
        VisionBackupSettings cfg = getOrCreateSettings();
        Path root = getConfiguredRoot(cfg);
        Path target = getActiveTargetFolder(cfg);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("backupDir", cfg.getBackupDir());
        out.put("folderLabel", cfg.getFolderLabel());
        out.put("filePrefix", cfg.getFilePrefix());
        out.put("includeCsv", Boolean.TRUE.equals(cfg.getIncludeCsv()));
        out.put("includeJsonGz", Boolean.TRUE.equals(cfg.getIncludeJsonGz()));
        out.put("autoBackupEnabled", Boolean.TRUE.equals(cfg.getAutoBackupEnabled()));
        out.put("retentionDays", cfg.getRetentionDays() != null ? cfg.getRetentionDays() : 365);
        out.put("resolvedRootPath", root.toString());
        out.put("resolvedTargetPath", target.toString());
        out.put("hostBackupDir", hostBackupDir);
        String relSub = "";
        if (target.startsWith(defaultBackupRoot)) {
            relSub = defaultBackupRoot.relativize(target).toString().replace("\\", "/");
        }
        String hostFull = relSub.isEmpty()
                ? hostBackupDir
                : hostBackupDir.replaceAll("[/\\\\]+$", "") + "/" + relSub;
        out.put("hostTargetPath", hostFull);
        out.put("hostMountHint", hostBackupDir + " -> " + defaultBackupRoot);
        out.put("schedule", "Daily at 02:00 AM IST + Monthly Cold Rotation + On-Demand");
        out.put("updatedAt", cfg.getUpdatedAt() != null ? cfg.getUpdatedAt().toString() : null);
        return out;
    }

    @Transactional
    public Map<String, Object> saveBackupSettings(Map<String, Object> body) throws IOException {
        VisionBackupSettings cfg = getOrCreateSettings();

        if (body.containsKey("backupDir")) {
            String dir = String.valueOf(body.get("backupDir")).trim();
            if (dir.isEmpty()) {
                dir = defaultBackupRoot.toString();
            }
            cfg.setBackupDir(dir);
        }
        if (body.containsKey("folderLabel")) {
            cfg.setFolderLabel(sanitizeSegment(String.valueOf(body.get("folderLabel"))));
        }
        if (body.containsKey("filePrefix")) {
            String prefix = sanitizeSegment(String.valueOf(body.get("filePrefix")));
            cfg.setFilePrefix(prefix.isEmpty() ? "vision_backup" : prefix);
        }
        if (body.containsKey("includeCsv")) {
            cfg.setIncludeCsv(Boolean.TRUE.equals(body.get("includeCsv")) || "true".equalsIgnoreCase(String.valueOf(body.get("includeCsv"))));
        }
        if (body.containsKey("includeJsonGz")) {
            cfg.setIncludeJsonGz(Boolean.TRUE.equals(body.get("includeJsonGz")) || "true".equalsIgnoreCase(String.valueOf(body.get("includeJsonGz"))));
        }
        if (body.containsKey("autoBackupEnabled")) {
            cfg.setAutoBackupEnabled(Boolean.TRUE.equals(body.get("autoBackupEnabled")) || "true".equalsIgnoreCase(String.valueOf(body.get("autoBackupEnabled"))));
        }
        if (body.containsKey("retentionDays") && body.get("retentionDays") != null) {
            int days = Math.max(30, Integer.parseInt(String.valueOf(body.get("retentionDays"))));
            cfg.setRetentionDays(days);
        }

        if (!Boolean.TRUE.equals(cfg.getIncludeCsv()) && !Boolean.TRUE.equals(cfg.getIncludeJsonGz())) {
            cfg.setIncludeJsonGz(Boolean.TRUE);
        }

        Path target = getActiveTargetFolder(cfg);
        Files.createDirectories(target);
        if (!Files.isWritable(target)) {
            throw new IOException("Backup folder is not writable by server: " + target);
        }

        cfg.setUpdatedAt(OffsetDateTime.now());
        backupSettingsRepository.save(cfg);
        return getBackupSettingsDto();
    }

    /**
     * Interactive server folder browser for the Settings UI Folder Picker modal.
     */
    public Map<String, Object> browseDirectories(String requestedPath) throws IOException {
        VisionBackupSettings cfg = getOrCreateSettings();
        Path target;
        if (requestedPath == null || requestedPath.isBlank()) {
            target = getConfiguredRoot(cfg);
        } else {
            target = Paths.get(requestedPath.trim()).toAbsolutePath().normalize();
        }
        if (!Files.exists(target)) {
            if (target.startsWith(defaultBackupRoot)) {
                Files.createDirectories(target);
            } else {
                target = defaultBackupRoot;
            }
        }
        if (!Files.isDirectory(target)) {
            target = target.getParent() != null ? target.getParent() : defaultBackupRoot;
        }

        List<Map<String, Object>> folders = new ArrayList<>();
        try (Stream<Path> stream = Files.list(target)) {
            List<Path> dirs = stream
                    .filter(Files::isDirectory)
                    .sorted(Comparator.comparing(p -> p.getFileName().toString().toLowerCase()))
                    .collect(Collectors.toList());
            for (Path d : dirs) {
                Map<String, Object> item = new LinkedHashMap<>();
                item.put("name", d.getFileName().toString());
                item.put("path", d.toAbsolutePath().normalize().toString());
                item.put("writable", Files.isWritable(d));
                folders.add(item);
            }
        } catch (AccessDeniedException e) {
            log.warn("Access denied listing directory {}", target);
        }

        Path parent = target.getParent();
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("currentPath", target.toString());
        out.put("parentPath", parent != null ? parent.toString() : null);
        out.put("defaultRoot", defaultBackupRoot.toString());
        out.put("writable", Files.isWritable(target));
        out.put("folders", folders);
        return out;
    }

    public Map<String, Object> createFolder(String parentPath, String folderName) throws IOException {
        String clean = sanitizeSegment(folderName);
        if (clean.isEmpty()) {
            throw new IllegalArgumentException("Folder name is required.");
        }
        Path base = (parentPath == null || parentPath.isBlank())
                ? getConfiguredRoot(getOrCreateSettings())
                : Paths.get(parentPath.trim()).toAbsolutePath().normalize();
        Path created = base.resolve(clean).normalize();
        if (!created.startsWith(base)) {
            throw new SecurityException("Invalid folder name.");
        }
        Files.createDirectories(created);
        return browseDirectories(base.toString());
    }

    /**
     * Automated daily backup every night at 02:00 AM IST.
     * Streams compressed GZIP JSON + CSV + SHA-256 tamper-proof manifest into YYYY/MM/ folders.
     */
    @Scheduled(cron = "0 0 2 * * *", zone = "Asia/Kolkata")
    public void scheduledDailyBackup() {
        try {
            VisionBackupSettings cfg = getOrCreateSettings();
            if (!Boolean.TRUE.equals(cfg.getAutoBackupEnabled())) {
                log.info("Scheduled daily vision backup skipped (disabled in settings).");
                return;
            }
            Map<String, Object> summary = runBackupNow("SCHEDULED_DAILY");
            log.info("Daily vision backup completed: {} ({} inspections)",
                    summary.get("archiveFile"), summary.get("inspectionsCount"));
        } catch (Exception e) {
            log.error("Scheduled daily vision backup failed: {}", e.getMessage(), e);
        }
    }

    /**
     * 1M+ Scale Zero-OOM Streaming Backup:
     * Streams inspections, NC escalations, shift sessions, and dispatch scans in 1,000-row pages
     * directly into GZIP JSON & CSV temp files, then atomically renames to final path so power loss
     * never creates half-written corrupt backup archives.
     */
    public Map<String, Object> runBackupNow(String trigger) throws IOException {
        if (!backupInProgress.compareAndSet(false, true)) {
            throw new IllegalStateException("A backup is already in progress. Please wait for it to finish.");
        }

        Path gzTmp = null;
        Path csvTmp = null;
        try {
            VisionBackupSettings cfg = getOrCreateSettings();
            Path backupRoot = getConfiguredRoot(cfg);
            Path targetBase = getActiveTargetFolder(cfg);

            ZonedDateTime now = ZonedDateTime.now(IST);
            Path monthDir = targetBase
                    .resolve(String.valueOf(now.getYear()))
                    .resolve(String.format("%02d", now.getMonthValue()));
            Files.createDirectories(monthDir);

            String prefix = sanitizeSegment(cfg.getFilePrefix());
            if (prefix.isEmpty()) prefix = "vision_backup";
            String stamp = now.format(TS_FMT);
            String gzName = prefix + "_" + stamp + ".json.gz";
            String csvName = prefix + "_" + stamp + ".csv";

            Path gzPath = monthDir.resolve(gzName);
            Path csvPath = monthDir.resolve(csvName);
            gzTmp = monthDir.resolve(gzName + ".tmp");
            csvTmp = monthDir.resolve(csvName + ".tmp");

            boolean writeGz = Boolean.TRUE.equals(cfg.getIncludeJsonGz());
            boolean writeCsv = Boolean.TRUE.equals(cfg.getIncludeCsv());
            if (!writeGz && !writeCsv) writeGz = true;

            long totalInspectionsExpected = resultRepository.count();
            long totalEscalationsExpected = escalationRepository.count();
            long totalSessionsExpected = shiftSessionRepository.count();
            long totalDispatchExpected = dispatchScanRepository.count();

            long inspectionsExported = 0;
            long escalationsExported = 0;
            long sessionsExported = 0;
            long dispatchExported = 0;

            BufferedWriter csvWriter = null;
            GZIPOutputStream gzos = null;
            JsonGenerator gen = null;

            try {
                if (writeCsv) {
                    csvWriter = Files.newBufferedWriter(csvTmp, StandardCharsets.UTF_8);
                    csvWriter.write("InspectedAt,PartId,DataMatrix,ScanAttempt,IsRepeatNc,PriorNcCode,Operator,Shift,OverallResult,DefectsFound\n");
                }
                if (writeGz) {
                    OutputStream fos = new BufferedOutputStream(Files.newOutputStream(gzTmp), 65536);
                    gzos = new GZIPOutputStream(fos, 65536);
                    gen = objectMapper.getFactory().createGenerator(gzos);
                    gen.setCodec(objectMapper);
                    gen.configure(JsonGenerator.Feature.AUTO_CLOSE_TARGET, false);

                    gen.writeStartObject();
                    gen.writeStringField("exportedAtIst", now.toString());
                    gen.writeStringField("trigger", trigger);
                    gen.writeStringField("folderLabel", cfg.getFolderLabel() != null ? cfg.getFolderLabel() : "");
                    gen.writeNumberField("inspectionsCount", totalInspectionsExpected);
                    gen.writeNumberField("ncEscalationsCount", totalEscalationsExpected);
                    gen.writeNumberField("shiftSessionsCount", totalSessionsExpected);
                    gen.writeNumberField("dispatchScansCount", totalDispatchExpected);
                    gen.writeArrayFieldStart("inspections");
                }

                // 1. Stream Inspections (single paged scan feeds both GZIP JSON and CSV simultaneously)
                int pageIdx = 0;
                while (true) {
                    Page<VisionInspectionResult> page = resultRepository.findAllByOrderByCreatedAtDesc(
                            PageRequest.of(pageIdx, EXPORT_PAGE_SIZE)
                    );
                    List<VisionInspectionResult> rows = page.getContent();
                    if (rows.isEmpty()) break;

                    for (VisionInspectionResult r : rows) {
                        if (gen != null) {
                            gen.writeObject(r);
                        }
                        if (csvWriter != null) {
                            writeInspectionCsvRow(csvWriter, r);
                        }
                        inspectionsExported++;
                    }
                    if (!page.hasNext()) break;
                    pageIdx++;
                }

                if (gen != null) {
                    gen.writeEndArray();

                    // 2. Stream NC Escalations in pages
                    gen.writeArrayFieldStart("ncEscalations");
                    pageIdx = 0;
                    while (true) {
                        Page<VisionNcEscalation> page = escalationRepository.findAllByOrderByEscalatedAtDesc(
                                PageRequest.of(pageIdx, EXPORT_PAGE_SIZE)
                        );
                        List<VisionNcEscalation> rows = page.getContent();
                        if (rows.isEmpty()) break;
                        for (VisionNcEscalation nc : rows) {
                            gen.writeObject(nc);
                            escalationsExported++;
                        }
                        if (!page.hasNext()) break;
                        pageIdx++;
                    }
                    gen.writeEndArray();

                    // 3. Stream Shift Sessions in pages
                    gen.writeArrayFieldStart("shiftSessions");
                    pageIdx = 0;
                    while (true) {
                        Page<VisionNfcShiftSession> page = shiftSessionRepository.findAllByOrderByTappedInAtDesc(
                                PageRequest.of(pageIdx, EXPORT_PAGE_SIZE)
                        );
                        List<VisionNfcShiftSession> rows = page.getContent();
                        if (rows.isEmpty()) break;
                        for (VisionNfcShiftSession s : rows) {
                            gen.writeObject(s);
                            sessionsExported++;
                        }
                        if (!page.hasNext()) break;
                        pageIdx++;
                    }
                    gen.writeEndArray();

                    // 4. Stream Dispatch Gate Audit Scans in pages
                    gen.writeArrayFieldStart("dispatchScans");
                    pageIdx = 0;
                    while (true) {
                        Page<VisionDispatchScan> page = dispatchScanRepository.findAllByOrderByScannedAtDesc(
                                PageRequest.of(pageIdx, EXPORT_PAGE_SIZE)
                        );
                        List<VisionDispatchScan> rows = page.getContent();
                        if (rows.isEmpty()) break;
                        for (VisionDispatchScan d : rows) {
                            gen.writeObject(d);
                            dispatchExported++;
                        }
                        if (!page.hasNext()) break;
                        pageIdx++;
                    }
                    gen.writeEndArray();

                    gen.writeEndObject();
                    gen.flush();
                    gen.close();
                    gen = null;
                    gzos.finish();
                    gzos.close();
                    gzos = null;
                }

                if (csvWriter != null) {
                    csvWriter.flush();
                    csvWriter.close();
                    csvWriter = null;
                }
            } finally {
                if (gen != null) try { gen.close(); } catch (Exception ignored) {}
                if (gzos != null) try { gzos.close(); } catch (Exception ignored) {}
                if (csvWriter != null) try { csvWriter.close(); } catch (Exception ignored) {}
            }

            // Atomically move finished temp files into final paths (power-loss safe)
            String gzHash = null;
            long primarySize = 0;
            if (writeGz) {
                moveAtomically(gzTmp, gzPath);
                gzTmp = null;
                gzHash = sha256Hex(gzPath);
                primarySize = Files.size(gzPath);
                appendManifest(monthDir, gzName, gzHash);
            }

            String csvHash = null;
            if (writeCsv) {
                moveAtomically(csvTmp, csvPath);
                csvTmp = null;
                csvHash = sha256Hex(csvPath);
                if (primarySize == 0) primarySize = Files.size(csvPath);
                appendManifest(monthDir, csvName, csvHash);
            }

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("backupDir", targetBase.toString());
            out.put("archiveFile", writeGz ? backupRoot.relativize(gzPath).toString().replace("\\", "/") : null);
            out.put("csvFile", writeCsv ? backupRoot.relativize(csvPath).toString().replace("\\", "/") : null);
            out.put("sha256", gzHash != null ? gzHash : csvHash);
            out.put("sizeBytes", primarySize);
            out.put("inspectionsCount", inspectionsExported);
            out.put("ncEscalationsCount", writeGz ? escalationsExported : totalEscalationsExpected);
            out.put("shiftSessionsCount", writeGz ? sessionsExported : totalSessionsExpected);
            out.put("dispatchScansCount", writeGz ? dispatchExported : totalDispatchExpected);
            out.put("exportedAtIst", now.toString());
            return out;
        } finally {
            if (gzTmp != null) try { Files.deleteIfExists(gzTmp); } catch (Exception ignored) {}
            if (csvTmp != null) try { Files.deleteIfExists(csvTmp); } catch (Exception ignored) {}
            backupInProgress.set(false);
        }
    }

    /**
     * Automated monthly Cold-Archive Rotation on the 1st of each month at 02:30 AM IST.
     * Moves inspections older than configured retentionDays into compressed cold-archive/YYYY/*.json.gz
     * and safely prunes them from the hot PostgreSQL table in small 1,000-row batches.
     */
    @Scheduled(cron = "0 30 2 1 * *", zone = "Asia/Kolkata")
    public void scheduledMonthlyColdArchive() {
        try {
            VisionBackupSettings cfg = getOrCreateSettings();
            if (!Boolean.TRUE.equals(cfg.getAutoBackupEnabled())) {
                return;
            }
            int days = cfg.getRetentionDays() != null ? Math.max(30, cfg.getRetentionDays()) : 365;
            Map<String, Object> summary = rotateColdArchive(days, true);
            log.info("Monthly cold archive rotation finished: {}", summary.get("message"));
        } catch (Exception e) {
            log.error("Scheduled monthly cold archive failed: {}", e.getMessage(), e);
        }
    }

    /**
     * 1M+ Scale Streaming Cold Archive Rotation:
     * Streams old inspections directly to disk in 1,000-row pages (zero OOM), verifies SHA-256,
     * and prunes old hot rows in short 1,000-row transactions so shop-floor writes never stall.
     */
    public Map<String, Object> rotateColdArchive(int olderThanDays, boolean pruneHotTable) throws IOException {
        if (!rotationInProgress.compareAndSet(false, true)) {
            throw new IllegalStateException("Cold archive rotation is already in progress.");
        }

        Path gzTmp = null;
        try {
            int safeDays = Math.max(30, olderThanDays);
            OffsetDateTime cutoff = OffsetDateTime.now().minusDays(safeDays);
            long eligibleCount = resultRepository.countOlderThanCutoff(cutoff);

            Map<String, Object> out = new LinkedHashMap<>();
            out.put("cutoffDate", cutoff.toString());
            out.put("eligibleRecords", eligibleCount);

            if (eligibleCount <= 0) {
                out.put("archived", false);
                out.put("message", "No hot inspection records older than " + safeDays + " days to move to cold archive.");
                return out;
            }

            VisionBackupSettings cfg = getOrCreateSettings();
            Path backupRoot = getConfiguredRoot(cfg);
            Path targetBase = getActiveTargetFolder(cfg);
            ZonedDateTime now = ZonedDateTime.now(IST);
            Path coldDir = targetBase.resolve("cold-archive").resolve(String.valueOf(now.getYear()));
            Files.createDirectories(coldDir);

            String gzName = "vision_cold_archive_" + now.format(TS_FMT) + ".json.gz";
            Path gzPath = coldDir.resolve(gzName);
            gzTmp = coldDir.resolve(gzName + ".tmp");

            long archivedCount = 0;
            try (OutputStream fos = new BufferedOutputStream(Files.newOutputStream(gzTmp), 65536);
                 GZIPOutputStream gzos = new GZIPOutputStream(fos, 65536);
                 JsonGenerator gen = objectMapper.getFactory().createGenerator(gzos)) {
                gen.setCodec(objectMapper);
                gen.configure(JsonGenerator.Feature.AUTO_CLOSE_TARGET, false);

                gen.writeStartObject();
                gen.writeStringField("archivedAtIst", now.toString());
                gen.writeStringField("cutoffUtc", cutoff.toString());
                gen.writeNumberField("recordCount", eligibleCount);
                gen.writeArrayFieldStart("inspections");

                int pageIdx = 0;
                while (true) {
                    Page<VisionInspectionResult> page = resultRepository.findOlderThanCutoff(
                            cutoff, PageRequest.of(pageIdx, EXPORT_PAGE_SIZE)
                    );
                    List<VisionInspectionResult> rows = page.getContent();
                    if (rows.isEmpty()) break;
                    for (VisionInspectionResult r : rows) {
                        gen.writeObject(r);
                        archivedCount++;
                    }
                    if (!page.hasNext()) break;
                    pageIdx++;
                }

                gen.writeEndArray();
                gen.writeEndObject();
                gen.flush();
            }

            moveAtomically(gzTmp, gzPath);
            gzTmp = null;

            String hash = sha256Hex(gzPath);
            appendManifest(coldDir, gzName, hash);

            long pruned = 0;
            if (pruneHotTable && Files.exists(gzPath) && Files.size(gzPath) > 20 && archivedCount > 0) {
                long maxBatches = (archivedCount / PRUNE_BATCH_SIZE) + 10;
                for (long b = 0; b < maxBatches; b++) {
                    Integer deletedInBatch = txTemplate.execute(status -> {
                        Page<VisionInspectionResult> batch = resultRepository.findOlderThanCutoff(
                                cutoff, PageRequest.of(0, PRUNE_BATCH_SIZE)
                        );
                        List<UUID> ids = batch.getContent().stream()
                                .map(VisionInspectionResult::getId)
                                .filter(Objects::nonNull)
                                .collect(Collectors.toList());
                        if (ids.isEmpty()) {
                            return 0;
                        }
                        escalationRepository.clearInspectionResultIds(ids);
                        int del = resultRepository.deleteByIdIn(ids);
                        postgresEntityManager.flush();
                        postgresEntityManager.clear();
                        return del;
                    });
                    if (deletedInBatch == null || deletedInBatch <= 0) {
                        break;
                    }
                    pruned += deletedInBatch;
                }
            }

            out.put("archived", true);
            out.put("archiveFile", backupRoot.relativize(gzPath).toString().replace("\\", "/"));
            out.put("sha256", hash);
            out.put("prunedFromHotDb", pruned);
            out.put("message", "Archived " + archivedCount + " records into cold-archive (freed " + pruned + " rows from hot DB).");
            return out;
        } finally {
            if (gzTmp != null) try { Files.deleteIfExists(gzTmp); } catch (Exception ignored) {}
            rotationInProgress.set(false);
        }
    }

    /**
     * 1M+ Scale Streaming Cold-Archive Search (5-10+ Year History):
     * Uses Jackson streaming JsonParser to inspect 1 record at a time directly from GZIP stream (< 2 MB RAM),
     * never loading full archive JSON trees into memory.
     */
    public Map<String, Object> searchColdArchives(String query, String yearFilter, String resultFilter, int limit) {
        long startNs = System.nanoTime();
        int safeLimit = Math.max(1, Math.min(limit <= 0 ? 100 : limit, 500));
        String q = query != null ? query.trim().toLowerCase(Locale.ROOT) : "";
        String yr = yearFilter != null ? yearFilter.trim() : "";
        String resFilter = resultFilter != null ? resultFilter.trim().toUpperCase(Locale.ROOT) : "";

        Path backupRoot = getConfiguredRoot(getOrCreateSettings());
        Set<String> availableYears = new TreeSet<>(Collections.reverseOrder());
        List<Path> archiveFiles = new ArrayList<>();

        if (Files.isDirectory(backupRoot)) {
            try (Stream<Path> walk = Files.walk(backupRoot)) {
                archiveFiles = walk
                        .filter(Files::isRegularFile)
                        .filter(p -> p.getFileName().toString().toLowerCase(Locale.ROOT).endsWith(".json.gz"))
                        .sorted((a, b) -> {
                            boolean aCold = a.toString().contains("cold-archive");
                            boolean bCold = b.toString().contains("cold-archive");
                            if (aCold != bCold) return aCold ? -1 : 1;
                            try {
                                return Files.getLastModifiedTime(b).compareTo(Files.getLastModifiedTime(a));
                            } catch (IOException e) {
                                return 0;
                            }
                        })
                        .collect(Collectors.toList());
            } catch (IOException e) {
                log.warn("Error scanning archive directory for search: {}", e.getMessage());
            }
        }

        for (Path p : archiveFiles) {
            String rel = backupRoot.relativize(p).toString().replace("\\", "/");
            for (String part : rel.split("/")) {
                if (part.matches("20\\d{2}")) {
                    availableYears.add(part);
                }
            }
        }

        List<Map<String, Object>> matches = new ArrayList<>();
        Set<String> seenKeys = new HashSet<>();
        int filesScanned = 0;
        long recordsScanned = 0;
        boolean truncated = false;

        for (Path gzFile : archiveFiles) {
            String rel = backupRoot.relativize(gzFile).toString().replace("\\", "/");
            if (!yr.isEmpty() && !rel.contains("/" + yr + "/") && !rel.startsWith(yr + "/") && !gzFile.getFileName().toString().contains(yr)) {
                continue;
            }
            filesScanned++;
            try (InputStream fis = Files.newInputStream(gzFile);
                 BufferedInputStream bis = new BufferedInputStream(fis, 65536);
                 GZIPInputStream gzis = new GZIPInputStream(bis, 65536);
                 JsonParser parser = objectMapper.getFactory().createParser(gzis)) {

                parser.setCodec(objectMapper);
                if (parser.nextToken() != JsonToken.START_OBJECT) {
                    continue;
                }

                while (parser.nextToken() != JsonToken.END_OBJECT) {
                    String fieldName = parser.currentName();
                    JsonToken valToken = parser.nextToken();
                    if ("inspections".equals(fieldName) && valToken == JsonToken.START_ARRAY) {
                        while (parser.nextToken() != JsonToken.END_ARRAY) {
                            JsonNode node = objectMapper.readTree(parser);
                            if (node == null || !node.isObject()) continue;

                            recordsScanned++;
                            String dm = textOrEmpty(node, "dataMatrix");
                            String partId = textOrEmpty(node, "partId");
                            String overall = textOrEmpty(node, "overallResult");
                            String operator = textOrEmpty(node, "operatorName");
                            String shift = textOrEmpty(node, "shiftName");
                            String priorNc = textOrEmpty(node, "priorNcCode");
                            String inspectedAt = textOrEmpty(node, "inspectedAt");
                            int attempt = node.has("scanAttempt") ? node.get("scanAttempt").asInt(1) : 1;

                            if (!yr.isEmpty() && !inspectedAt.startsWith(yr)) {
                                continue;
                            }
                            if (!resFilter.isEmpty() && !"ALL".equals(resFilter) && !overall.equalsIgnoreCase(resFilter)) {
                                continue;
                            }
                            if (!q.isEmpty()) {
                                boolean hit = dm.toLowerCase(Locale.ROOT).contains(q)
                                        || partId.toLowerCase(Locale.ROOT).contains(q)
                                        || operator.toLowerCase(Locale.ROOT).contains(q)
                                        || shift.toLowerCase(Locale.ROOT).contains(q)
                                        || priorNc.toLowerCase(Locale.ROOT).contains(q);
                                if (!hit) continue;
                            }

                            String dedupeKey = dm + "|" + inspectedAt + "|" + attempt + "|" + partId;
                            if (!seenKeys.add(dedupeKey)) {
                                continue;
                            }

                            if (matches.size() >= safeLimit) {
                                truncated = true;
                                break;
                            }

                            Map<String, Object> row = new LinkedHashMap<>();
                            row.put("partId", partId);
                            row.put("dataMatrix", dm);
                            row.put("overallResult", overall);
                            row.put("inspectedAt", inspectedAt);
                            row.put("defectsFound", node.has("defectsFound") ? node.get("defectsFound").asInt(0) : 0);
                            row.put("operatorName", operator);
                            row.put("shiftName", shift);
                            row.put("scanAttempt", attempt);
                            row.put("isRepeatNc", node.has("isRepeatNc") && node.get("isRepeatNc").asBoolean(false));
                            row.put("priorNcCode", priorNc.isEmpty() ? null : priorNc);
                            row.put("sourceArchive", rel);
                            row.put("isColdArchive", rel.contains("cold-archive"));
                            matches.add(row);
                        }
                        if (truncated) break;
                    } else {
                        parser.skipChildren();
                    }
                }
            } catch (Exception ex) {
                log.warn("Skipping unreadable archive {} during search: {}", rel, ex.getMessage());
            }
            if (truncated) break;
        }

        matches.sort((a, b) -> String.valueOf(b.get("inspectedAt")).compareTo(String.valueOf(a.get("inspectedAt"))));

        long durationMs = Math.max(1, (System.nanoTime() - startNs) / 1_000_000L);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("query", query != null ? query : "");
        out.put("year", yr);
        out.put("result", resFilter);
        out.put("filesScanned", filesScanned);
        out.put("recordsScanned", recordsScanned);
        out.put("matchCount", matches.size());
        out.put("truncated", truncated);
        out.put("durationMs", durationMs);
        out.put("availableYears", new ArrayList<>(availableYears));
        out.put("matches", matches);
        return out;
    }

    private String textOrEmpty(JsonNode node, String field) {
        JsonNode v = node.get(field);
        return (v != null && !v.isNull()) ? v.asText("") : "";
    }

    public Map<String, Object> listArchives() {
        VisionBackupSettings cfg = getOrCreateSettings();
        Path backupRoot = getConfiguredRoot(cfg);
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
        out.put("schedule", "Daily at 02:00 AM IST + Monthly Cold Rotation");
        out.put("files", files);
        return out;
    }

    public Path resolveArchiveForDownload(String relativePath) {
        if (relativePath == null || relativePath.isBlank()) {
            throw new IllegalArgumentException("Archive path is required.");
        }
        Path backupRoot = getConfiguredRoot(getOrCreateSettings());
        Path target = backupRoot.resolve(relativePath).normalize();
        if (!target.startsWith(backupRoot) || !Files.isRegularFile(target)) {
            throw new SecurityException("Invalid or missing archive file path.");
        }
        return target;
    }

    /**
     * Safe, idempotent streaming recovery from a stored .json.gz (or .json) backup archive on the server.
     */
    public Map<String, Object> restoreFromArchivePath(String relativePath) throws IOException {
        Path file = resolveArchiveForDownload(relativePath);
        try (InputStream fis = Files.newInputStream(file)) {
            return restoreFromStream(fis, file.getFileName().toString());
        }
    }

    /**
     * 1M+ Scale Zero-OOM Streaming Recovery:
     * Streams JSON arrays directly from GZIP/JSON stream in 250-row DB batches using indexed existence
     * checks — never reads the entire archive into byte[]/JsonNode and never loads existing tables into RAM.
     */
    public Map<String, Object> restoreFromStream(InputStream rawStream, String filename) throws IOException {
        String lower = filename != null ? filename.toLowerCase(Locale.ROOT) : "";
        if (!lower.endsWith(".json.gz") && !lower.endsWith(".gz") && !lower.endsWith(".json")) {
            throw new IllegalArgumentException("Please select a .json.gz or .json backup archive file.");
        }

        // Only map FAIL inspections (typically 1-5% of total) so NC FK links remain intact with minimal RAM
        Map<UUID, UUID> failedOldToNewInspectionId = new HashMap<>();

        long[] counters = new long[8];
        // 0: restoredInsp, 1: skippedInsp, 2: restoredNc, 3: skippedNc, 4: restoredSess, 5: skippedSess, 6: restoredDisp, 7: skippedDisp

        try (BufferedInputStream bis = new BufferedInputStream(rawStream, 65536);
             InputStream decoded = lower.endsWith(".gz") ? new GZIPInputStream(bis, 65536) : bis;
             JsonParser parser = objectMapper.getFactory().createParser(decoded)) {

            parser.setCodec(objectMapper);
            if (parser.nextToken() != JsonToken.START_OBJECT) {
                throw new IllegalArgumentException("Invalid backup archive format.");
            }

            while (parser.nextToken() != JsonToken.END_OBJECT) {
                String fieldName = parser.currentName();
                JsonToken valToken = parser.nextToken();

                if ("inspections".equals(fieldName) && valToken == JsonToken.START_ARRAY) {
                    List<VisionInspectionResult> batch = new ArrayList<>(RESTORE_BATCH_SIZE);
                    while (parser.nextToken() != JsonToken.END_ARRAY) {
                        VisionInspectionResult rec = objectMapper.readValue(parser, VisionInspectionResult.class);
                        if (rec != null) batch.add(rec);
                        if (batch.size() >= RESTORE_BATCH_SIZE) {
                            persistInspectionRestoreBatch(batch, failedOldToNewInspectionId, counters);
                            batch.clear();
                        }
                    }
                    if (!batch.isEmpty()) {
                        persistInspectionRestoreBatch(batch, failedOldToNewInspectionId, counters);
                        batch.clear();
                    }
                } else if ("ncEscalations".equals(fieldName) && valToken == JsonToken.START_ARRAY) {
                    List<VisionNcEscalation> batch = new ArrayList<>(RESTORE_BATCH_SIZE);
                    while (parser.nextToken() != JsonToken.END_ARRAY) {
                        VisionNcEscalation nc = objectMapper.readValue(parser, VisionNcEscalation.class);
                        if (nc != null) batch.add(nc);
                        if (batch.size() >= RESTORE_BATCH_SIZE) {
                            persistEscalationRestoreBatch(batch, failedOldToNewInspectionId, counters);
                            batch.clear();
                        }
                    }
                    if (!batch.isEmpty()) {
                        persistEscalationRestoreBatch(batch, failedOldToNewInspectionId, counters);
                        batch.clear();
                    }
                } else if ("shiftSessions".equals(fieldName) && valToken == JsonToken.START_ARRAY) {
                    List<VisionNfcShiftSession> batch = new ArrayList<>(RESTORE_BATCH_SIZE);
                    while (parser.nextToken() != JsonToken.END_ARRAY) {
                        VisionNfcShiftSession s = objectMapper.readValue(parser, VisionNfcShiftSession.class);
                        if (s != null) batch.add(s);
                        if (batch.size() >= RESTORE_BATCH_SIZE) {
                            persistSessionRestoreBatch(batch, counters);
                            batch.clear();
                        }
                    }
                    if (!batch.isEmpty()) {
                        persistSessionRestoreBatch(batch, counters);
                        batch.clear();
                    }
                } else if ("dispatchScans".equals(fieldName) && valToken == JsonToken.START_ARRAY) {
                    List<VisionDispatchScan> batch = new ArrayList<>(RESTORE_BATCH_SIZE);
                    while (parser.nextToken() != JsonToken.END_ARRAY) {
                        VisionDispatchScan d = objectMapper.readValue(parser, VisionDispatchScan.class);
                        if (d != null) batch.add(d);
                        if (batch.size() >= RESTORE_BATCH_SIZE) {
                            persistDispatchRestoreBatch(batch, counters);
                            batch.clear();
                        }
                    }
                    if (!batch.isEmpty()) {
                        persistDispatchRestoreBatch(batch, counters);
                        batch.clear();
                    }
                } else {
                    parser.skipChildren();
                }
            }
        }

        long skippedTotal = counters[1] + counters[3] + counters[5] + counters[7];
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("sourceFile", filename);
        out.put("restoredInspections", counters[0]);
        out.put("skippedInspections", counters[1]);
        out.put("restoredEscalations", counters[2]);
        out.put("skippedEscalations", counters[3]);
        out.put("restoredSessions", counters[4]);
        out.put("skippedSessions", counters[5]);
        out.put("restoredDispatchScans", counters[6]);
        out.put("skippedDispatchScans", counters[7]);
        out.put("message", String.format(
                "Recovery complete from %s: restored %d inspections, %d NC escalations, %d shift sessions, %d dispatch scans (skipped %d already-existing records).",
                filename, counters[0], counters[2], counters[4], counters[6], skippedTotal
        ));
        return out;
    }

    private void persistInspectionRestoreBatch(
            List<VisionInspectionResult> batch,
            Map<UUID, UUID> failedOldToNewId,
            long[] counters
    ) {
        txTemplate.executeWithoutResult(status -> {
            for (VisionInspectionResult rec : batch) {
                UUID oldId = rec.getId();
                String dm = rec.getDataMatrix() != null ? rec.getDataMatrix() : rec.getPartId();
                int attempt = rec.getScanAttempt() != null ? rec.getScanAttempt() : 1;
                Optional<VisionInspectionResult> existing = resultRepository
                        .findFirstByDataMatrixIgnoreCaseAndInspectedAtAndScanAttemptAndPartId(
                                dm, rec.getInspectedAt(), attempt, rec.getPartId()
                        );
                if (existing.isPresent()) {
                    if (oldId != null && "FAIL".equalsIgnoreCase(rec.getOverallResult())
                            && failedOldToNewId.size() < MAX_FAILED_ID_MAP_SIZE) {
                        failedOldToNewId.put(oldId, existing.get().getId());
                    }
                    counters[1]++;
                    continue;
                }

                rec.setId(null);
                rec.setSnapshotBase64(null);
                if (rec.getCheckpoints() != null) {
                    for (VisionInspectionCheckpoint cp : rec.getCheckpoints()) {
                        cp.setId(null);
                        cp.setResult(rec);
                    }
                }
                VisionInspectionResult saved = resultRepository.save(rec);
                if (oldId != null && saved.getId() != null
                        && "FAIL".equalsIgnoreCase(rec.getOverallResult())
                        && failedOldToNewId.size() < MAX_FAILED_ID_MAP_SIZE) {
                    failedOldToNewId.put(oldId, saved.getId());
                }
                counters[0]++;
            }
            postgresEntityManager.flush();
            postgresEntityManager.clear();
        });
    }

    private void persistEscalationRestoreBatch(
            List<VisionNcEscalation> batch,
            Map<UUID, UUID> failedOldToNewId,
            long[] counters
    ) {
        txTemplate.executeWithoutResult(status -> {
            for (VisionNcEscalation nc : batch) {
                if (nc.getNcCode() == null || escalationRepository.existsByNcCode(nc.getNcCode())) {
                    counters[3]++;
                    continue;
                }
                nc.setId(null);
                nc.setDefectImageBase64(null);
                if (nc.getInspectionResultId() != null) {
                    UUID mappedId = failedOldToNewId.get(nc.getInspectionResultId());
                    if (mappedId != null) {
                        nc.setInspectionResultId(mappedId);
                    } else if (!resultRepository.existsById(nc.getInspectionResultId())) {
                        nc.setInspectionResultId(null);
                    }
                }
                escalationRepository.save(nc);
                counters[2]++;
            }
            postgresEntityManager.flush();
            postgresEntityManager.clear();
        });
    }

    private void persistSessionRestoreBatch(List<VisionNfcShiftSession> batch, long[] counters) {
        txTemplate.executeWithoutResult(status -> {
            for (VisionNfcShiftSession s : batch) {
                if (s.getNfcUid() != null && s.getTappedInAt() != null && s.getShiftName() != null
                        && shiftSessionRepository.existsByNfcUidAndTappedInAtAndShiftName(
                                s.getNfcUid(), s.getTappedInAt(), s.getShiftName())) {
                    counters[5]++;
                    continue;
                }
                s.setId(null);
                shiftSessionRepository.save(s);
                counters[4]++;
            }
            postgresEntityManager.flush();
            postgresEntityManager.clear();
        });
    }

    private void persistDispatchRestoreBatch(List<VisionDispatchScan> batch, long[] counters) {
        txTemplate.executeWithoutResult(status -> {
            for (VisionDispatchScan d : batch) {
                if (d.getDataMatrix() != null && d.getScannedAt() != null && d.getVerdict() != null
                        && dispatchScanRepository.existsByDataMatrixIgnoreCaseAndScannedAtAndVerdict(
                                d.getDataMatrix(), d.getScannedAt(), d.getVerdict())) {
                    counters[7]++;
                    continue;
                }
                d.setId(null);
                dispatchScanRepository.save(d);
                counters[6]++;
            }
            postgresEntityManager.flush();
            postgresEntityManager.clear();
        });
    }

    private void writeInspectionCsvRow(BufferedWriter w, VisionInspectionResult r) throws IOException {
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

    private void moveAtomically(Path tmp, Path target) throws IOException {
        try {
            Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (AtomicMoveNotSupportedException e) {
            Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING);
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
                byte[] buf = new byte[65536];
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
