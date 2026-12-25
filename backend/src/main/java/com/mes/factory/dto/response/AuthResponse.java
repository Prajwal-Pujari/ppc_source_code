package com.mes.factory.dto.response;

import com.fasterxml.jackson.annotation.JsonProperty;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;
import java.util.UUID;

@Data
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class AuthResponse {

    private String accessToken;
    private String refreshToken;
    private String tokenType;
    private UserInfo user;

    @Data
    @NoArgsConstructor
    @AllArgsConstructor
    @Builder
    public static class UserInfo {
        private UUID id;
        private String username;
        private String fullName;
        private String email;
        private String role;
        private String employeeCode;
        private UUID factoryId;
        private boolean isCalibrationWorker;
        @JsonProperty("isSuperAdmin")
        private boolean isSuperAdmin;
        @JsonProperty("isDeveloper")
        private boolean isDeveloper;
        private String authorityTier;
        private List<String> allowedSidebarPaths;
        private String signatureUrl;
    }
}
