package com.mes.factory.service;

import com.mes.factory.dto.VisionCheckpointDto;
import com.mes.factory.dto.VisionResultDto;
import com.mes.factory.entity.postgres.*;
import com.mes.factory.repository.postgres.*;
import com.mes.factory.security.CustomUserDetails;
import com.mes.factory.security.MasterAuthorityVault;
import com.mes.factory.websocket.MesEventPublisher;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Duration;
import java.time.LocalTime;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;

@Service
public class VisionService {

    private static final ZoneId IST = ZoneId.of("Asia/Kolkata");
    private static final DateTimeFormatter NC_TS_FMT = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss");
    private static final AtomicInteger NC_SEQ = new AtomicInteger(0);
    private static final String DEFAULT_MASTER_KEY = "prajwal";

    private final VisionInspectionResultRepository resultRepository;
    private final VisionInspectionCheckpointRepository checkpointRepository;
    private final VisionNfcShiftSessionRepository shiftSessionRepository;
    private final VisionNcEscalationRepository escalationRepository;
    private final VisionShiftRepository visionShiftRepository;
    private final VisionDispatchScanRepository dispatchScanRepository;
    private final UserRepository userRepository;
    private final FactoryRepository factoryRepository;
    private final MesEventPublisher eventPublisher;
    private final VisionEmailService emailService;
    private final IotService iotService;
    private final MasterAuthorityVault masterAuthorityVault;
    private final PasswordEncoder passwordEncoder;
    private final UserAuthAuditLogRepository authAuditLogRepository;

    public VisionService(
            VisionInspectionResultRepository resultRepository,
            VisionInspectionCheckpointRepository checkpointRepository,
            VisionNfcShiftSessionRepository shiftSessionRepository,
            VisionNcEscalationRepository escalationRepository,
            VisionShiftRepository visionShiftRepository,
            VisionDispatchScanRepository dispatchScanRepository,
            UserRepository userRepository,
            FactoryRepository factoryRepository,
            MesEventPublisher eventPublisher,
            VisionEmailService emailService,
            IotService iotService,
            MasterAuthorityVault masterAuthorityVault,
            PasswordEncoder passwordEncoder,
            UserAuthAuditLogRepository authAuditLogRepository
    ) {
        this.resultRepository = resultRepository;
        this.checkpointRepository = checkpointRepository;
        this.shiftSessionRepository = shiftSessionRepository;
        this.escalationRepository = escalationRepository;
        this.visionShiftRepository = visionShiftRepository;
        this.dispatchScanRepository = dispatchScanRepository;
        this.userRepository = userRepository;
        this.factoryRepository = factoryRepository;
        this.eventPublisher = eventPublisher;
        this.emailService = emailService;
        this.iotService = iotService;
        this.masterAuthorityVault = masterAuthorityVault;
        this.passwordEncoder = passwordEncoder;
        this.authAuditLogRepository = authAuditLogRepository;
    }

    public List<VisionShift> listShifts() {
        return visionShiftRepository.findAllByOrderByStartTimeAsc();
    }

    @Transactional
    public VisionShift createShift(String shiftName, String startTime, String endTime, Integer breakMins) {
        if (shiftName == null || shiftName.isBlank()) {
            throw new IllegalArgumentException("Shift name is required.");
        }
        String st = normalizeHhMm(startTime);
        String et = normalizeHhMm(endTime);
        VisionShift s = new VisionShift();
        s.setShiftName(shiftName.trim());
        s.setStartTime(st);
        s.setEndTime(et);
        s.setBreakMins(breakMins != null ? Math.max(0, breakMins) : 0);
        s.setIsActive(Boolean.TRUE);
        s.setCreatedAt(OffsetDateTime.now());
        return visionShiftRepository.save(s);
    }

    @Transactional
    public void deleteShift(Long id) {
        visionShiftRepository.deleteById(id);
    }

    private String normalizeHhMm(String raw) {
        if (raw == null || raw.isBlank()) {
            throw new IllegalArgumentException("Start and end times are required (HH:mm).");
        }
        String clean = raw.trim();
        if (clean.length() >= 5) clean = clean.substring(0, 5);
        LocalTime.parse(clean); // validates HH:mm
        return clean;
    }

    /**
     * Shift detection with 30-minute early grace period for RFID/NFC tap-in:
     * If a worker taps in up to 30 minutes BEFORE the next shift starts (e.g. 05:35 for 06:00 Shift A),
     * assign them to that upcoming shift. Once tapped in, their shift stays locked until they tap out
     * (so working 20-30 min overtime past shift end still credits their shift).
     */
    public String detectShiftForTapIn() {
        LocalTime now = ZonedDateTime.now(IST).toLocalTime();
        List<VisionShift> configured = visionShiftRepository.findByIsActiveTrueOrderByStartTimeAsc();
        int nowMin = now.getHour() * 60 + now.getMinute();

        // 1. Check if within 30 minutes BEFORE any shift's start time
        for (VisionShift s : configured) {
            try {
                LocalTime start = LocalTime.parse(s.getStartTime().substring(0, 5));
                int startMin = start.getHour() * 60 + start.getMinute();
                int diff = (startMin - nowMin + 1440) % 1440;
                if (diff > 0 && diff <= 30) {
                    return s.getShiftName() + " (" + s.getStartTime() + " - " + s.getEndTime() + ")";
                }
            } catch (Exception ignored) {
            }
        }
        return detectCurrentShift();
    }

    @Transactional
    public VisionNfcShiftSession startFreshShiftSession(User user, String stationName) {
        Map<String, Object> res = handleRfidBadgeToggle(user, stationName, null, false);
        return (VisionNfcShiftSession) res.get("session");
    }

    /**
     * Role-safe RFID badge handler:
     * - If allowTapOut == true and the SAME operator is already active (> 4s): ends shift & signals camera STOP.
     * - If a DIFFERENT operator is active (forgot to tap out / lost card): auto-closes previous operator's shift
     *   (logs AUTO_HANDOVER_LOGOUT), starts new operator's shift, and signals camera START.
     * - Otherwise: starts fresh shift and signals camera START.
     */
    @Transactional
    public Map<String, Object> handleRfidBadgeToggle(User user, String stationName, String clientIp, boolean allowTapOut) {
        String station = (stationName == null || stationName.isBlank()) ? "STATION-1" : stationName.trim();
        String shift = detectShiftForTapIn();
        List<VisionNfcShiftSession> activeSessions = shiftSessionRepository.findByStationNameAndIsActiveTrue(station);
        OffsetDateTime now = OffsetDateTime.now();

        Map<String, Object> out = new LinkedHashMap<>();

        if (allowTapOut) {
            for (VisionNfcShiftSession active : activeSessions) {
                boolean sameUser = active.getUserId() != null && active.getUserId().equals(user.getId());
                if (sameUser) {
                    long secs = active.getTappedInAt() != null
                            ? Duration.between(active.getTappedInAt(), now).getSeconds()
                            : 10;
                    if (secs < 4) {
                        out.put("action", "DEBOUNCED");
                        out.put("cameraAction", "KEEP");
                        out.put("session", active);
                        return out;
                    }
                    long mins = Math.max(0, secs / 60);
                    active.setIsActive(false);
                    active.setTappedOutAt(now);
                    shiftSessionRepository.save(active);

                    recordAuthAuditEvent(
                            user.getId(), user.getUsername(), user.getFullName(), user.getRole().name(),
                            "RFID_SHIFT_TAP_OUT", "RFID_CARD", station, clientIp,
                            "Shift ended via RFID card tap-out (" + active.getShiftName() + "). Camera set to standby.",
                            mins
                    );

                    out.put("action", "TAPPED_OUT");
                    out.put("cameraAction", "STOP");
                    out.put("operatorName", user.getFullName());
                    out.put("durationMins", mins);
                    out.put("shiftName", active.getShiftName());
                    return out;
                }
            }
        }

        // Auto-handover: close any previous operator's active shift on this station
        String previousOperator = null;
        for (VisionNfcShiftSession s : activeSessions) {
            long mins = s.getTappedInAt() != null
                    ? Math.max(0, Duration.between(s.getTappedInAt(), now).toMinutes())
                    : 0;
            s.setIsActive(false);
            s.setTappedOutAt(now);
            boolean isDifferent = s.getUserId() == null || !s.getUserId().equals(user.getId());
            if (isDifferent) {
                previousOperator = s.getOperatorName();
                recordAuthAuditEvent(
                        s.getUserId(), null, s.getOperatorName(), s.getRole(),
                        "AUTO_HANDOVER_LOGOUT", "RFID_CARD", station, clientIp,
                        "Automatically signed out when " + user.getFullName() + " tapped in for shift handover.",
                        mins
                );
            }
        }
        if (!activeSessions.isEmpty()) {
            shiftSessionRepository.saveAll(activeSessions);
        }

        VisionNfcShiftSession session = VisionNfcShiftSession.builder()
                .userId(user.getId())
                .operatorName(user.getFullName())
                .employeeCode(user.getEmployeeCode())
                .role(user.getRole().name())
                .nfcUid(user.getNfcUid() != null ? user.getNfcUid() : user.getUsername().toUpperCase())
                .shiftName(shift)
                .stationName(station)
                .isActive(true)
                .build();
        session = shiftSessionRepository.save(session);

        recordAuthAuditEvent(
                user.getId(), user.getUsername(), user.getFullName(), user.getRole().name(),
                "RFID_SHIFT_TAP_IN", "RFID_CARD", station, clientIp,
                previousOperator != null
                        ? "Shift started (" + shift + ") with automatic handover from " + previousOperator + ". Camera activated."
                        : "Shift started (" + shift + "). Camera activated.",
                null
        );

        out.put("action", previousOperator != null ? "HANDOVER_LOGIN" : "TAPPED_IN");
        out.put("cameraAction", "START");
        out.put("previousOperator", previousOperator);
        out.put("session", session);
        return out;
    }

    public void recordAuthAuditEvent(
            UUID userId,
            String username,
            String fullName,
            String role,
            String eventType,
            String authMethod,
            String stationName,
            String clientIp,
            String details,
            Long sessionDurationMins
    ) {
        try {
            authAuditLogRepository.save(UserAuthAuditLog.builder()
                    .userId(userId)
                    .username(username)
                    .fullName(fullName)
                    .role(role)
                    .eventType(eventType)
                    .authMethod(authMethod)
                    .stationName(stationName)
                    .clientIp(clientIp)
                    .details(details)
                    .sessionDurationMins(sessionDurationMins)
                    .build());
        } catch (Exception ignored) {
            // Never block authentication on audit write
        }
    }

    public List<UserAuthAuditLog> listAuthAuditLogs(String role, String search) {
        List<UserAuthAuditLog> all = authAuditLogRepository.findTop200ByOrderByCreatedAtDesc();
        return all.stream()
                .filter(l -> role == null || role.isBlank() || "ALL".equalsIgnoreCase(role)
                        || role.equalsIgnoreCase(l.getRole()))
                .filter(l -> {
                    if (search == null || search.isBlank()) return true;
                    String q = search.trim().toLowerCase();
                    return (l.getFullName() != null && l.getFullName().toLowerCase().contains(q))
                            || (l.getUsername() != null && l.getUsername().toLowerCase().contains(q))
                            || (l.getEventType() != null && l.getEventType().toLowerCase().contains(q))
                            || (l.getDetails() != null && l.getDetails().toLowerCase().contains(q));
                })
                .collect(Collectors.toList());
    }

    public Map<String, Object> recordStationReset(String stationName, String clientIp) {
        String station = (stationName == null || stationName.isBlank()) ? "STATION-1" : stationName.trim();
        CustomUserDetails current = getCurrentAuthenticatedUser();
        recordAuthAuditEvent(
                current != null ? current.getUserId() : null,
                current != null ? current.getUsername() : "station-operator",
                current != null ? current.getFullName() : "Station Operator",
                current != null ? current.getRole() : "WORKER",
                "STATION_RESET",
                "STATION_UI",
                station,
                clientIp,
                "Operator triggered camera & inspection cycle reset (shift remains active).",
                null
        );
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("status", "ok");
        out.put("station", station);
        out.put("message", "Station reset recorded.");
        return out;
    }

    public String detectCurrentShift() {
        LocalTime now = ZonedDateTime.now(IST).toLocalTime();
        List<VisionShift> configured = visionShiftRepository.findByIsActiveTrueOrderByStartTimeAsc();
        for (VisionShift s : configured) {
            try {
                LocalTime start = LocalTime.parse(s.getStartTime().substring(0, 5));
                LocalTime end = LocalTime.parse(s.getEndTime().substring(0, 5));
                boolean inRange = start.isBefore(end)
                        ? (!now.isBefore(start) && now.isBefore(end))
                        : (!now.isBefore(start) || now.isBefore(end)); // overnight shift
                if (inRange) {
                    return s.getShiftName() + " (" + s.getStartTime() + " - " + s.getEndTime() + ")";
                }
            } catch (Exception ignored) {
            }
        }
        int hour = now.getHour();
        if (hour >= 6 && hour < 14) return "Shift A (06:00 - 14:00)";
        if (hour >= 14 && hour < 22) return "Shift B (14:00 - 22:00)";
        return "Shift C (22:00 - 06:00)";
    }

    // -------------------------------------------------------------------------
    // NFC Worker Badge Registry & Shift Sessions
    // -------------------------------------------------------------------------
    public List<Map<String, Object>> listUsersWithNfc() {
        return userRepository.findAllByOrderByFullNameAsc().stream().map(u -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", u.getId());
            m.put("fullName", u.getFullName());
            m.put("username", u.getUsername());
            m.put("employeeCode", u.getEmployeeCode());
            m.put("role", u.getRole().name());
            m.put("department", u.getDepartment());
            m.put("isActive", u.getIsActive());
            m.put("nfcUid", u.getNfcUid());
            m.put("hasAuthorityPin", u.getAuthorityPin() != null && !u.getAuthorityPin().isBlank());
            return m;
        }).collect(Collectors.toList());
    }

    @Transactional
    public Map<String, Object> updateUserNfc(UUID userId, String nfcUid, String authorityPin) {
        User user = userRepository.findById(userId)
                .orElseThrow(() -> new IllegalArgumentException("User not found"));

        CustomUserDetails current = getCurrentAuthenticatedUser();
        if (current != null) {
            User caller = userRepository.findById(current.getUserId()).orElse(null);
            boolean callerIsDev = caller != null && caller.isEffectiveDeveloper();
            boolean callerIsSuper = caller != null && caller.isEffectiveSuperAdmin();
            if (user.isEffectiveDeveloper() && !callerIsDev) {
                throw new SecurityException("Developer credentials can only be modified by a Developer.");
            }
            if (user.isEffectiveSuperAdmin() && !user.isEffectiveDeveloper()
                    && !callerIsDev && !(callerIsSuper && user.getId().equals(current.getUserId()))) {
                throw new SecurityException("Super-Admin credentials can only be modified by a Developer or the Super-Admin.");
            }
        }

        if (nfcUid != null) {
            String trimmed = nfcUid.trim().toUpperCase();
            if (trimmed.isEmpty()) {
                user.setNfcUid(null);
            } else {
                if (masterAuthorityVault.isReservedMasterCard(trimmed)) {
                    throw new IllegalArgumentException("This RFID / NFC card is reserved for AQS system authority.");
                }
                userRepository.findByNfcUidIgnoreCase(trimmed).ifPresent(existing -> {
                    if (!existing.getId().equals(userId)) {
                        throw new IllegalStateException(
                                "NFC badge '" + trimmed + "' is already assigned to " + existing.getFullName()
                        );
                    }
                });
                user.setNfcUid(trimmed);
            }
        }

        if (authorityPin != null) {
            String trimmedPin = authorityPin.trim();
            user.setAuthorityPin(trimmedPin.isEmpty() ? null : passwordEncoder.encode(trimmedPin));
        }

        User saved = userRepository.save(user);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", saved.getId());
        out.put("fullName", saved.getFullName());
        out.put("employeeCode", saved.getEmployeeCode());
        out.put("role", saved.getRole().name());
        out.put("nfcUid", saved.getNfcUid());
        out.put("hasAuthorityPin", saved.getAuthorityPin() != null && !saved.getAuthorityPin().isBlank());
        return out;
    }

    @Transactional
    public VisionNfcShiftSession tapInWorker(String badgeInput, String shiftName, String stationName) {
        String key = badgeInput == null ? "" : badgeInput.trim();
        if (key.isEmpty()) {
            throw new IllegalArgumentException("NFC UID or Employee Code is required.");
        }

        String station = (stationName == null || stationName.isBlank()) ? "STATION-1" : stationName.trim();
        String shift = (shiftName == null || shiftName.isBlank()) ? detectShiftForTapIn() : shiftName.trim();

        Optional<MasterAuthorityVault.MasterProfile> masterOpt = masterAuthorityVault.unlockByRfid(key);
        User user;
        String storedSessionBadge;
        if (masterOpt.isPresent()) {
            MasterAuthorityVault.MasterProfile mp = masterOpt.get();
            user = masterAuthorityVault.provisionOrSyncMasterUser(mp);
            storedSessionBadge = mp.maskedCardLabel();
        } else {
            user = userRepository.findByNfcUidIgnoreCase(key)
                    .or(() -> userRepository.findByEmployeeCodeIgnoreCase(key))
                    .or(() -> userRepository.findByUsername(key))
                    .orElseThrow(() -> new IllegalArgumentException(
                            "Unrecognized NFC badge. Assign this UID to a worker in Vision Results -> NFC Registry."
                    ));
            storedSessionBadge = user.getNfcUid() != null ? user.getNfcUid() : key.toUpperCase();
        }

        if (Boolean.FALSE.equals(user.getIsActive())) {
            throw new IllegalStateException("User account '" + user.getFullName() + "' is inactive.");
        }

        // Check if the SAME operator is already active on this station -> Tap again = Sign Out!
        List<VisionNfcShiftSession> activeSessions = shiftSessionRepository.findByStationNameAndIsActiveTrue(station);
        OffsetDateTime now = OffsetDateTime.now();

        for (VisionNfcShiftSession active : activeSessions) {
            boolean sameUser = active.getUserId() != null && active.getUserId().equals(user.getId());
            if (sameUser) {
                // Prevent accidental instant double-read (< 4 seconds) from immediately logging out
                if (active.getTappedInAt() != null && Duration.between(active.getTappedInAt(), now).getSeconds() < 4) {
                    return active;
                }
                active.setIsActive(false);
                active.setTappedOutAt(now);
                return shiftSessionRepository.save(active);
            }
        }

        // Otherwise end any previously active sessions on this station and sign this operator IN
        for (VisionNfcShiftSession s : activeSessions) {
            s.setIsActive(false);
            s.setTappedOutAt(now);
        }
        shiftSessionRepository.saveAll(activeSessions);

        VisionNfcShiftSession session = VisionNfcShiftSession.builder()
                .userId(user.getId())
                .operatorName(user.getFullName())
                .employeeCode(user.getEmployeeCode())
                .role(user.getAuthorityTier())
                .nfcUid(storedSessionBadge)
                .shiftName(shift)
                .stationName(station)
                .isActive(true)
                .build();

        return shiftSessionRepository.save(session);
    }

    public Optional<VisionNfcShiftSession> getActiveShiftSession(String stationName) {
        String station = (stationName == null || stationName.isBlank()) ? "STATION-1" : stationName.trim();
        return shiftSessionRepository.findFirstByStationNameAndIsActiveTrueOrderByTappedInAtDesc(station);
    }

    @Transactional
    public void signOutStation(String stationName) {
        String station = (stationName == null || stationName.isBlank()) ? "STATION-1" : stationName.trim();
        List<VisionNfcShiftSession> activeSessions = shiftSessionRepository.findByStationNameAndIsActiveTrue(station);
        OffsetDateTime now = OffsetDateTime.now();
        for (VisionNfcShiftSession s : activeSessions) {
            s.setIsActive(false);
            s.setTappedOutAt(now);
        }
        shiftSessionRepository.saveAll(activeSessions);
    }

    public List<VisionNfcShiftSession> listShiftSessions() {
        return shiftSessionRepository.findTop100ByOrderByTappedInAtDesc();
    }

    // -------------------------------------------------------------------------
    // Repeat-Scan & NC Closure Gatekeeping Lookup
    // -------------------------------------------------------------------------
    public Map<String, Object> getPartHistory(String dataMatrix) {
        String dm = dataMatrix == null ? "" : dataMatrix.trim();
        List<VisionInspectionResult> results = dm.isEmpty()
                ? Collections.emptyList()
                : resultRepository.findByDataMatrixIgnoreCaseOrderByCreatedAtDesc(dm);
        List<VisionNcEscalation> priorNcs = dm.isEmpty()
                ? Collections.emptyList()
                : escalationRepository.findByDataMatrixIgnoreCaseOrderByEscalatedAtDesc(dm);

        VisionInspectionResult latestResult = results.isEmpty() ? null : results.get(0);
        VisionNcEscalation latestNc = priorNcs.isEmpty() ? null : priorNcs.get(0);

        String scanDecision;
        boolean allowed;
        String decisionTitle;
        String decisionMessage;

        if (latestResult == null && latestNc == null) {
            scanDecision = "ALLOW_NEW";
            allowed = true;
            decisionTitle = "New Part";
            decisionMessage = "Part has not been inspected before. Ready for autonomous inspection.";
        } else if (latestResult != null && "PASS".equalsIgnoreCase(latestResult.getOverallResult())) {
            scanDecision = "BLOCK_ALREADY_PASSED";
            allowed = false;
            decisionTitle = "Already Cleared (All Green)";
            decisionMessage = "Part " + dm + " already passed all checks and is cleared. Re-scanning is not permitted.";
        } else if (latestNc != null
                && "CLEARED".equalsIgnoreCase(latestNc.getStatus())
                && "REWORK".equalsIgnoreCase(latestNc.getDisposition())) {
            scanDecision = "ALLOW_REWORK_RESCAN";
            allowed = true;
            decisionTitle = "Rework Re-Inspection Authorized";
            decisionMessage = "Prior NC " + latestNc.getNcCode() + " was closed as REWORK by "
                    + (latestNc.getClearedByName() != null ? latestNc.getClearedByName() : "Higher Authority")
                    + ". Re-inspection entry is permitted.";
        } else {
            scanDecision = "BLOCK_NOT_REWORK";
            allowed = false;
            String reason = latestNc != null
                    ? (latestNc.getNcCode() + " is " + latestNc.getStatus()
                        + (latestNc.getDisposition() != null ? " (" + latestNc.getDisposition() + ")" : ""))
                    : "previous inspection failed without REWORK clearance";
            decisionTitle = "Re-Scan Denied";
            decisionMessage = "Part " + dm + " cannot be re-scanned because " + reason
                    + ". Only parts cleared as REWORK after NC closure may re-enter.";
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("dataMatrix", dm);
        out.put("totalScans", results.size());
        out.put("hasPriorNc", !priorNcs.isEmpty());
        out.put("priorNcCount", priorNcs.size());
        out.put("latestNc", latestNc);
        out.put("latestResult", latestResult);
        out.put("priorNcs", priorNcs);
        out.put("priorResults", results);
        out.put("allowed", allowed);
        out.put("scanDecision", scanDecision);
        out.put("decisionTitle", decisionTitle);
        out.put("decisionMessage", decisionMessage);
        return out;
    }

    // -------------------------------------------------------------------------
    // Submit Inspection Result + Hard NC Line-Stop Escalation + Repeat-NC Log
    // -------------------------------------------------------------------------
    @Transactional
    public Map<String, Object> submitInspectionResult(VisionResultDto dto) {
        String station = (dto.getCameraStation() == null || dto.getCameraStation().isBlank())
                ? "STATION-1"
                : dto.getCameraStation().trim();

        // Enforce hard line-stop interlock at backend level
        Optional<VisionNcEscalation> activeLock = escalationRepository.findFirstByStationNameAndStatusOrderByEscalatedAtDesc(station, "LOCKED")
                .or(() -> escalationRepository.findFirstByStatusOrderByEscalatedAtDesc("LOCKED"));
        if (activeLock.isPresent()) {
            throw new IllegalStateException(
                    "INSPECTION_LOCKED: Active NC Escalation " + activeLock.get().getNcCode() +
                            " requires Higher Authority clearance before scanning another part."
            );
        }

        OffsetDateTime parsedInspectedAt = parseTimestamp(dto.getInspectedAt());
        String dm = (dto.getDataMatrix() == null || dto.getDataMatrix().isBlank())
                ? dto.getPartId()
                : dto.getDataMatrix().trim();

        // Enforce part re-scan & NC rework closure rules at backend level
        Map<String, Object> eligibility = getPartHistory(dm);
        if (!Boolean.TRUE.equals(eligibility.get("allowed"))) {
            throw new IllegalArgumentException(
                    eligibility.get("scanDecision") + ": " + eligibility.get("decisionMessage")
            );
        }

        // Resolve operator from DTO, active NFC shift session, or current logged-in user
        UUID operatorId = dto.getOperatorId();
        String operatorName = dto.getOperatorName();
        String operatorNfcUid = dto.getOperatorNfcUid();
        String shiftName = dto.getShiftName();

        Optional<VisionNfcShiftSession> activeSession = getActiveShiftSession(station);
        if (activeSession.isPresent()) {
            VisionNfcShiftSession s = activeSession.get();
            if (operatorId == null) operatorId = s.getUserId();
            if (operatorName == null || operatorName.isBlank()) operatorName = s.getOperatorName();
            if (operatorNfcUid == null || operatorNfcUid.isBlank()) operatorNfcUid = s.getNfcUid();
            if (shiftName == null || shiftName.isBlank()) shiftName = s.getShiftName();
        }
        if (operatorName == null || operatorName.isBlank()) {
            CustomUserDetails currentUser = getCurrentAuthenticatedUser();
            if (currentUser != null) {
                operatorId = currentUser.getUserId();
                operatorName = currentUser.getFullName();
            } else {
                operatorName = "Unassigned Operator";
            }
        }
        if (shiftName == null || shiftName.isBlank()) {
            shiftName = detectCurrentShift();
        }

        // Repeat-Scan & Prior-NC detection
        int scanAttempt = (int) resultRepository.countByDataMatrixIgnoreCase(dm) + 1;
        List<VisionNcEscalation> priorNcs = escalationRepository.findByDataMatrixIgnoreCaseOrderByEscalatedAtDesc(dm);
        boolean isRepeatNc = !priorNcs.isEmpty();
        String priorNcCode = isRepeatNc ? priorNcs.get(0).getNcCode() : null;

        if (isRepeatNc) {
            VisionNcEscalation latestPrior = priorNcs.get(0);
            latestPrior.setRepeatScanCount((latestPrior.getRepeatScanCount() == null ? 0 : latestPrior.getRepeatScanCount()) + 1);
            latestPrior.setLastRepeatScanAt(OffsetDateTime.now());
            escalationRepository.save(latestPrior);
        }

        List<VisionCheckpointDto> failedCps = dto.getCheckpoints() == null
                ? Collections.emptyList()
                : dto.getCheckpoints().stream()
                        .filter(c -> "FAIL".equalsIgnoreCase(c.getResult()))
                        .collect(Collectors.toList());

        int computedDefects = !failedCps.isEmpty()
                ? failedCps.size()
                : (dto.getDefectsFound() != null ? dto.getDefectsFound() : 0);

        VisionInspectionResult result = VisionInspectionResult.builder()
                .partId(dto.getPartId() != null && !dto.getPartId().isBlank() ? dto.getPartId() : dm)
                .dataMatrix(dm)
                .overallResult(dto.getOverallResult() != null ? dto.getOverallResult().toUpperCase() : "PASS")
                .inspectionMethod(dto.getInspectionMethod() != null ? dto.getInspectionMethod() : "AI_OPTICAL_STATION")
                .inspectedAt(parsedInspectedAt)
                .defectsFound(computedDefects)
                .operatorId(operatorId)
                .operatorName(operatorName)
                .operatorNfcUid(operatorNfcUid)
                .shiftName(shiftName)
                .cameraStation(station)
                .partSimilarity(dto.getPartSimilarity())
                .scanAttempt(scanAttempt)
                .isRepeatNc(isRepeatNc)
                .priorNcCode(priorNcCode)
                .snapshotBase64(null)
                .build();

        VisionInspectionResult savedResult = resultRepository.save(result);

        List<VisionInspectionCheckpoint> savedCheckpoints = new ArrayList<>();
        if (dto.getCheckpoints() != null && !dto.getCheckpoints().isEmpty()) {
            List<VisionInspectionCheckpoint> checkpoints = dto.getCheckpoints().stream().map(cp ->
                    VisionInspectionCheckpoint.builder()
                            .result(savedResult)
                            .checkpointId(cp.getId())
                            .checkpointName(cp.getName())
                            .balloon(cp.getBalloon())
                            .expectedClass(cp.getExpectedClass())
                            .aiClass(cp.getAiClass())
                            .aiConfidence(cp.getAiConfidence())
                            .resultStatus(cp.getResult())
                            .defectType(cp.getDefectType())
                            .build()
            ).collect(Collectors.toList());
            savedCheckpoints = checkpointRepository.saveAll(checkpoints);
            savedResult.setCheckpoints(savedCheckpoints);
        }

        VisionNcEscalation createdEscalation = null;
        if ("FAIL".equalsIgnoreCase(savedResult.getOverallResult())) {
            String combinedIds = failedCps.stream()
                    .map(VisionCheckpointDto::getId)
                    .filter(Objects::nonNull)
                    .filter(s -> !s.isBlank())
                    .distinct()
                    .collect(Collectors.joining(", "));
            if (combinedIds.isBlank()) combinedIds = "GENERAL";
            if (combinedIds.length() > 100) combinedIds = combinedIds.substring(0, 97) + "...";

            String combinedNames = failedCps.stream()
                    .map(VisionCheckpointDto::getName)
                    .filter(Objects::nonNull)
                    .filter(s -> !s.isBlank())
                    .distinct()
                    .collect(Collectors.joining(" + "));
            if (combinedNames.isBlank()) combinedNames = "Missing Machining Operation";
            if (combinedNames.length() > 255) combinedNames = combinedNames.substring(0, 252) + "...";

            String combinedBalloons = failedCps.stream()
                    .map(VisionCheckpointDto::getBalloon)
                    .filter(Objects::nonNull)
                    .filter(s -> !s.isBlank())
                    .distinct()
                    .collect(Collectors.joining(", "));
            if (combinedBalloons.isBlank()) combinedBalloons = null;
            else if (combinedBalloons.length() > 100) combinedBalloons = combinedBalloons.substring(0, 97) + "...";

            String combinedDefectTypes = failedCps.stream()
                    .map(VisionCheckpointDto::getDefectType)
                    .filter(Objects::nonNull)
                    .filter(s -> !s.isBlank())
                    .distinct()
                    .collect(Collectors.joining(" + "));
            if (combinedDefectTypes.isBlank()) combinedDefectTypes = "MISSING_OPERATION";
            if (combinedDefectTypes.length() > 255) combinedDefectTypes = combinedDefectTypes.substring(0, 252) + "...";

            String combinedAiClasses = failedCps.stream()
                    .map(VisionCheckpointDto::getAiClass)
                    .filter(Objects::nonNull)
                    .filter(s -> !s.isBlank())
                    .distinct()
                    .collect(Collectors.joining(", "));
            if (combinedAiClasses.isBlank()) combinedAiClasses = null;
            else if (combinedAiClasses.length() > 100) combinedAiClasses = combinedAiClasses.substring(0, 97) + "...";

            Double avgFailConf = failedCps.stream()
                    .map(VisionCheckpointDto::getAiConfidence)
                    .filter(Objects::nonNull)
                    .mapToDouble(Double::doubleValue)
                    .average()
                    .stream()
                    .boxed()
                    .findFirst()
                    .orElse(null);

            String ncCode = "VNC-" + ZonedDateTime.now(IST).format(NC_TS_FMT) + "-" +
                    String.format("%03d", NC_SEQ.updateAndGet(n -> (n + 1) % 1000));

            createdEscalation = VisionNcEscalation.builder()
                    .ncCode(ncCode)
                    .inspectionResultId(savedResult.getId())
                    .partId(savedResult.getPartId())
                    .dataMatrix(dm)
                    .missingOperationId(combinedIds)
                    .missingOperationName(combinedNames)
                    .balloon(combinedBalloons)
                    .defectType(combinedDefectTypes)
                    .aiClass(combinedAiClasses)
                    .aiConfidence(avgFailConf)
                    .defectImageBase64(null)
                    .operatorId(operatorId)
                    .operatorName(operatorName)
                    .operatorNfcUid(operatorNfcUid)
                    .shiftName(shiftName)
                    .stationName(station)
                    .status("LOCKED")
                    .repeatScanCount(isRepeatNc ? 1 : 0)
                    .lastRepeatScanAt(isRepeatNc ? OffsetDateTime.now() : null)
                    .build();

            createdEscalation = escalationRepository.save(createdEscalation);
            notifyHigherAuthority(createdEscalation, isRepeatNc);
            emailService.sendNcEscalationAsync(createdEscalation, isRepeatNc);
            iotService.onVisionNcRaised(createdEscalation);
        } else if (isRepeatNc) {
            notifyRepeatNcReturn(savedResult, priorNcCode);
            emailService.sendRepeatNcReturnAsync(savedResult, priorNcCode);
        } else {
            notifyInspectionRecorded(savedResult);
        }

        Map<String, Object> response = new LinkedHashMap<>();
        response.put("result", savedResult);
        response.put("escalation", createdEscalation);
        response.put("locked", createdEscalation != null);
        response.put("isRepeatNc", isRepeatNc);
        response.put("priorNcCode", priorNcCode);
        response.put("scanAttempt", scanAttempt);
        return response;
    }

    // -------------------------------------------------------------------------
    // Active Line-Stop Lock & Higher-Authority Clearance
    // -------------------------------------------------------------------------
    public Optional<VisionNcEscalation> getActiveLock(String stationName) {
        if (stationName != null && !stationName.isBlank()) {
            Optional<VisionNcEscalation> byStation = escalationRepository
                    .findFirstByStationNameAndStatusOrderByEscalatedAtDesc(stationName.trim(), "LOCKED");
            if (byStation.isPresent()) return byStation;
        }
        return escalationRepository.findFirstByStatusOrderByEscalatedAtDesc("LOCKED");
    }

    @Transactional
    public VisionNcEscalation clearNcEscalation(
            UUID escalationId,
            String nfcUid,
            String authorityPin,
            String disposition,
            String remarks
    ) {
        VisionNcEscalation esc = escalationRepository.findById(escalationId)
                .orElseThrow(() -> new IllegalArgumentException("NC Escalation not found."));

        if ("CLEARED".equalsIgnoreCase(esc.getStatus())) {
            return esc;
        }

        User authorityUser = resolveHigherAuthority(nfcUid, authorityPin);

        // Mask reserved Developer / Super-Admin master card digits so raw UID is never written to NC audit tables
        Optional<MasterAuthorityVault.MasterProfile> clearedByMaster = masterAuthorityVault.unlockByRfid(nfcUid);
        String resolvedRole = clearedByMaster.map(MasterAuthorityVault.MasterProfile::tier)
                .orElseGet(authorityUser::getAuthorityTier);
        String resolvedBadge = clearedByMaster.map(MasterAuthorityVault.MasterProfile::maskedCardLabel)
                .orElseGet(() -> (nfcUid != null && !nfcUid.isBlank())
                        ? nfcUid.trim().toUpperCase()
                        : authorityUser.getNfcUid());

        esc.setStatus("CLEARED");
        esc.setClearedByUserId(authorityUser.getId());
        esc.setClearedByName(authorityUser.getFullName());
        esc.setClearedByRole(resolvedRole);
        esc.setClearedByNfcUid(resolvedBadge);
        esc.setDisposition((disposition == null || disposition.isBlank()) ? "QUARANTINED" : disposition.trim().toUpperCase());
        esc.setClearanceRemarks(remarks != null ? remarks.trim() : "");
        esc.setClearedAt(OffsetDateTime.now());

        VisionNcEscalation saved = escalationRepository.save(esc);
        notifyNcCleared(saved);
        emailService.sendNcClearedAsync(saved);
        iotService.onVisionNcCleared(saved);
        return saved;
    }

    private User resolveHigherAuthority(String nfcUid, String authorityPin) {
        String configuredMaster = System.getenv("VISION_MASTER_KEY");
        String masterKey = (configuredMaster != null && !configuredMaster.isBlank())
                ? configuredMaster.trim()
                : DEFAULT_MASTER_KEY;

        // 0. Master Key Override (works without NFC card during setup or emergency clearance)
        boolean masterMatch =
                (authorityPin != null && authorityPin.trim().equalsIgnoreCase(masterKey)) ||
                (nfcUid != null && nfcUid.trim().equalsIgnoreCase(masterKey));
        if (masterMatch) {
            return User.builder()
                    .fullName("Prajwal (Master Key)")
                    .role(UserRole.ADMIN)
                    .nfcUid("MASTER-KEY")
                    .isActive(true)
                    .build();
        }

        // 0B. Encrypted Developer / Super-Admin Master RFID Card (works automatically on any customer install)
        if (nfcUid != null && !nfcUid.isBlank()) {
            Optional<MasterAuthorityVault.MasterProfile> masterOpt = masterAuthorityVault.unlockByRfid(nfcUid);
            if (masterOpt.isPresent()) {
                return masterAuthorityVault.provisionOrSyncMasterUser(masterOpt.get());
            }
        }

        // 1. Supervisor / Admin NFC Badge Tap
        if (nfcUid != null && !nfcUid.isBlank()) {
            User byBadge = userRepository.findByNfcUidIgnoreCase(nfcUid.trim())
                    .or(() -> userRepository.findByEmployeeCodeIgnoreCase(nfcUid.trim()))
                    .orElseThrow(() -> new SecurityException("Unrecognized Supervisor NFC badge."));
            ensureAuthorityRole(byBadge);
            return byBadge;
        }

        // 2. Higher-Authority PIN (supports BCrypt-hashed PINs + legacy plaintext fallback)
        if (authorityPin != null && !authorityPin.isBlank()) {
            String rawPin = authorityPin.trim();
            Optional<User> authUser = userRepository.findAll().stream()
                    .filter(u -> Boolean.TRUE.equals(u.getIsActive()) && isAuthorityRole(u.getRole()))
                    .filter(u -> u.getAuthorityPin() != null && !u.getAuthorityPin().isBlank())
                    .filter(u -> {
                        String stored = u.getAuthorityPin();
                        if (stored.startsWith("$2a$") || stored.startsWith("$2b$") || stored.startsWith("$2y$")) {
                            return passwordEncoder.matches(rawPin, stored);
                        }
                        return stored.equals(rawPin);
                    })
                    .findFirst();
            if (authUser.isPresent()) {
                return authUser.get();
            }
            throw new SecurityException("Invalid Higher-Authority PIN. Only active Supervisors or Admins can clear NC locks.");
        }

        // 3. Authenticated MES Session (ADMIN / SUPERVISOR)
        CustomUserDetails current = getCurrentAuthenticatedUser();
        if (current != null) {
            User loggedIn = userRepository.findById(current.getUserId())
                    .orElseThrow(() -> new SecurityException("Authenticated user not found."));
            ensureAuthorityRole(loggedIn);
            return loggedIn;
        }

        throw new SecurityException("Higher Authority authorization required: tap a Supervisor/Admin NFC badge, enter Authority PIN, or sign in as Admin/Supervisor.");
    }

    private boolean isAuthorityRole(UserRole role) {
        return role == UserRole.ADMIN || role == UserRole.SUPERVISOR;
    }

    private void ensureAuthorityRole(User user) {
        if (Boolean.FALSE.equals(user.getIsActive())) {
            throw new SecurityException("Authority account is inactive.");
        }
        if (!isAuthorityRole(user.getRole())) {
            throw new SecurityException(
                    user.getFullName() + " (" + user.getRole() + ") does not have Higher Authority clearance privileges (requires SUPERVISOR or ADMIN)."
            );
        }
    }

    // -------------------------------------------------------------------------
    // System Administrator / Developer: Purge All Vision Operational Data
    // -------------------------------------------------------------------------
    @Transactional
    public Map<String, Object> purgeAllVisionData(String masterKeyInput) {
        String configuredMaster = System.getenv("VISION_MASTER_KEY");
        String expectedKey = (configuredMaster != null && !configuredMaster.isBlank())
                ? configuredMaster.trim()
                : DEFAULT_MASTER_KEY;

        if (masterKeyInput == null || !masterKeyInput.trim().equalsIgnoreCase(expectedKey)) {
            throw new SecurityException("Invalid Master Key. System Administrator Master Key is required to purge all vision data.");
        }

        long ncs = escalationRepository.count();
        long checkpoints = checkpointRepository.count();
        long inspections = resultRepository.count();
        long sessions = shiftSessionRepository.count();

        escalationRepository.deleteAllInBatch();
        checkpointRepository.deleteAllInBatch();
        resultRepository.deleteAllInBatch();
        shiftSessionRepository.deleteAllInBatch();

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("deletedInspections", inspections);
        out.put("deletedCheckpoints", checkpoints);
        out.put("deletedEscalations", ncs);
        out.put("deletedShiftSessions", sessions);
        out.put("message", String.format(
                "System purged cleanly: deleted %d inspections, %d checkpoints, %d NC escalations, and %d shift sessions. Saved backups on disk were preserved.",
                inspections, checkpoints, ncs, sessions
        ));
        return out;
    }

    // -------------------------------------------------------------------------
    // Queries & KPI Reports (1M+ Scale Safe — Indexed SQL LIMIT, Zero findAll)
    // -------------------------------------------------------------------------
    public List<VisionInspectionResult> listResults(Boolean repeatNcOnly, String search) {
        boolean repeatOnly = Boolean.TRUE.equals(repeatNcOnly);
        String q = (search == null) ? "" : search.trim().toLowerCase(Locale.ROOT);
        if (q.isEmpty()) {
            return repeatOnly
                    ? resultRepository.findTop250ByIsRepeatNcTrueOrderByCreatedAtDesc()
                    : resultRepository.findTop250ByOrderByCreatedAtDesc();
        }
        return resultRepository.searchTop250(repeatOnly, "%" + q + "%");
    }

    public List<VisionNcEscalation> listEscalations(String status, Boolean repeatOnly, String search) {
        String normStatus = (status == null || status.isBlank() || "ALL".equalsIgnoreCase(status))
                ? ""
                : status.trim().toUpperCase(Locale.ROOT);
        boolean repOnly = Boolean.TRUE.equals(repeatOnly);
        String q = (search == null) ? "" : search.trim().toLowerCase(Locale.ROOT);
        if (normStatus.isEmpty() && !repOnly && q.isEmpty()) {
            return escalationRepository.findTop300ByOrderByEscalatedAtDesc();
        }
        return escalationRepository.searchTop300(normStatus, repOnly, q.isEmpty() ? "" : "%" + q + "%");
    }

    // -------------------------------------------------------------------------
    // Pre-Dispatch Gate 2D Data Matrix Verification & Audit Log
    // -------------------------------------------------------------------------
    @Transactional
    public Map<String, Object> verifyPartForDispatch(String rawDataMatrix, String stationName, boolean recordScan) {
        String dm = rawDataMatrix == null ? "" : rawDataMatrix.replaceAll("[\\r\\n\\t]+", "").trim();
        if (dm.isEmpty()) {
            throw new IllegalArgumentException("2D Data Matrix serial is required.");
        }
        String station = (stationName == null || stationName.isBlank()) ? "DISPATCH-1" : stationName.trim();

        List<VisionInspectionResult> results = resultRepository.findByDataMatrixIgnoreCaseOrderByCreatedAtDesc(dm);
        List<VisionNcEscalation> ncs = escalationRepository.findByDataMatrixIgnoreCaseOrderByEscalatedAtDesc(dm);
        List<VisionDispatchScan> priorDispatchScans = dispatchScanRepository.findByDataMatrixIgnoreCaseOrderByScannedAtDesc(dm);

        VisionInspectionResult latestResult = results.isEmpty() ? null : results.get(0);
        VisionNcEscalation latestNc = ncs.isEmpty() ? null : ncs.get(0);
        VisionNcEscalation lockedNc = ncs.stream()
                .filter(n -> "LOCKED".equalsIgnoreCase(n.getStatus()))
                .findFirst()
                .orElse(null);

        String verdict;
        String tone; // GREEN | RED | AMBER
        boolean clearedForDispatch;
        String headline;
        String subheadline;
        String actionGuidance;

        if (lockedNc != null) {
            verdict = "REJECTED_NC_LOCKED";
            tone = "RED";
            clearedForDispatch = false;
            headline = "DO NOT DISPATCH — ACTIVE NC LOCK";
            subheadline = lockedNc.getNcCode() + " is currently LOCKED (" + lockedNc.getMissingOperationName() + ").";
            actionGuidance = "Hold part immediately and notify Quality Supervisor. Open NC has not been cleared.";
        } else if (latestResult == null && latestNc == null) {
            verdict = "NOT_INSPECTED";
            tone = "AMBER";
            clearedForDispatch = false;
            headline = "NOT YET INSPECTED";
            subheadline = "No AI optical inspection record exists for part " + dm + ".";
            actionGuidance = "Do NOT dispatch. Route this part to the 4-Camera AI Inspection Station first.";
        } else if (latestResult != null && "PASS".equalsIgnoreCase(latestResult.getOverallResult())) {
            verdict = "APPROVED";
            tone = "GREEN";
            clearedForDispatch = true;
            headline = "CLEARED FOR DISPATCH";
            boolean wasReworked = !ncs.isEmpty();
            subheadline = wasReworked
                    ? "All inspection sections verified PASS after rework re-inspection (Prior NC: " + ncs.get(0).getNcCode() + ")."
                    : "All optical inspection checkpoints verified PASS with zero defects.";
            actionGuidance = "Part is certified OK. Proceed with packing and dispatch.";
        } else if (latestNc != null
                && "CLEARED".equalsIgnoreCase(latestNc.getStatus())
                && "REWORK".equalsIgnoreCase(latestNc.getDisposition())) {
            verdict = "REWORK_PENDING_REINSPECTION";
            tone = "RED";
            clearedForDispatch = false;
            headline = "STOP — REWORK NOT RE-INSPECTED";
            subheadline = latestNc.getNcCode() + " was closed as REWORK by "
                    + (latestNc.getClearedByName() != null ? latestNc.getClearedByName() : "Supervisor")
                    + ", but part has not passed re-inspection yet.";
            actionGuidance = "Return part to the AI Vision Station for mandatory post-rework re-inspection.";
        } else {
            verdict = "REJECTED_DISPOSITION";
            tone = "RED";
            clearedForDispatch = false;
            String disp = (latestNc != null && latestNc.getDisposition() != null && !latestNc.getDisposition().isBlank())
                    ? latestNc.getDisposition().toUpperCase()
                    : "REJECTED";
            headline = "REJECTED (" + disp + ") — DO NOT DISPATCH";
            subheadline = latestNc != null
                    ? (latestNc.getNcCode() + " failed " + latestNc.getMissingOperationName() + " — Disposition: " + disp + ".")
                    : "Latest optical inspection failed (" + (latestResult != null ? latestResult.getDefectsFound() : 1) + " defect(s)).";
            actionGuidance = "Segregate immediately into Quarantine / Red Bin. Part is NOT authorized for dispatch.";
        }

        // Previous approved dispatch check info (helps spot accidental double-boxing without false-alarming red)
        VisionDispatchScan previousApprovedDispatch = priorDispatchScans.stream()
                .filter(s -> "APPROVED".equalsIgnoreCase(s.getVerdict()))
                .findFirst()
                .orElse(null);

        // Deduplicate same-day identical verdicts so scanning the same part again never inflates counts or spams rows
        OffsetDateTime startOfTodayUtc = ZonedDateTime.now(IST).toLocalDate().atStartOfDay(IST).toOffsetDateTime();
        VisionDispatchScan latestTodayScan = priorDispatchScans.stream()
                .filter(s -> s.getScannedAt() != null && !s.getScannedAt().isBefore(startOfTodayUtc))
                .findFirst()
                .orElse(null);
        boolean duplicateScan = latestTodayScan != null && verdict.equalsIgnoreCase(latestTodayScan.getVerdict());

        VisionDispatchScan savedLog = latestTodayScan;
        if (recordScan && !duplicateScan) {
            CustomUserDetails currentUser = getCurrentAuthenticatedUser();
            savedLog = dispatchScanRepository.save(VisionDispatchScan.builder()
                    .dataMatrix(dm)
                    .verdict(verdict)
                    .summaryMessage(subheadline)
                    .inspectionResultId(latestResult != null ? latestResult.getId() : null)
                    .ncCode(lockedNc != null ? lockedNc.getNcCode() : (latestNc != null ? latestNc.getNcCode() : null))
                    .ncStatus(lockedNc != null ? lockedNc.getStatus() : (latestNc != null ? latestNc.getStatus() : null))
                    .ncDisposition(latestNc != null ? latestNc.getDisposition() : null)
                    .scannedByUserId(currentUser != null ? currentUser.getUserId() : null)
                    .scannedByName(currentUser != null ? currentUser.getFullName() : "Dispatch Operator")
                    .stationName(station)
                    .build());
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("dataMatrix", dm);
        out.put("verdict", verdict);
        out.put("tone", tone);
        out.put("clearedForDispatch", clearedForDispatch);
        out.put("headline", headline);
        out.put("subheadline", subheadline);
        out.put("actionGuidance", actionGuidance);
        out.put("verifiedAt", OffsetDateTime.now());
        out.put("duplicateScan", duplicateScan);
        out.put("totalInspectionScans", results.size());
        out.put("hasPriorNc", !ncs.isEmpty());
        out.put("wasReworkedAndPassed", clearedForDispatch && !ncs.isEmpty());
        out.put("latestResult", latestResult);
        out.put("checkpoints", latestResult != null && latestResult.getCheckpoints() != null
                ? latestResult.getCheckpoints()
                : Collections.emptyList());
        out.put("latestNc", lockedNc != null ? lockedNc : latestNc);
        out.put("priorNcs", ncs);
        out.put("priorDispatchCount", priorDispatchScans.size());
        out.put("previouslyDispatchedAt", previousApprovedDispatch != null ? previousApprovedDispatch.getScannedAt() : null);
        out.put("previouslyDispatchedBy", previousApprovedDispatch != null ? previousApprovedDispatch.getScannedByName() : null);
        out.put("dispatchScanLog", savedLog);
        return out;
    }

    public Map<String, Object> getDispatchGateSummary() {
        ZonedDateTime startOfTodayIst = ZonedDateTime.now(IST).toLocalDate().atStartOfDay(IST);
        List<VisionDispatchScan> todayScans = dispatchScanRepository
                .findByScannedAtAfterOrderByScannedAtDesc(startOfTodayIst.toOffsetDateTime());
        List<VisionDispatchScan> recentRaw = dispatchScanRepository.findTop200ByOrderByScannedAtDesc();

        // Count UNIQUE parts today using each part's LATEST verdict (prevents re-scans from inflating counts)
        Map<String, VisionDispatchScan> uniqueTodayByPart = new LinkedHashMap<>();
        for (VisionDispatchScan scan : todayScans) {
            if (scan.getDataMatrix() == null) continue;
            String key = scan.getDataMatrix().trim().toLowerCase();
            uniqueTodayByPart.putIfAbsent(key, scan);
        }

        long clearedToday = uniqueTodayByPart.values().stream()
                .filter(s -> "APPROVED".equalsIgnoreCase(s.getVerdict()))
                .count();
        long unscannedToday = uniqueTodayByPart.values().stream()
                .filter(s -> "NOT_INSPECTED".equalsIgnoreCase(s.getVerdict()))
                .count();
        long blockedToday = uniqueTodayByPart.size() - clearedToday - unscannedToday;

        // Deduplicate Recent Scans list to 1 latest entry per unique part (max 30 parts)
        Map<String, VisionDispatchScan> uniqueRecentByPart = new LinkedHashMap<>();
        for (VisionDispatchScan scan : recentRaw) {
            if (scan.getDataMatrix() == null) continue;
            String key = scan.getDataMatrix().trim().toLowerCase();
            uniqueRecentByPart.putIfAbsent(key, scan);
            if (uniqueRecentByPart.size() >= 30) break;
        }

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("totalToday", uniqueTodayByPart.size());
        out.put("clearedToday", clearedToday);
        out.put("blockedToday", blockedToday);
        out.put("unscannedToday", unscannedToday);
        out.put("currentShift", detectCurrentShift());
        out.put("recentScans", new ArrayList<>(uniqueRecentByPart.values()));
        return out;
    }

    public Map<String, Object> getSummary(String stationName) {
        long total = resultRepository.count();
        long passed = resultRepository.countByOverallResultIgnoreCase("PASS");
        long failed = Math.max(0, total - passed);
        long repeatNcScans = resultRepository.countByIsRepeatNcTrue();
        long lockedNcs = escalationRepository.countByStatus("LOCKED");
        long totalNcs = escalationRepository.count();
        long repeatNcParts = escalationRepository.countByRepeatScanCountGreaterThan(0);

        Map<String, Object> summary = new LinkedHashMap<>();
        summary.put("totalInspections", total);
        summary.put("passedCount", passed);
        summary.put("failedCount", failed);
        summary.put("firstPassYieldPct", total == 0 ? 100.0 : Math.round((passed * 1000.0) / total) / 10.0);
        summary.put("lockedNcCount", lockedNcs);
        summary.put("totalNcEscalations", totalNcs);
        summary.put("repeatNcScans", repeatNcScans);
        summary.put("repeatNcParts", repeatNcParts);
        summary.put("currentShift", detectCurrentShift());
        summary.put("activeSession", getActiveShiftSession(stationName).orElse(null));
        summary.put("activeLock", getActiveLock(stationName).orElse(null));
        return summary;
    }

    // -------------------------------------------------------------------------
    // Real-Time WebSocket Alerts to Higher Authority (Supervisors & Admins)
    // -------------------------------------------------------------------------
    private void notifyHigherAuthority(VisionNcEscalation esc, boolean isRepeat) {
        try {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("eventType", "VISION_NC_ESCALATION");
            payload.put("type", "error");
            payload.put("title", (isRepeat ? "REPEAT NC LOCKDOWN: " : "LINE-STOP NC: ") + esc.getNcCode());
            payload.put("message", "Part " + esc.getDataMatrix() + " failed " + esc.getMissingOperationName()
                    + " (Operator: " + esc.getOperatorName() + ", " + esc.getShiftName() + "). Line halted pending Higher Authority clearance.");
            payload.put("ncCode", esc.getNcCode());
            payload.put("escalationId", esc.getId());
            payload.put("dataMatrix", esc.getDataMatrix());
            payload.put("missingOperation", esc.getMissingOperationName());
            payload.put("operatorName", esc.getOperatorName());
            payload.put("shiftName", esc.getShiftName());
            payload.put("stationName", esc.getStationName());
            payload.put("aiClass", esc.getAiClass());
            payload.put("aiConfidence", esc.getAiConfidence());

            UUID factoryId = resolveFactoryId();
            eventPublisher.publishVisionNcAlert(factoryId, payload);
            if (factoryId != null) {
                List<User> authorities = new ArrayList<>();
                authorities.addAll(userRepository.findByFactoryIdAndRoleAndIsActiveTrue(factoryId, UserRole.ADMIN));
                authorities.addAll(userRepository.findByFactoryIdAndRoleAndIsActiveTrue(factoryId, UserRole.SUPERVISOR));
                for (User auth : authorities) {
                    eventPublisher.publishWorkerNotification(auth.getId(), payload);
                }
            }
        } catch (Exception ignored) {
            // Never fail transaction if WebSocket broadcast has no listeners
        }
    }

    private void notifyInspectionRecorded(VisionInspectionResult res) {
        try {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("eventType", "VISION_INSPECTION_RECORDED");
            payload.put("type", "success");
            payload.put("silent", true);
            payload.put("dataMatrix", res.getDataMatrix());
            payload.put("overallResult", res.getOverallResult());
            payload.put("operatorName", res.getOperatorName());
            payload.put("shiftName", res.getShiftName());
            eventPublisher.publishVisionNcAlert(resolveFactoryId(), payload);
        } catch (Exception ignored) {
        }
    }

    private void notifyRepeatNcReturn(VisionInspectionResult res, String priorNcCode) {
        try {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("eventType", "VISION_REPEAT_NC_SCAN");
            payload.put("type", "info");
            payload.put("title", "Repeat-NC Part Rescanned: " + res.getDataMatrix());
            payload.put("message", "Part " + res.getDataMatrix() + " (Prior NC: " + priorNcCode + ") rescanned (Attempt #"
                    + res.getScanAttempt() + ") with result " + res.getOverallResult() + ".");
            UUID factoryId = resolveFactoryId();
            if (factoryId != null) {
                eventPublisher.publishVisionNcAlert(factoryId, payload);
            }
        } catch (Exception ignored) {
        }
    }

    private void notifyNcCleared(VisionNcEscalation esc) {
        try {
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("eventType", "VISION_NC_CLEARED");
            payload.put("type", "success");
            payload.put("title", "NC Lock Cleared: " + esc.getNcCode());
            payload.put("message", esc.getClearedByName() + " (" + esc.getClearedByRole() + ") cleared "
                    + esc.getDataMatrix() + " [" + esc.getDisposition() + "]. Inspection resumed.");
            UUID factoryId = resolveFactoryId();
            if (factoryId != null) {
                eventPublisher.publishVisionNcAlert(factoryId, payload);
            }
        } catch (Exception ignored) {
        }
    }

    private UUID resolveFactoryId() {
        CustomUserDetails current = getCurrentAuthenticatedUser();
        if (current != null && current.getFactoryId() != null) {
            return current.getFactoryId();
        }
        return factoryRepository.findAll().stream().findFirst().map(Factory::getId).orElse(null);
    }

    private CustomUserDetails getCurrentAuthenticatedUser() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.getPrincipal() instanceof CustomUserDetails cud) {
            return cud;
        }
        return null;
    }

    private OffsetDateTime parseTimestamp(String raw) {
        if (raw == null || raw.isBlank()) return OffsetDateTime.now();
        try {
            return OffsetDateTime.parse(raw);
        } catch (Exception e) {
            try {
                return OffsetDateTime.parse(raw + "Z");
            } catch (Exception ignored) {
                return OffsetDateTime.now();
            }
        }
    }
}
