package com.mes.factory.service;

import com.mes.factory.dto.request.UserCreateRequest;
import com.mes.factory.dto.request.UserUpdateRequest;
import com.mes.factory.dto.response.AuthResponse;
import com.mes.factory.entity.postgres.Factory;
import com.mes.factory.entity.postgres.User;
import com.mes.factory.entity.postgres.UserRole;
import com.mes.factory.exception.ResourceNotFoundException;
import com.mes.factory.repository.postgres.FactoryRepository;
import com.mes.factory.repository.postgres.UserRepository;
import com.mes.factory.security.CustomUserDetails;
import com.mes.factory.security.MasterAuthorityVault;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

@Service
public class UserService {

    private final UserRepository userRepository;
    private final FactoryRepository factoryRepository;
    private final PasswordEncoder passwordEncoder;
    private final MasterAuthorityVault masterAuthorityVault;

    public UserService(
            UserRepository userRepository,
            FactoryRepository factoryRepository,
            PasswordEncoder passwordEncoder,
            MasterAuthorityVault masterAuthorityVault
    ) {
        this.userRepository = userRepository;
        this.factoryRepository = factoryRepository;
        this.passwordEncoder = passwordEncoder;
        this.masterAuthorityVault = masterAuthorityVault;
    }

    private void assertCanManageUsers(CustomUserDetails currentUser) {
        if (!UserRole.ADMIN.name().equals(currentUser.getRole())) {
            User currentEntity = userRepository.findById(currentUser.getUserId())
                    .orElseThrow(() -> new ResourceNotFoundException("User not found"));
            if (!Boolean.TRUE.equals(currentEntity.getCanManageUsers())) {
                throw new SecurityException("You do not have permission to manage users");
            }
        }
    }

    private String sanitizeSidebarPaths(List<String> rawPaths, boolean targetIsSuperAdmin) {
        if (rawPaths == null) {
            return null;
        }
        return rawPaths.stream()
                .filter(p -> p != null && !p.isBlank())
                .map(String::trim)
                // Strictly lock /pqc/vision-studio to Super-Admins (prajwal & harish_natu) only!
                .filter(p -> targetIsSuperAdmin || !User.VISION_STUDIO_PATH.equalsIgnoreCase(p))
                .distinct()
                .collect(Collectors.joining(","));
    }

    private String trimOrNull(String value) {
        if (value == null) return null;
        String t = value.trim();
        return t.isEmpty() ? null : t;
    }

    @Transactional
    public User createUser(UserCreateRequest request, CustomUserDetails currentUser) {
        assertCanManageUsers(currentUser);

        String username = request.getUsername().trim();
        if (userRepository.existsByUsername(username)) {
            throw new IllegalArgumentException("Username already exists");
        }

        String email = trimOrNull(request.getEmail());
        if (email != null && !email.contains("@")) {
            throw new IllegalArgumentException("Please enter a valid email address");
        }

        String nfcUid = trimOrNull(request.getNfcUid());
        if (nfcUid != null && masterAuthorityVault.isReservedMasterCard(nfcUid)) {
            throw new IllegalArgumentException("This RFID / NFC card is reserved for AQS system authority.");
        }
        if (nfcUid != null && userRepository.findByNfcUidIgnoreCase(nfcUid).isPresent()) {
            throw new IllegalArgumentException("This RFID / NFC badge UID is already assigned to another user");
        }

        Factory factory = factoryRepository.findById(currentUser.getFactoryId())
                .orElseThrow(() -> new ResourceNotFoundException("Factory not found"));

        boolean isDeveloper = User.isDesignatedDeveloper(username);
        boolean isSuperAdmin = isDeveloper || User.isDesignatedSuperAdmin(username);
        UserRole assignedRole = isSuperAdmin ? UserRole.ADMIN : request.getRole();

        String sidebarCsv = null;
        if (!isSuperAdmin && Boolean.FALSE.equals(request.getUseDefaultSidebar()) && request.getAllowedSidebarPaths() != null) {
            sidebarCsv = sanitizeSidebarPaths(request.getAllowedSidebarPaths(), false);
        }

        String rawPin = trimOrNull(request.getAuthorityPin());
        String hashedPin = rawPin != null ? passwordEncoder.encode(rawPin) : null;

        User newUser = User.builder()
                .factory(factory)
                .fullName(request.getFullName().trim())
                .username(username)
                .passwordHash(passwordEncoder.encode(request.getPassword()))
                .email(email)
                .phone(trimOrNull(request.getPhone()))
                .department(trimOrNull(request.getDepartment()))
                .employeeCode(trimOrNull(request.getEmployeeCode()))
                .nfcUid(nfcUid)
                .authorityPin(hashedPin)
                .role(assignedRole)
                .canManageUsers(isSuperAdmin || (assignedRole == UserRole.SUPERVISOR && request.isCanManageUsers()))
                .isCalibrationWorker(request.isCalibrationWorker())
                .isSuperAdmin(isSuperAdmin)
                .isDeveloper(isDeveloper)
                .allowedSidebarPaths(sidebarCsv)
                .isActive(true)
                .build();

        return userRepository.save(newUser);
    }

    @Transactional
    public User updateUser(UUID userId, UserUpdateRequest request, CustomUserDetails currentUser) {
        assertCanManageUsers(currentUser);

        User target = userRepository.findByIdAndFactoryId(userId, currentUser.getFactoryId())
                .orElseThrow(() -> new ResourceNotFoundException("User not found"));

        boolean callerIsAdmin = UserRole.ADMIN.name().equals(currentUser.getRole());
        User callerEntity = userRepository.findById(currentUser.getUserId()).orElse(null);
        boolean callerIsDeveloper = callerEntity != null && callerEntity.isEffectiveDeveloper();
        boolean callerIsSuperAdmin = callerEntity != null && callerEntity.isEffectiveSuperAdmin();
        boolean targetIsDeveloper = target.isEffectiveDeveloper();
        boolean targetIsSuperAdmin = target.isEffectiveSuperAdmin();
        boolean editingSelf = target.getId().equals(currentUser.getUserId());

        // Strict Authority Hierarchy: DEVELOPER > SUPER_ADMIN > Customer ADMIN > SUPERVISOR
        if (targetIsDeveloper && !callerIsDeveloper) {
            throw new SecurityException("Developer accounts hold supreme authority and cannot be modified by non-Developer users.");
        }
        if (targetIsSuperAdmin && !targetIsDeveloper && !callerIsDeveloper && !(callerIsSuperAdmin && editingSelf)) {
            throw new SecurityException("Super-Admin accounts can only be modified by a Developer or the Super-Admin themselves.");
        }

        if (request.getFullName() != null && !request.getFullName().trim().isEmpty()) {
            target.setFullName(request.getFullName().trim());
        }
        if (request.getEmail() != null) {
            String email = trimOrNull(request.getEmail());
            if (email != null && !email.contains("@")) {
                throw new IllegalArgumentException("Please enter a valid email address");
            }
            target.setEmail(email);
        }
        if (request.getPhone() != null) {
            target.setPhone(trimOrNull(request.getPhone()));
        }
        if (request.getDepartment() != null) {
            target.setDepartment(trimOrNull(request.getDepartment()));
        }
        if (request.getEmployeeCode() != null) {
            target.setEmployeeCode(trimOrNull(request.getEmployeeCode()));
        }
        if (request.getRole() != null && callerIsAdmin) {
            if (targetIsDeveloper && request.getRole() != UserRole.ADMIN) {
                throw new IllegalArgumentException("Developer accounts must remain Administrator role");
            }
            if (targetIsSuperAdmin && request.getRole() != UserRole.ADMIN) {
                throw new IllegalArgumentException("Super-Admin accounts must remain Administrator role");
            }
            target.setRole(request.getRole());
        }
        if (request.getIsActive() != null && callerIsAdmin) {
            if (targetIsDeveloper && Boolean.FALSE.equals(request.getIsActive())) {
                throw new SecurityException("Developer accounts cannot be deactivated");
            }
            if (targetIsSuperAdmin && Boolean.FALSE.equals(request.getIsActive()) && !callerIsDeveloper) {
                throw new SecurityException("Only a Developer can deactivate a Super-Admin account");
            }
            target.setIsActive(request.getIsActive());
        }
        if (request.getCanManageUsers() != null && callerIsAdmin) {
            target.setCanManageUsers(targetIsSuperAdmin || request.getCanManageUsers());
        }
        if (request.getIsCalibrationWorker() != null) {
            target.setIsCalibrationWorker(request.getIsCalibrationWorker());
        }

        // Per-employee sidebar authority update (Developer & Super-Admin always keep unrestricted access)
        if (callerIsAdmin) {
            if (!targetIsSuperAdmin) {
                if (Boolean.TRUE.equals(request.getUseDefaultSidebar())) {
                    target.setAllowedSidebarPaths(null);
                } else if (request.getAllowedSidebarPaths() != null) {
                    target.setAllowedSidebarPaths(sanitizeSidebarPaths(request.getAllowedSidebarPaths(), false));
                }
            } else {
                if (targetIsDeveloper) target.setIsDeveloper(true);
                target.setIsSuperAdmin(true);
                target.setAllowedSidebarPaths(null);
            }
        }

        return userRepository.save(target);
    }

    @Transactional
    public User updateSidebarAccess(UUID userId, List<String> paths, boolean useDefaultSidebar, CustomUserDetails currentUser) {
        if (!UserRole.ADMIN.name().equals(currentUser.getRole())) {
            throw new SecurityException("Only Administrators can configure sidebar access");
        }
        User target = userRepository.findByIdAndFactoryId(userId, currentUser.getFactoryId())
                .orElseThrow(() -> new ResourceNotFoundException("User not found"));

        if (target.isEffectiveSuperAdmin()) {
            if (target.isEffectiveDeveloper()) target.setIsDeveloper(true);
            target.setIsSuperAdmin(true);
            target.setAllowedSidebarPaths(null);
            return userRepository.save(target);
        }

        if (useDefaultSidebar) {
            target.setAllowedSidebarPaths(null);
        } else {
            target.setAllowedSidebarPaths(sanitizeSidebarPaths(paths, false));
        }
        return userRepository.save(target);
    }

    public AuthResponse.UserInfo getCurrentUserInfo(CustomUserDetails currentUser) {
        User user = userRepository.findById(currentUser.getUserId())
                .orElseThrow(() -> new ResourceNotFoundException("User not found"));
        return AuthResponse.UserInfo.builder()
                .id(user.getId())
                .username(user.getUsername())
                .fullName(user.getFullName())
                .email(user.getEmail())
                .role(user.getRole().name())
                .employeeCode(user.getEmployeeCode())
                .factoryId(user.getFactory() != null ? user.getFactory().getId() : null)
                .isCalibrationWorker(Boolean.TRUE.equals(user.getIsCalibrationWorker()))
                .isSuperAdmin(user.isEffectiveSuperAdmin())
                .isDeveloper(user.isEffectiveDeveloper())
                .authorityTier(user.getAuthorityTier())
                .allowedSidebarPaths(user.getAllowedSidebarPathList())
                .signatureUrl(user.getSignatureUrl())
                .build();
    }

    @Transactional
    public User toggleUserPermission(UUID userId, boolean canManage, CustomUserDetails currentUser) {
        if (!UserRole.ADMIN.name().equals(currentUser.getRole())) {
            throw new SecurityException("Only Administrators can modify user permissions");
        }

        User user = userRepository.findByIdAndFactoryId(userId, currentUser.getFactoryId())
                .orElseThrow(() -> new ResourceNotFoundException("User not found"));

        if (user.getRole() != UserRole.SUPERVISOR) {
            throw new IllegalArgumentException("Can only set manage permissions for Supervisors");
        }

        user.setCanManageUsers(canManage);
        return userRepository.save(user);
    }

    @Transactional
    public User toggleCalibrationWorker(UUID userId, boolean isCalibration, CustomUserDetails currentUser) {
        assertCanManageUsers(currentUser);

        User user = userRepository.findByIdAndFactoryId(userId, currentUser.getFactoryId())
                .orElseThrow(() -> new ResourceNotFoundException("User not found"));

        user.setIsCalibrationWorker(isCalibration);
        return userRepository.save(user);
    }

    @Transactional
    public User updateSignature(UUID userId, String signatureUrl, CustomUserDetails currentUser) {
        User user = userRepository.findByIdAndFactoryId(userId, currentUser.getFactoryId())
                .orElseThrow(() -> new ResourceNotFoundException("User not found"));
        user.setSignatureUrl(signatureUrl);
        return userRepository.save(user);
    }
}
