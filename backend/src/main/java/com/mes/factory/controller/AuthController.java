package com.mes.factory.controller;

import com.mes.factory.dto.request.LoginRequest;
import com.mes.factory.dto.request.RefreshTokenRequest;
import com.mes.factory.dto.response.ApiResponse;
import com.mes.factory.dto.response.AuthResponse;
import com.mes.factory.service.AuthService;
import com.mes.factory.service.VisionSetupService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import java.util.Map;

@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final AuthService authService;
    private final VisionSetupService visionSetupService;

    public AuthController(AuthService authService, VisionSetupService visionSetupService) {
        this.authService = authService;
        this.visionSetupService = visionSetupService;
    }

    @GetMapping("/setup/status")
    public ResponseEntity<ApiResponse<Map<String, Object>>> getSetupStatus() {
        return ResponseEntity.ok(ApiResponse.success(visionSetupService.getSetupStatus(), "Setup status loaded"));
    }

    @PostMapping("/setup/complete")
    public ResponseEntity<ApiResponse<Map<String, Object>>> completeSetup(@RequestBody Map<String, Object> payload) {
        try {
            Map<String, Object> result = visionSetupService.completeSetup(payload);
            return ResponseEntity.ok(ApiResponse.success(result, "Customer setup completed successfully"));
        } catch (IllegalStateException ex) {
            return ResponseEntity.status(HttpStatus.CONFLICT)
                    .body(ApiResponse.error(ex.getMessage(), "SETUP_LOCKED"));
        } catch (IllegalArgumentException ex) {
            return ResponseEntity.badRequest()
                    .body(ApiResponse.error(ex.getMessage(), "VALIDATION_ERROR"));
        }
    }

    @PostMapping("/login")
    public ResponseEntity<ApiResponse<AuthResponse>> login(@Valid @RequestBody LoginRequest request,
                                                           HttpServletRequest httpRequest) {
        AuthResponse response = authService.login(request, extractClientIp(httpRequest));
        return ResponseEntity.ok(ApiResponse.success(response, "Login successful"));
    }

    @PostMapping("/badge-login")
    public ResponseEntity<ApiResponse<AuthResponse>> badgeLogin(@RequestBody Map<String, String> body,
                                                                HttpServletRequest httpRequest) {
        String nfcUid = body != null ? body.get("nfcUid") : null;
        String stationName = body != null ? body.get("stationName") : "STATION-1";
        AuthResponse response = authService.badgeLogin(nfcUid, stationName, extractClientIp(httpRequest));
        return ResponseEntity.ok(ApiResponse.success(response, "RFID / NFC shift login successful"));
    }

    @PostMapping("/badge-toggle")
    public ResponseEntity<ApiResponse<Map<String, Object>>> badgeToggle(@RequestBody Map<String, String> body,
                                                                        HttpServletRequest httpRequest) {
        String nfcUid = body != null ? body.get("nfcUid") : null;
        String stationName = body != null ? body.get("stationName") : "STATION-1";
        Map<String, Object> result = authService.badgeToggle(nfcUid, stationName, extractClientIp(httpRequest));
        return ResponseEntity.ok(ApiResponse.success(result, "RFID badge processed"));
    }

    @PostMapping("/refresh")
    public ResponseEntity<ApiResponse<AuthResponse>> refresh(@Valid @RequestBody RefreshTokenRequest request) {
        AuthResponse response = authService.refreshToken(request.getRefreshToken());
        return ResponseEntity.ok(ApiResponse.success(response, "Token refreshed"));
    }

    @PostMapping("/logout")
    public ResponseEntity<ApiResponse<Void>> logout(HttpServletRequest request,
                                                      @RequestBody(required = false) RefreshTokenRequest body) {
        String bearerToken = request.getHeader("Authorization");
        String accessToken = null;
        if (bearerToken != null && bearerToken.startsWith("Bearer ")) {
            accessToken = bearerToken.substring(7);
        }
        String refreshToken = body != null ? body.getRefreshToken() : null;
        authService.logout(accessToken, refreshToken, extractClientIp(request));
        return ResponseEntity.ok(ApiResponse.success(null, "Logged out successfully"));
    }

    private String extractClientIp(HttpServletRequest request) {
        if (request == null) return null;
        String xff = request.getHeader("X-Forwarded-For");
        if (xff != null && !xff.isBlank()) {
            return xff.split(",")[0].trim();
        }
        return request.getRemoteAddr();
    }
}
