package com.mes.factory.controller;

import com.mes.factory.dto.VisionResultDto;
import com.mes.factory.entity.postgres.VisionInspectionResult;
import com.mes.factory.entity.postgres.VisionNcEscalation;
import com.mes.factory.entity.postgres.VisionNfcShiftSession;
import com.mes.factory.service.VisionArchiveService;
import com.mes.factory.service.VisionEmailService;
import com.mes.factory.service.VisionService;
import com.mes.factory.service.VisionSetupService;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

import java.nio.file.Path;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/vision")
public class VisionController {

    private final VisionService visionService;
    private final VisionArchiveService archiveService;
    private final VisionEmailService emailService;
    private final VisionSetupService setupService;
    private static Process scannerProcess;

    public VisionController(VisionService visionService, VisionArchiveService archiveService, VisionEmailService emailService, VisionSetupService setupService) {
        this.visionService = visionService;
        this.archiveService = archiveService;
        this.emailService = emailService;
        this.setupService = setupService;
    }

    // -------------------------------------------------------------------------
    // Customer / Plant Profile
    // -------------------------------------------------------------------------
    @GetMapping("/setup/customer-profile")
    public ResponseEntity<Map<String, Object>> getCustomerProfile() {
        return ResponseEntity.ok(setupService.getSetupStatus());
    }

    @PutMapping("/setup/customer-profile")
    public ResponseEntity<?> updateCustomerProfile(@RequestBody Map<String, Object> body) {
        try {
            return ResponseEntity.ok(setupService.updateCustomerProfile(body));
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest().body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    // -------------------------------------------------------------------------
    // Role-Based Login/Logout Audit Log & Station Reset
    // -------------------------------------------------------------------------
    @GetMapping("/auth-logs")
    public ResponseEntity<?> listAuthAuditLogs(
            @RequestParam(required = false) String role,
            @RequestParam(required = false) String search
    ) {
        return ResponseEntity.ok(visionService.listAuthAuditLogs(role, search));
    }

    @PostMapping("/station/reset")
    public ResponseEntity<?> recordStationReset(
            @RequestBody(required = false) Map<String, String> body,
            jakarta.servlet.http.HttpServletRequest request
    ) {
        String station = body != null ? body.get("stationName") : "STATION-1";
        String ip = request != null ? request.getRemoteAddr() : null;
        return ResponseEntity.ok(visionService.recordStationReset(station, ip));
    }

    // -------------------------------------------------------------------------
    // Summary & Inspection Results
    // -------------------------------------------------------------------------
    @GetMapping("/summary")
    public ResponseEntity<Map<String, Object>> getSummary(
            @RequestParam(required = false, defaultValue = "STATION-1") String station
    ) {
        return ResponseEntity.ok(visionService.getSummary(station));
    }

    @PostMapping("/results")
    public ResponseEntity<?> submitVisionResult(@RequestBody VisionResultDto dto) {
        try {
            Map<String, Object> res = visionService.submitInspectionResult(dto);
            return ResponseEntity.ok(res);
        } catch (IllegalStateException ex) {
            return ResponseEntity.status(HttpStatus.LOCKED)
                    .body(Collections.singletonMap("error", ex.getMessage()));
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest()
                    .body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    @GetMapping("/results")
    public ResponseEntity<List<VisionInspectionResult>> getAllResults(
            @RequestParam(required = false) Boolean repeatNcOnly,
            @RequestParam(required = false) String search
    ) {
        return ResponseEntity.ok(visionService.listResults(repeatNcOnly, search));
    }

    @GetMapping("/parts/{dataMatrix}/history")
    public ResponseEntity<Map<String, Object>> getPartHistory(@PathVariable String dataMatrix) {
        return ResponseEntity.ok(visionService.getPartHistory(dataMatrix));
    }

    // -------------------------------------------------------------------------
    // Pre-Dispatch Gate Verification & Audit Summary
    // -------------------------------------------------------------------------
    @PostMapping("/dispatch/verify")
    public ResponseEntity<?> verifyPartForDispatch(@RequestBody Map<String, Object> body) {
        try {
            String dm = body.get("dataMatrix") != null ? String.valueOf(body.get("dataMatrix")) : null;
            String station = body.get("stationName") != null ? String.valueOf(body.get("stationName")) : "DISPATCH-1";
            boolean recordScan = body.get("recordScan") == null || Boolean.parseBoolean(String.valueOf(body.get("recordScan")));
            return ResponseEntity.ok(visionService.verifyPartForDispatch(dm, station, recordScan));
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest().body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    @GetMapping("/dispatch/summary")
    public ResponseEntity<Map<String, Object>> getDispatchGateSummary() {
        return ResponseEntity.ok(visionService.getDispatchGateSummary());
    }

    // -------------------------------------------------------------------------
    // Hard NC Line-Stop Escalations & Higher-Authority Clearance
    // -------------------------------------------------------------------------
    @GetMapping("/nc/active-lock")
    public ResponseEntity<?> getActiveLock(
            @RequestParam(required = false, defaultValue = "STATION-1") String station
    ) {
        Optional<VisionNcEscalation> lock = visionService.getActiveLock(station);
        return ResponseEntity.ok(Collections.singletonMap("activeLock", lock.orElse(null)));
    }

    @GetMapping("/ncs")
    public ResponseEntity<List<VisionNcEscalation>> listNcEscalations(
            @RequestParam(required = false, defaultValue = "ALL") String status,
            @RequestParam(required = false) Boolean repeatOnly,
            @RequestParam(required = false) String search
    ) {
        return ResponseEntity.ok(visionService.listEscalations(status, repeatOnly, search));
    }

    @PostMapping("/nc/{id}/clear")
    public ResponseEntity<?> clearNcEscalation(
            @PathVariable UUID id,
            @RequestBody Map<String, String> body
    ) {
        try {
            VisionNcEscalation cleared = visionService.clearNcEscalation(
                    id,
                    body.get("nfcUid"),
                    body.get("authorityPin"),
                    body.get("disposition"),
                    body.get("remarks")
            );
            return ResponseEntity.ok(cleared);
        } catch (SecurityException ex) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                    .body(Collections.singletonMap("error", ex.getMessage()));
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest()
                    .body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    // -------------------------------------------------------------------------
    // NFC Worker Tap-In & User Badge Enrollment
    // -------------------------------------------------------------------------
    @PostMapping("/nfc/tap")
    public ResponseEntity<?> tapInWorker(@RequestBody Map<String, String> body) {
        try {
            VisionNfcShiftSession session = visionService.tapInWorker(
                    body.get("nfcUid"),
                    body.get("shiftName"),
                    body.get("stationName")
            );
            return ResponseEntity.ok(session);
        } catch (IllegalArgumentException | IllegalStateException ex) {
            return ResponseEntity.badRequest()
                    .body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    @GetMapping("/nfc/active")
    public ResponseEntity<?> getActiveShiftSession(
            @RequestParam(required = false, defaultValue = "STATION-1") String station
    ) {
        Optional<VisionNfcShiftSession> active = visionService.getActiveShiftSession(station);
        return ResponseEntity.ok(Map.of(
                "activeSession", active.isPresent() ? active.get() : Collections.emptyMap(),
                "hasActiveSession", active.isPresent(),
                "currentShift", visionService.detectCurrentShift()
        ));
    }

    @PostMapping("/nfc/sign-out")
    public ResponseEntity<?> signOutShift(@RequestBody(required = false) Map<String, String> body) {
        String station = body != null ? body.get("stationName") : "STATION-1";
        visionService.signOutStation(station);
        return ResponseEntity.ok(Collections.singletonMap("signedOut", true));
    }

    @GetMapping("/nfc/sessions")
    public ResponseEntity<List<VisionNfcShiftSession>> listShiftSessions() {
        return ResponseEntity.ok(visionService.listShiftSessions());
    }

    @GetMapping("/nfc/users")
    public ResponseEntity<List<Map<String, Object>>> listUsersWithNfc() {
        return ResponseEntity.ok(visionService.listUsersWithNfc());
    }

    @PutMapping("/nfc/users/{userId}")
    public ResponseEntity<?> updateUserNfc(
            @PathVariable UUID userId,
            @RequestBody Map<String, String> body
    ) {
        try {
            Map<String, Object> updated = visionService.updateUserNfc(
                    userId,
                    body.get("nfcUid"),
                    body.get("authorityPin")
            );
            return ResponseEntity.ok(updated);
        } catch (IllegalStateException | IllegalArgumentException ex) {
            return ResponseEntity.badRequest()
                    .body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    // -------------------------------------------------------------------------
    // Configurable Factory Shifts (Settings -> Shift Management)
    // -------------------------------------------------------------------------
    @GetMapping("/shifts")
    public ResponseEntity<?> listShifts() {
        return ResponseEntity.ok(visionService.listShifts());
    }

    @PostMapping("/shifts")
    public ResponseEntity<?> createShift(@RequestBody Map<String, Object> body) {
        try {
            String shiftName = body.get("shiftName") != null ? String.valueOf(body.get("shiftName")) : null;
            String startTime = body.get("startTime") != null ? String.valueOf(body.get("startTime")) : null;
            String endTime = body.get("endTime") != null ? String.valueOf(body.get("endTime")) : null;
            Integer breakMins = body.get("breakMins") != null ? Integer.parseInt(String.valueOf(body.get("breakMins"))) : 0;
            return ResponseEntity.ok(visionService.createShift(shiftName, startTime, endTime, breakMins));
        } catch (Exception ex) {
            return ResponseEntity.badRequest().body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    @DeleteMapping("/shifts/{id}")
    public ResponseEntity<?> deleteShift(@PathVariable Long id) {
        visionService.deleteShift(id);
        return ResponseEntity.ok(Collections.singletonMap("message", "Shift removed."));
    }

    // -------------------------------------------------------------------------
    // System Administrator / Developer: Purge All Vision Operational Data
    // -------------------------------------------------------------------------
    @PostMapping("/admin/purge-all")
    public ResponseEntity<?> purgeAllVisionData(@RequestBody Map<String, String> body) {
        try {
            String masterKey = body != null ? body.get("masterKey") : null;
            return ResponseEntity.ok(visionService.purgeAllVisionData(masterKey));
        } catch (SecurityException ex) {
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                    .body(Collections.singletonMap("error", ex.getMessage()));
        } catch (Exception ex) {
            return ResponseEntity.internalServerError()
                    .body(Collections.singletonMap("error", "Purge failed: " + ex.getMessage()));
        }
    }

    // -------------------------------------------------------------------------
    // GoDaddy / SMTP Email Escalation Configuration & Test
    // -------------------------------------------------------------------------
    @GetMapping("/email-settings")
    public ResponseEntity<Map<String, Object>> getEmailSettings() {
        return ResponseEntity.ok(emailService.getSettingsDto());
    }

    @PutMapping("/email-settings")
    public ResponseEntity<Map<String, Object>> saveEmailSettings(@RequestBody Map<String, Object> body) {
        return ResponseEntity.ok(emailService.saveSettings(body));
    }

    @PostMapping("/email-settings/test")
    public ResponseEntity<?> sendTestEmail(@RequestBody(required = false) Map<String, String> body) {
        try {
            String recipient = body != null ? body.get("recipient") : null;
            emailService.sendTestEmail(recipient);
            return ResponseEntity.ok(Collections.singletonMap("message", "Test email sent successfully via SMTP."));
        } catch (Exception ex) {
            return ResponseEntity.badRequest()
                    .body(Collections.singletonMap("error", "SMTP test failed: " + ex.getMessage()));
        }
    }

    // -------------------------------------------------------------------------
    // Multi-Year Data Archiving & Allocated Backup Folder Endpoints
    // -------------------------------------------------------------------------
    @GetMapping("/archive/settings")
    public ResponseEntity<Map<String, Object>> getArchiveSettings() {
        return ResponseEntity.ok(archiveService.getBackupSettingsDto());
    }

    @PutMapping("/archive/settings")
    public ResponseEntity<?> saveArchiveSettings(@RequestBody Map<String, Object> body) {
        try {
            return ResponseEntity.ok(archiveService.saveBackupSettings(body));
        } catch (Exception ex) {
            return ResponseEntity.badRequest()
                    .body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    @GetMapping("/archive/browse")
    public ResponseEntity<?> browseArchiveFolders(@RequestParam(required = false) String path) {
        try {
            return ResponseEntity.ok(archiveService.browseDirectories(path));
        } catch (Exception ex) {
            return ResponseEntity.badRequest()
                    .body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    @PostMapping("/archive/mkdir")
    public ResponseEntity<?> createArchiveFolder(@RequestBody Map<String, String> body) {
        try {
            String parentPath = body != null ? body.get("parentPath") : null;
            String folderName = body != null ? body.get("folderName") : null;
            return ResponseEntity.ok(archiveService.createFolder(parentPath, folderName));
        } catch (Exception ex) {
            return ResponseEntity.badRequest()
                    .body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    @GetMapping("/archive/list")
    public ResponseEntity<Map<String, Object>> listArchives() {
        return ResponseEntity.ok(archiveService.listArchives());
    }

    @PostMapping("/archive/backup-now")
    public ResponseEntity<?> triggerBackupNow() {
        try {
            return ResponseEntity.ok(archiveService.runBackupNow("MANUAL_ON_DEMAND"));
        } catch (Exception ex) {
            return ResponseEntity.internalServerError()
                    .body(Collections.singletonMap("error", "Backup failed: " + ex.getMessage()));
        }
    }

    @PostMapping("/archive/cold-rotate")
    public ResponseEntity<?> rotateColdArchive(
            @RequestParam(defaultValue = "365") int olderThanDays,
            @RequestParam(defaultValue = "false") boolean pruneHotTable
    ) {
        try {
            return ResponseEntity.ok(archiveService.rotateColdArchive(olderThanDays, pruneHotTable));
        } catch (Exception ex) {
            return ResponseEntity.internalServerError()
                    .body(Collections.singletonMap("error", "Cold archive rotation failed: " + ex.getMessage()));
        }
    }

    @GetMapping("/archive/search")
    public ResponseEntity<Map<String, Object>> searchColdArchives(
            @RequestParam(required = false, defaultValue = "") String query,
            @RequestParam(required = false, defaultValue = "") String year,
            @RequestParam(required = false, defaultValue = "ALL") String result,
            @RequestParam(defaultValue = "100") int limit
    ) {
        return ResponseEntity.ok(archiveService.searchColdArchives(query, year, result, limit));
    }

    @GetMapping("/archive/download")
    public ResponseEntity<?> downloadArchive(@RequestParam String path) {
        try {
            Path file = archiveService.resolveArchiveForDownload(path);
            Resource resource = new FileSystemResource(file);
            return ResponseEntity.ok()
                    .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + file.getFileName().toString() + "\"")
                    .contentType(MediaType.APPLICATION_OCTET_STREAM)
                    .body(resource);
        } catch (SecurityException | IllegalArgumentException ex) {
            return ResponseEntity.status(HttpStatus.BAD_REQUEST)
                    .body(Collections.singletonMap("error", ex.getMessage()));
        }
    }

    @PostMapping("/archive/restore-path")
    public ResponseEntity<?> restoreArchiveFromPath(@RequestBody Map<String, String> body) {
        try {
            String path = body != null ? body.get("path") : null;
            return ResponseEntity.ok(archiveService.restoreFromArchivePath(path));
        } catch (Exception ex) {
            return ResponseEntity.badRequest()
                    .body(Collections.singletonMap("error", "Restore failed: " + ex.getMessage()));
        }
    }

    @PostMapping("/archive/restore-upload")
    public ResponseEntity<?> restoreArchiveFromUpload(@RequestParam("file") MultipartFile file) {
        try {
            if (file == null || file.isEmpty()) {
                return ResponseEntity.badRequest().body(Collections.singletonMap("error", "Backup file is required."));
            }
            return ResponseEntity.ok(archiveService.restoreFromStream(file.getInputStream(), file.getOriginalFilename()));
        } catch (Exception ex) {
            return ResponseEntity.badRequest()
                    .body(Collections.singletonMap("error", "Restore failed: " + ex.getMessage()));
        }
    }

    // -------------------------------------------------------------------------
    // Legacy External Scanner Process Controls (Preserved)
    // -------------------------------------------------------------------------
    @PostMapping("/start-scanner")
    public ResponseEntity<?> startScanner() {
        if (scannerProcess != null && scannerProcess.isAlive()) {
            return ResponseEntity.badRequest().body(Collections.singletonMap("error", "Scanner is already running."));
        }
        try {
            java.io.File dir = new java.io.File(System.getProperty("user.dir")).getParentFile();
            java.io.File cvDir = new java.io.File(dir, "cv-inspection");

            ProcessBuilder pb = new ProcessBuilder("python", "vision_engine.py");
            pb.directory(cvDir);
            pb.redirectErrorStream(true);

            scannerProcess = pb.start();
            return ResponseEntity.ok(Collections.singletonMap("message", "Optical Vision Engine started."));
        } catch (Exception e) {
            return ResponseEntity.internalServerError()
                    .body(Collections.singletonMap("error", "Failed to start engine: " + e.getMessage()));
        }
    }

    @PostMapping("/stop-scanner")
    public ResponseEntity<?> stopScanner() {
        if (scannerProcess != null && scannerProcess.isAlive()) {
            scannerProcess.destroy();
            return ResponseEntity.ok(Collections.singletonMap("message", "Optical Vision Engine stopped."));
        }
        return ResponseEntity.ok(Collections.singletonMap("message", "Optical Vision Engine is not running."));
    }

    @GetMapping("/scanner-status")
    public ResponseEntity<?> getScannerStatus() {
        boolean isRunning = scannerProcess != null && scannerProcess.isAlive();
        return ResponseEntity.ok(Collections.singletonMap("running", isRunning));
    }
}
