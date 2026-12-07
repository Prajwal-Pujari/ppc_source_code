package com.mes.factory.controller;

import com.mes.factory.dto.VisionResultDto;
import com.mes.factory.entity.postgres.VisionInspectionResult;
import com.mes.factory.entity.postgres.VisionNcEscalation;
import com.mes.factory.entity.postgres.VisionNfcShiftSession;
import com.mes.factory.service.VisionArchiveService;
import com.mes.factory.service.VisionService;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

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
    private static Process scannerProcess;

    public VisionController(VisionService visionService, VisionArchiveService archiveService) {
        this.visionService = visionService;
        this.archiveService = archiveService;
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
    // Multi-Year Data Archiving & Allocated Backup Folder Endpoints
    // -------------------------------------------------------------------------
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
