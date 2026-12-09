package com.mes.factory.service;

import com.mes.factory.dto.request.LoginRequest;
import com.mes.factory.dto.response.AuthResponse;
import com.mes.factory.entity.postgres.User;
import com.mes.factory.repository.postgres.UserRepository;
import com.mes.factory.security.CustomUserDetails;
import com.mes.factory.security.JwtTokenProvider;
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

    public AuthService(AuthenticationManager authenticationManager,
                       JwtTokenProvider tokenProvider,
                       UserRepository userRepository,
                       VisionService visionService) {
        this.authenticationManager = authenticationManager;
        this.tokenProvider = tokenProvider;
        this.userRepository = userRepository;
        this.visionService = visionService;
    }

    @Transactional
    public AuthResponse badgeLogin(String badgeInput, String stationName) {
        String key = badgeInput == null ? "" : badgeInput.trim();
        if (key.isEmpty()) {
            throw new IllegalArgumentException("Please tap your RFID / NFC card.");
        }
        User user = userRepository.findByNfcUidIgnoreCase(key)
                .or(() -> userRepository.findByEmployeeCodeIgnoreCase(key))
                .orElseThrow(() -> new IllegalArgumentException(
                        "Unrecognized RFID / NFC card '" + key + "'. Register this card in Users first."
                ));
        if (Boolean.FALSE.equals(user.getIsActive())) {
            throw new IllegalStateException("User account '" + user.getFullName() + "' is inactive.");
        }

        // Start their shift session with ±30-minute early/overtime shift grace
        visionService.startFreshShiftSession(user, stationName);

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
                .user(AuthResponse.UserInfo.builder()
                        .id(user.getId())
                        .username(user.getUsername())
                        .fullName(user.getFullName())
                        .role(user.getRole().name())
                        .employeeCode(user.getEmployeeCode())
                        .factoryId(factoryId)
                        .isCalibrationWorker(Boolean.TRUE.equals(user.getIsCalibrationWorker()))
                        .signatureUrl(user.getSignatureUrl())
                        .build())
                .build();
    }

    @Transactional
    public AuthResponse login(LoginRequest request) {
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

            return AuthResponse.builder()
                    .accessToken(accessToken)
                    .refreshToken(refreshToken)
                    .tokenType("Bearer")
                    .user(AuthResponse.UserInfo.builder()
                            .id(userDetails.getUserId())
                            .username(userDetails.getUsername())
                            .fullName(userDetails.getFullName())
                            .role(userDetails.getRole())
                            .employeeCode(userDetails.getEmployeeCode())
                            .factoryId(userDetails.getFactoryId())
                            .isCalibrationWorker(userDetails.isCalibrationWorker())
                            .signatureUrl(dbUser != null ? dbUser.getSignatureUrl() : null)
                            .build())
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
                .user(AuthResponse.UserInfo.builder()
                        .id(user.getId())
                        .username(user.getUsername())
                        .fullName(user.getFullName())
                        .role(user.getRole().name())
                        .employeeCode(user.getEmployeeCode())
                        .factoryId(user.getFactory() != null ? user.getFactory().getId() : null)
                        .isCalibrationWorker(Boolean.TRUE.equals(user.getIsCalibrationWorker()))
                        .signatureUrl(user.getSignatureUrl())
                        .build())
                .build();
    }

    public void logout(String accessToken, String refreshToken) {
        if (accessToken != null) {
            tokenProvider.blacklistToken(accessToken);
        }
        if (refreshToken != null) {
            tokenProvider.deleteRefreshToken(refreshToken);
        }
    }
}