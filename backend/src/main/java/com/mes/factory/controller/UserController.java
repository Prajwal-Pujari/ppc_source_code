package com.mes.factory.controller;

import com.mes.factory.dto.request.UserCreateRequest;
import com.mes.factory.dto.request.UserUpdateRequest;
import com.mes.factory.dto.response.ApiResponse;
import com.mes.factory.dto.response.AuthResponse;
import com.mes.factory.entity.postgres.User;
import com.mes.factory.entity.postgres.UserRole;
import com.mes.factory.repository.postgres.UserRepository;
import com.mes.factory.security.CustomUserDetails;
import com.mes.factory.service.UserService;
import jakarta.validation.Valid;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/v1/users")
public class UserController {

    private final UserRepository userRepository;
    private final UserService userService;

    public UserController(UserRepository userRepository, UserService userService) {
        this.userRepository = userRepository;
        this.userService = userService;
    }

    @GetMapping("/me")
    public ResponseEntity<ApiResponse<AuthResponse.UserInfo>> getMe(
            @AuthenticationPrincipal CustomUserDetails user) {
        return ResponseEntity.ok(ApiResponse.success(userService.getCurrentUserInfo(user)));
    }

    @GetMapping
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<List<User>>> getUsers(
            @AuthenticationPrincipal CustomUserDetails user) {
        List<User> users = userRepository.findByFactoryIdAndIsActiveTrue(user.getFactoryId());
        return ResponseEntity.ok(ApiResponse.success(users));
    }

    @GetMapping("/workers")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<List<User>>> getWorkers(
            @AuthenticationPrincipal CustomUserDetails user) {
        List<User> workers = userRepository.findByFactoryIdAndRoleAndIsActiveTrue(
                user.getFactoryId(), UserRole.WORKER);
        return ResponseEntity.ok(ApiResponse.success(workers));
    }

    @PostMapping
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<User>> createUser(
            @Valid @RequestBody UserCreateRequest request,
            @AuthenticationPrincipal CustomUserDetails user) {
        return ResponseEntity.ok(ApiResponse.success(userService.createUser(request, user)));
    }

    @PutMapping("/{id}")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<User>> updateUser(
            @PathVariable UUID id,
            @RequestBody UserUpdateRequest request,
            @AuthenticationPrincipal CustomUserDetails user) {
        return ResponseEntity.ok(ApiResponse.success(userService.updateUser(id, request, user)));
    }

    @PatchMapping("/{id}/sidebar-access")
    @PreAuthorize("hasRole('ADMIN')")
    @SuppressWarnings("unchecked")
    public ResponseEntity<ApiResponse<User>> updateSidebarAccess(
            @PathVariable UUID id,
            @RequestBody Map<String, Object> body,
            @AuthenticationPrincipal CustomUserDetails user) {
        boolean useDefault = Boolean.TRUE.equals(body.get("useDefaultSidebar"));
        List<String> paths = body.get("allowedSidebarPaths") instanceof List
                ? ((List<?>) body.get("allowedSidebarPaths")).stream().map(String::valueOf).toList()
                : List.of();
        return ResponseEntity.ok(ApiResponse.success(userService.updateSidebarAccess(id, paths, useDefault, user)));
    }

    @PatchMapping("/{id}/permissions")
    @PreAuthorize("hasRole('ADMIN')")
    public ResponseEntity<ApiResponse<User>> togglePermissions(
            @PathVariable UUID id,
            @RequestParam boolean canManage,
            @AuthenticationPrincipal CustomUserDetails user) {
        return ResponseEntity.ok(ApiResponse.success(userService.toggleUserPermission(id, canManage, user)));
    }

    @PatchMapping("/{id}/calibration-worker")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<User>> toggleCalibrationWorker(
            @PathVariable UUID id,
            @RequestParam boolean isCalibration,
            @AuthenticationPrincipal CustomUserDetails user) {
        return ResponseEntity.ok(ApiResponse.success(userService.toggleCalibrationWorker(id, isCalibration, user)));
    }

    @PatchMapping("/{id}/signature")
    @PreAuthorize("hasAnyRole('ADMIN','SUPERVISOR')")
    public ResponseEntity<ApiResponse<User>> updateSignature(
            @PathVariable UUID id,
            @RequestBody Map<String, String> body,
            @AuthenticationPrincipal CustomUserDetails user) {
        return ResponseEntity.ok(ApiResponse.success(userService.updateSignature(id, body.get("signatureUrl"), user)));
    }
}
