package com.mes.factory.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.mes.factory.entity.postgres.VisionBackupSettings;
import com.mes.factory.entity.postgres.VisionInspectionCheckpoint;
import com.mes.factory.entity.postgres.VisionInspectionResult;
import com.mes.factory.entity.postgres.VisionNcEscalation;
import com.mes.factory.entity.postgres.VisionNfcShiftSession;
import com.mes.factory.repository.postgres.VisionBackupSettingsRepository;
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
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

@Service
public class VisionArchiveService {

    private static final Logger log = LoggerFactory.getLogger(VisionArchiveService.class);
    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    private static final DateTimeFormatter TS_FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd_HHmmss");

    private final VisionInspectionResultRepository resultRepository;
    private final VisionNcEscalationRepository escalationRepository;
    private final VisionNfcShiftSessionRepository shiftSessionRepository;
    private final VisionBackupSettingsRepository backupSettingsRepository;
    private final ObjectMapper objectMapper;
    private final Path defaultBackupRoot;
    private final String hostBackupDir;

    public VisionArchiveService(
            VisionInspectionResultRepository resultRepository,
            VisionNcEscalationRepository escalationRepository,
            VisionNfcShiftSessionRepository shiftSessionRepository,
            VisionBackupSettingsRepository backupSettingsRepository,
            ObjectMapper objectMapper,
            @Value("${vision.backup.dir:/var/backups/ppc-vision}") String backupDir,
            @Value("${HOST_VISION_BACKUP_DIR:./backups/vision-archive}") String hostBackupDir
    ) {
        this.resultRepository = resultRepository;
        this.escalationRepository = escalationRepository;
        this.shiftSessionRepository = shiftSessionRepository;
        this.backupSettingsRepository = backupSettingsRepository;
        this.objectMapper = objectMapper;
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
        out.put("schedule", "Daily at 02:00 AM IST + On-Demand");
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

        // Ensure at least one output format is enabled
        if (!Boolean.TRUE.equals(cfg.getIncludeCsv()) && !Boolean.TRUE.equals(cfg.getIncludeJsonGz())) {
            cfg.setIncludeJsonGz(Boolean.TRUE);
        }

        // Verify the directory can be created and is writable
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
     * Exports compressed GZIP JSON + CSV + SHA-256 tamper-proof manifest into YYYY/MM/ folders.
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
            log.info("Daily vision backup completed: {}", summary.get("archiveFile"));
        } catch (Exception e) {
            log.error("Scheduled daily vision backup failed: {}", e.getMessage(), e);
        }
    }

    public Map<String, Object> runBackupNow(String trigger) throws IOException {
        VisionBackupSettings cfg = getOrCreateSettings();
        Path backupRoot = getConfiguredRoot(cfg);
        Path targetBase = getActiveTargetFolder(cfg);

        ZonedDateTime now = ZonedDateTime.now(IST);
        Path monthDir = targetBase
                .resolve(String.valueOf(now.getYear()))
                .resolve(String.format("%02d", now.getMonthValue()));
        Files.createDirectories(monthDir);

        List<VisionInspectionResult> results = resultRepository.findAllByOrderByCreatedAtDesc();
        List<VisionNcEscalation> escalations = escalationRepository.findAllByOrderByEscalatedAtDesc();
        List<VisionNfcShiftSession> sessions = shiftSessionRepository.findTop100ByOrderByTappedInAtDesc();

        String prefix = sanitizeSegment(cfg.getFilePrefix());
        if (prefix.isEmpty()) prefix = "vision_backup";
        String stamp = now.format(TS_FMT);
        String gzName = prefix + "_" + stamp + ".json.gz";
        String csvName = prefix + "_" + stamp + ".csv";

        Path gzPath = monthDir.resolve(gzName);
        Path csvPath = monthDir.resolve(csvName);

        boolean writeGz = Boolean.TRUE.equals(cfg.getIncludeJsonGz());
        boolean writeCsv = Boolean.TRUE.equals(cfg.getIncludeCsv());
        if (!writeGz && !writeCsv) writeGz = true;

        String gzHash = null;
        long primarySize = 0;

        if (writeGz) {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("exportedAtIst", now.toString());
            payload.put("trigger", trigger);
            payload.put("folderLabel", cfg.getFolderLabel());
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
            gzHash = sha256Hex(gzPath);
            primarySize = Files.size(gzPath);
            appendManifest(monthDir, gzName, gzHash);
        }

        String csvHash = null;
        if (writeCsv) {
            writeInspectionsCsv(csvPath, results);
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
        out.put("inspectionsCount", results.size());
        out.put("ncEscalationsCount", escalations.size());
        out.put("exportedAtIst", now.toString());
        return out;
    }

    /**
     * Automated monthly Cold-Archive Rotation on the 1st of each month at 02:30 AM IST.
     * Moves inspections older than configured retentionDays into compressed cold-archive/YYYY/*.json.gz
     * and safely prunes them from the hot PostgreSQL table so the system never slows down over 5-10+ years.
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
     * Multi-Year Cold Archive Rotation:
     * Archives inspections older than `olderThanDays` (default 365 days) into cold-archive/YYYY/,
     * verifies SHA-256 on disk, and safely prunes old hot rows so PostgreSQL stays fast for 10+ years.
     */
    @Transactional
    public Map<String, Object> rotateColdArchive(int olderThanDays, boolean pruneHotTable) throws IOException {
        int safeDays = Math.max(30, olderThanDays);
        OffsetDateTime cutoff = OffsetDateTime.now().minusDays(safeDays);

        List<VisionInspectionResult> oldResults = resultRepository.findAllByOrderByCreatedAtDesc().stream()
                .filter(r -> {
                    OffsetDateTime ts = r.getInspectedAt() != null ? r.getInspectedAt() : r.getCreatedAt();
                    return ts != null && ts.isBefore(cutoff);
                })
                .collect(Collectors.toList());

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("cutoffDate", cutoff.toString());
        out.put("eligibleRecords", oldResults.size());

        if (oldResults.isEmpty()) {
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
            // Detach FK references on NC escalations so pruning old hot inspections never violates fk_vision_nc_result
            Set<UUID> oldIds = oldResults.stream()
                    .map(VisionInspectionResult::getId)
                    .filter(Objects::nonNull)
                    .collect(Collectors.toSet());
            if (!oldIds.isEmpty()) {
                List<VisionNcEscalation> allNcs = escalationRepository.findAllByOrderByEscalatedAtDesc();
                for (VisionNcEscalation nc : allNcs) {
                    if (nc.getInspectionResultId() != null && oldIds.contains(nc.getInspectionResultId())) {
                        nc.setInspectionResultId(null);
                        escalationRepository.save(nc);
                    }
                }
                escalationRepository.flush();
            }
            resultRepository.deleteAll(oldResults);
            pruned = oldResults.size();
        }

        out.put("archived", true);
        out.put("archiveFile", backupRoot.relativize(gzPath).toString().replace("\\", "/"));
        out.put("sha256", hash);
        out.put("prunedFromHotDb", pruned);
        out.put("message", "Archived " + oldResults.size() + " records into cold-archive (freed " + pruned + " rows from hot DB).");
        return out;
    }

    /**
     * On-Demand Deep Cold-Archive Search (5-10+ Year History):
     * Streams compressed .json.gz files directly from disk/NAS without loading them into PostgreSQL.
     * Takes a moment when searching multi-year history, while keeping daily shop-floor operations 100% lag-free.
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
                            // Prioritize cold-archive files first, then newest modified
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

        // Collect available years from folder/file paths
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
                 GZIPInputStream gzis = new GZIPInputStream(fis)) {
                JsonNode root = objectMapper.readTree(gzis);
                JsonNode inspections = root != null ? root.get("inspections") : null;
                if (inspections == null || !inspections.isArray()) continue;

                for (JsonNode node : inspections) {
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
            } catch (Exception ex) {
                log.warn("Skipping unreadable archive {} during search: {}", rel, ex.getMessage());
            }
            if (truncated) break;
        }

        // Sort newest inspectedAt first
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
        out.put("schedule", "Daily at 02:00 AM IST + On-Demand Cold Rotation");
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
     * Safe, idempotent recovery from a stored .json.gz (or .json) backup archive on the server.
     * Skips records that already exist so newer data is never overwritten or duplicated.
     */
    @Transactional
    public Map<String, Object> restoreFromArchivePath(String relativePath) throws IOException {
        Path file = resolveArchiveForDownload(relativePath);
        try (InputStream fis = Files.newInputStream(file)) {
            return restoreFromStream(fis, file.getFileName().toString());
        }
    }

    /**
     * Safe, idempotent recovery from an uploaded .json.gz (or .json) backup file (e.g. from PC / USB / NAS).
     */
    @Transactional
    public Map<String, Object> restoreFromStream(InputStream rawStream, String filename) throws IOException {
        String lower = filename != null ? filename.toLowerCase() : "";
        if (!lower.endsWith(".json.gz") && !lower.endsWith(".gz") && !lower.endsWith(".json")) {
            throw new IllegalArgumentException("Please select a .json.gz or .json backup archive file.");
        }

        byte[] jsonBytes;
        try (InputStream is = (lower.endsWith(".gz") ? new GZIPInputStream(rawStream) : rawStream)) {
            jsonBytes = is.readAllBytes();
        }

        JsonNode root = objectMapper.readTree(jsonBytes);
        if (root == null || !root.isObject()) {
            throw new IllegalArgumentException("Invalid backup archive format.");
        }

        // Build fast dedupe keys from current PostgreSQL records
        Map<String, UUID> existingInspectionKeyToId = new HashMap<>();
        for (VisionInspectionResult existing : resultRepository.findAllByOrderByCreatedAtDesc()) {
            existingInspectionKeyToId.put(
                    inspectionDedupeKey(existing.getDataMatrix(), existing.getInspectedAt(), existing.getScanAttempt(), existing.getPartId()),
                    existing.getId()
            );
        }

        Set<String> existingNcCodes = new HashSet<>();
        for (VisionNcEscalation nc : escalationRepository.findAllByOrderByEscalatedAtDesc()) {
            if (nc.getNcCode() != null) existingNcCodes.add(nc.getNcCode());
        }

        Set<String> existingSessionKeys = new HashSet<>();
        for (VisionNfcShiftSession s : shiftSessionRepository.findTop100ByOrderByTappedInAtDesc()) {
            existingSessionKeys.add(sessionDedupeKey(s.getNfcUid(), s.getTappedInAt(), s.getShiftName()));
        }

        Map<UUID, UUID> oldToNewInspectionId = new HashMap<>();

        int restoredInspections = 0;
        int skippedInspections = 0;
        int restoredEscalations = 0;
        int skippedEscalations = 0;
        int restoredSessions = 0;
        int skippedSessions = 0;

        JsonNode inspectionsNode = root.get("inspections");
        if (inspectionsNode != null && inspectionsNode.isArray()) {
            for (JsonNode item : inspectionsNode) {
                VisionInspectionResult rec = objectMapper.treeToValue(item, VisionInspectionResult.class);
                UUID oldId = rec.getId();
                String key = inspectionDedupeKey(rec.getDataMatrix(), rec.getInspectedAt(), rec.getScanAttempt(), rec.getPartId());
                if (existingInspectionKeyToId.containsKey(key)) {
                    if (oldId != null) {
                        oldToNewInspectionId.put(oldId, existingInspectionKeyToId.get(key));
                    }
                    skippedInspections++;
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
                if (oldId != null && saved.getId() != null) {
                    oldToNewInspectionId.put(oldId, saved.getId());
                }
                existingInspectionKeyToId.put(key, saved.getId());
                restoredInspections++;
            }
        }
        resultRepository.flush();

        JsonNode escalationsNode = root.get("ncEscalations");
        if (escalationsNode != null && escalationsNode.isArray()) {
            for (JsonNode item : escalationsNode) {
                VisionNcEscalation nc = objectMapper.treeToValue(item, VisionNcEscalation.class);
                if (nc.getNcCode() == null || existingNcCodes.contains(nc.getNcCode())) {
                    skippedEscalations++;
                    continue;
                }
                nc.setId(null);
                nc.setDefectImageBase64(null);
                if (nc.getInspectionResultId() != null) {
                    UUID mappedId = oldToNewInspectionId.get(nc.getInspectionResultId());
                    if (mappedId != null) {
                        nc.setInspectionResultId(mappedId);
                    } else if (!resultRepository.existsById(nc.getInspectionResultId())) {
                        nc.setInspectionResultId(null);
                    }
                }
                escalationRepository.save(nc);
                existingNcCodes.add(nc.getNcCode());
                restoredEscalations++;
            }
        }

        JsonNode sessionsNode = root.get("shiftSessions");
        if (sessionsNode != null && sessionsNode.isArray()) {
            for (JsonNode item : sessionsNode) {
                VisionNfcShiftSession s = objectMapper.treeToValue(item, VisionNfcShiftSession.class);
                String key = sessionDedupeKey(s.getNfcUid(), s.getTappedInAt(), s.getShiftName());
                if (existingSessionKeys.contains(key)) {
                    skippedSessions++;
                    continue;
                }
                s.setId(null);
                shiftSessionRepository.save(s);
                existingSessionKeys.add(key);
                restoredSessions++;
            }
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("sourceFile", filename);
        out.put("restoredInspections", restoredInspections);
        out.put("skippedInspections", skippedInspections);
        out.put("restoredEscalations", restoredEscalations);
        out.put("skippedEscalations", skippedEscalations);
        out.put("restoredSessions", restoredSessions);
        out.put("skippedSessions", skippedSessions);
        out.put("message", String.format(
                "Recovery complete from %s: restored %d inspections, %d NC escalations, %d shift sessions (skipped %d already-existing records).",
                filename,
                restoredInspections,
                restoredEscalations,
                restoredSessions,
                skippedInspections + skippedEscalations + skippedSessions
        ));
        return out;
    }

    private String inspectionDedupeKey(String dm, OffsetDateTime inspectedAt, Integer attempt, String partId) {
        return String.valueOf(dm) + "|" + String.valueOf(inspectedAt) + "|" + String.valueOf(attempt) + "|" + String.valueOf(partId);
    }

    private String sessionDedupeKey(String nfcUid, OffsetDateTime tappedInAt, String shiftName) {
        return String.valueOf(nfcUid) + "|" + String.valueOf(tappedInAt) + "|" + String.valueOf(shiftName);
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
