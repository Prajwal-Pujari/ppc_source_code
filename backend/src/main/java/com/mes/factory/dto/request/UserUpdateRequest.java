package com.mes.factory.dto.request;

import com.mes.factory.entity.postgres.UserRole;
import lombok.Data;

import java.util.List;

@Data
public class UserUpdateRequest {

    private String fullName;
    private String email;
    private String phone;
    private String department;
    private String employeeCode;
    private UserRole role;
    private Boolean isActive;
    private Boolean canManageUsers;
    private Boolean isCalibrationWorker;

    /**
     * When useDefaultSidebar is true, allowedSidebarPaths is cleared (NULL -> role defaults).
     * Otherwise allowedSidebarPaths stores the employee's exact permitted sidebar routes.
     */
    private Boolean useDefaultSidebar;
    private List<String> allowedSidebarPaths;
}
