package com.mes.factory.dto.request;

import com.mes.factory.entity.postgres.UserRole;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import lombok.Data;

import java.util.List;

@Data
public class UserCreateRequest {

    @NotBlank(message = "Full name is required")
    private String fullName;

    @NotBlank(message = "Username is required")
    @Size(min = 3, message = "Username must be at least 3 characters")
    private String username;

    @NotBlank(message = "Password is required")
    @Size(min = 6, message = "Password must be at least 6 characters")
    private String password;

    @NotNull(message = "Role is required")
    private UserRole role;

    private String email;
    private String phone;
    private String department;
    private String employeeCode;
    private String nfcUid;
    private String authorityPin;

    private boolean canManageUsers;
    private boolean isCalibrationWorker;

    /**
     * Optional custom sidebar paths. When null or useDefaultSidebar=true, role defaults apply.
     * Note: /pqc/vision-studio is strictly reserved for Super-Admins (prajwal & harish_natu).
     */
    private List<String> allowedSidebarPaths;
    private Boolean useDefaultSidebar;
}
