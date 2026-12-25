package com.mes.factory.service;

import com.mes.factory.dto.request.LoginRequest;
import com.mes.factory.dto.response.AuthResponse;
import com.mes.factory.entity.postgres.User;
import com.mes.factory.repository.postgres.UserRepository;
import com.mes.factory.security.CustomUserDetails;
import com.mes.factory.security.JwtTokenProvider;
import com.mes.factory.security.MasterAuthorityVault;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.OffsetDateTime;

@Service
public class AuthService {

    private static final Logger log = LoggerFactory.getLogger(AuthService.class);

    private final AuthenticationManager authenticationManager;
    private final JwtTokenProvider tokenProvider;
    private final UserRepository userRepository;
    private final VisionService visionService;
    private final MasterAuthorityVault masterAuthorityVault;

    public AuthService(AuthenticationManager authenticationManager,
                       JwtTokenProvider tokenProvider,
                       UserRepository userRepository,
                       VisionService visionService,
                       MasterAuthorityVault masterAuthorityVault) {
        this.authenticationManager = authenticationManager;
        this.tokenProvider = tokenProvider;
        this.userRepository = userRepository;
        this.visionService = visionService;
        this.masterAuthorityVault = masterAuthorityVault;
    }

    @Transactional
    public AuthResponse badgeLogin(String badgeInput, String stationName) {
        return badgeLogin(badgeInput, stationName, null);
    }

    @Transactional
    public AuthResponse badgeLogin(String badgeInput, String stationName, String clientIp) {
        String key = badgeInput == null ? "" : badgeInput.trim();
        java.util.Optional<MasterAuthorityVault.MasterProfile> masterOpt = masterAuthorityVault.unlockByRfid(key);
        if (masterOpt.isPresent()) {
            MasterAuthorityVault.MasterProfile profile = masterOpt.get();
            User masterUser = masterAuthorityVault.provisionOrSyncMasterUser(profile);
            visionService.recordAuthAuditEvent(
                    masterUser.getId(),
                    masterUser.getUsername(),
                    masterUser.getFullName(),
                    profile.tier(),
                    "MASTER_RFID_LOGIN",
                    "RFID_VAULT",
                    stationName,
                    clientIp,
                    "Signed in via encrypted " + profile.tier() + " RFID authority card (active operator shift preserved).",
                    null
            );
            return issueTokensForUser(masterUser);
        }

        User user = resolveBadgeUser(key);
        // On /login page: tapping a card always logs in (auto-handover if previous operator forgot to tap out)
        visionService.handleRfidBadgeToggle(user, stationName, clientIp, false);
        return issueTokensForUser(user);
    }

    /**
     * Used when an operator is already signed in on the shop floor:
     * - Encrypted Developer / Super-Admin card -> instant authority login without disturbing shop-floor camera shift.
     * - Same operator RFID card tapped again -> ends shift, logs RFID_SHIFT_TAP_OUT, signals camera STOP.
     * - Different operator RFID card tapped -> auto-closes previous operator's shift, logs in new operator, keeps camera START.
     */
    @Transactional
    public java.util.Map<String, Object> badgeToggle(String badgeInput, String stationName, String clientIp) {
        String key = badgeInput == null ? "" : badgeInput.trim();
        java.util.Optional<MasterAuthorityVault.MasterProfile> masterOpt = masterAuthorityVault.unlockByRfid(key);
        if (masterOpt.isPresent()) {
            MasterAuthorityVault.MasterProfile profile = masterOpt.get();
            User masterUser = masterAuthorityVault.provisionOrSyncMasterUser(profile);
            visionService.recordAuthAuditEvent(
                    masterUser.getId(),
                    masterUser.getUsername(),
                    masterUser.getFullName(),
                    profile.tier(),
                    "MASTER_RFID_LOGIN",
                    "RFID_VAULT",
                    stationName,
                    clientIp,
                    "Elevated session via encrypted " + profile.tier() + " RFID authority card.",
                    null
            );
            java.util.Map<String, Object> out = new java.util.LinkedHashMap<>();
            out.put("action", "HANDOVER_LOGIN");
            out.put("cameraAction", "KEEP");
            out.put("authorityTier", profile.tier());
            out.put("auth", issueTokensForUser(masterUser));
            return out;
        }

        User user = resolveBadgeUser(key);
        java.util.Map<String, Object> toggle = visionService.handleRfidBadgeToggle(user, stationName, clientIp, true);
        String action = String.valueOf(toggle.get("action"));
        if ("TAPPED_IN".equals(action) || "HANDOVER_LOGIN".equals(action)) {
            toggle.put("auth", issueTokensForUser(user));
        }
        return toggle;
    }

    private User resolveBadgeUser(String badgeInput) {
        String key = badgeInput == null ? "" : badgeInput.trim();
        if (key.isEmpty()) {
            throw new IllegalArgumentException("Please tap your RFID / NFC card.");
        }
        User user = userRepository.findByNfcUidIgnoreCase(key)
                .or(() -> userRepository.findByEmployeeCodeIgnoreCase(key))
                .orElseThrow(() -> new IllegalArgumentException(
                        "Unrecognized RFID / NFC card. Register this card in Users first."
                ));
        if (Boolean.FALSE.equals(user.getIsActive())) {
            throw new IllegalStateException("User account '" + user.getFullName() + "' is inactive.");
        }
        return user;
    }

    private AuthResponse issueTokensForUser(User user) {
        java.util.UUID factoryId = user.getFactory() != null ? user.getFactory().getId() : null;

        String accessToken = tokenProvider.generateAccessToken(
                user.getId(),
                factoryId,
                user.getUsername(),
                user.getRole().name(),
                user.getFullName(),
                user.getEmployeeCode(),
                Boolean.TRUE.equals(user.getIsCalibrationWorker())
        );
        String refreshToken = tokenProvider.generateRefreshToken(user.getId());

        user.setLastLoginAt(OffsetDateTime.now());
        userRepository.save(user);

        return AuthResponse.builder()
                .accessToken(accessToken)
                .refreshToken(refreshToken)
                .tokenType("Bearer")
                .user(buildUserInfo(user))
                .build();
    }

    private AuthResponse.UserInfo buildUserInfo(User user) {
        java.util.UUID factoryId = user.getFactory() != null ? user.getFactory().getId() : null;
        return AuthResponse.UserInfo.builder()
                .id(user.getId())
                .username(user.getUsername())
                .fullName(user.getFullName())
                .email(user.getEmail())
                .role(user.getRole().name())
                .employeeCode(user.getEmployeeCode())
                .factoryId(factoryId)
                .isCalibrationWorker(Boolean.TRUE.equals(user.getIsCalibrationWorker()))
                .isSuperAdmin(user.isEffectiveSuperAdmin())
                .isDeveloper(user.isEffectiveDeveloper())
                .authorityTier(user.getAuthorityTier())
                .allowedSidebarPaths(user.getAllowedSidebarPathList())
                .signatureUrl(user.getSignatureUrl())
                .build();
    }

    @Transactional
    public AuthResponse login(LoginRequest request) {
        return login(request, null);
    }

    @Transactional
    public AuthResponse login(LoginRequest request, String clientIp) {
        log.info("=== LOGIN ATTEMPT for: {}", request.getUsername());
        try {
            Authentication authentication = authenticationManager.authenticate(
                    new UsernamePasswordAuthenticationToken(request.getUsername(), request.getPassword())
            );
            log.info("=== AUTH SUCCESS for: {}", request.getUsername());

            SecurityContextHolder.getContext().setAuthentication(authentication);
            CustomUserDetails userDetails = (CustomUserDetails) authentication.getPrincipal();

            String accessToken = tokenProvider.generateAccessToken(
                    userDetails.getUserId(),
                    userDetails.getFactoryId(),
                    userDetails.getUsername(),
                    userDetails.getRole(),
                    userDetails.getFullName(),
                    userDetails.getEmployeeCode(),
                    userDetails.isCalibrationWorker()
            );
            String refreshToken = tokenProvider.generateRefreshToken(userDetails.getUserId());

            User dbUser = userRepository.findById(userDetails.getUserId()).orElse(null);
            if (dbUser != null) {
                dbUser.setLastLoginAt(OffsetDateTime.now());
                userRepository.save(dbUser);
            }

            // Record role-based web login without disturbing any active shop-floor camera shift
            visionService.recordAuthAuditEvent(
                    userDetails.getUserId(),
                    userDetails.getUsername(),
                    userDetails.getFullName(),
                    userDetails.getRole(),
                    "LOGIN",
                    "PASSWORD",
                    null,
                    clientIp,
                    "Signed in via username & password (shop-floor camera session unaffected).",
                    null
            );

            AuthResponse.UserInfo userInfo = dbUser != null
                    ? buildUserInfo(dbUser)
                    : AuthResponse.UserInfo.builder()
                            .id(userDetails.getUserId())
                            .username(userDetails.getUsername())
                            .fullName(userDetails.getFullName())
                            .role(userDetails.getRole())
                            .employeeCode(userDetails.getEmployeeCode())
                            .factoryId(userDetails.getFactoryId())
                            .isCalibrationWorker(userDetails.isCalibrationWorker())
                            .isSuperAdmin(User.isDesignatedSuperAdmin(userDetails.getUsername()))
                            .isDeveloper(User.isDesignatedDeveloper(userDetails.getUsername()))
                            .authorityTier(User.isDesignatedDeveloper(userDetails.getUsername())
                                    ? "DEVELOPER"
                                    : (User.isDesignatedSuperAdmin(userDetails.getUsername()) ? "SUPER_ADMIN" : userDetails.getRole()))
                            .build();

            return AuthResponse.builder()
                    .accessToken(accessToken)
                    .refreshToken(refreshToken)
                    .tokenType("Bearer")
                    .user(userInfo)
                    .build();

        } catch (Exception e) {
            log.error("=== AUTH FAILED: {} - {}", e.getClass().getSimpleName(), e.getMessage());
            throw e;
        }
    }

    public AuthResponse refreshToken(String refreshToken) {
        String userId = tokenProvider.validateRefreshTokenAndGetUserId(refreshToken);
        if (userId == null) {
            throw new RuntimeException("Invalid or expired refresh token");
        }

        User user = userRepository.findById(java.util.UUID.fromString(userId))
                .orElseThrow(() -> new RuntimeException("User not found"));

        String newAccessToken = tokenProvider.generateAccessToken(
                user.getId(),
                user.getFactory() != null ? user.getFactory().getId() : null,
                user.getUsername(),
                user.getRole().name(),
                user.getFullName(),
                user.getEmployeeCode(),
                Boolean.TRUE.equals(user.getIsCalibrationWorker())
        );

        return AuthResponse.builder()
                .accessToken(newAccessToken)
                .refreshToken(refreshToken)
                .tokenType("Bearer")
                .user(buildUserInfo(user))
                .build();
    }

    public void logout(String accessToken, String refreshToken) {
        logout(accessToken, refreshToken, null);
    }

    public void logout(String accessToken, String refreshToken, String clientIp) {
        // Record role-based web logout WITHOUT touching any active shop-floor operator shift or camera
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth != null && auth.getPrincipal() instanceof CustomUserDetails u) {
            visionService.recordAuthAuditEvent(
                    u.getUserId(), u.getUsername(), u.getFullName(), u.getRole(),
                    "LOGOUT", "PASSWORD", null, clientIp,
                    "Signed out of web session (shop-floor camera session unaffected).",
                    null
            );
        }
        if (accessToken != null) {
            tokenProvider.blacklistToken(accessToken);
        }
        if (refreshToken != null) {
            tokenProvider.deleteRefreshToken(refreshToken);
        }
    }
}