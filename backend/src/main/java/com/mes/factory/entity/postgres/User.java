package com.mes.factory.entity.postgres;

import com.fasterxml.jackson.annotation.JsonIgnore;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.ManyToOne;
import jakarta.persistence.Table;
import jakarta.persistence.Transient;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;
import org.hibernate.annotations.UuidGenerator;

import java.time.OffsetDateTime;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

@Entity
@Table(name = "users")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class User {

    public static final Set<String> DEVELOPER_USERNAMES = Set.of("prajwal");
    public static final Set<String> SUPER_ADMIN_USERNAMES = Set.of("prajwal", "harish_natu");
    public static final String VISION_STUDIO_PATH = "/pqc/vision-studio";

    public static boolean isDesignatedDeveloper(String username) {
        return username != null && DEVELOPER_USERNAMES.contains(username.trim().toLowerCase(Locale.ROOT));
    }

    public static boolean isDesignatedSuperAdmin(String username) {
        return username != null && SUPER_ADMIN_USERNAMES.contains(username.trim().toLowerCase(Locale.ROOT));
    }

    @Id
    @GeneratedValue(strategy = GenerationType.AUTO)
    @UuidGenerator
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "factory_id")
    @JsonIgnoreProperties({"hibernateLazyInitializer", "handler"})
    private Factory factory;

    @Column(unique = true, nullable = false, length = 100)
    private String username;

    @Column(name = "password_hash", nullable = false)
    @JsonIgnore
    private String passwordHash;

    @Column(name = "full_name", nullable = false)
    private String fullName;

    @Column(name = "employee_code", length = 50)
    private String employeeCode;

    @Column(name = "nfc_uid", unique = true, length = 100)
    private String nfcUid;

    @Column(name = "authority_pin", length = 120)
    @JsonIgnore
    private String authorityPin;

    @Column(length = 255)
    private String email;

    @Column(length = 20)
    private String phone;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 50)
    private UserRole role;

    @Column(length = 100)
    private String department;

    @Column(name = "signature_url", columnDefinition = "TEXT")
    private String signatureUrl;

    @Column(name = "is_active")
    @Builder.Default
    private Boolean isActive = true;

    @Column(name = "can_manage_users")
    @Builder.Default
    private Boolean canManageUsers = false;

    @Column(name = "is_calibration_worker")
    @Builder.Default
    private Boolean isCalibrationWorker = false;

    @Column(name = "is_super_admin")
    @Builder.Default
    private Boolean isSuperAdmin = false;

    @Column(name = "is_developer")
    @Builder.Default
    private Boolean isDeveloper = false;

    @Column(name = "allowed_sidebar_paths", columnDefinition = "TEXT")
    private String allowedSidebarPaths;

    @Transient
    public boolean isEffectiveDeveloper() {
        return Boolean.TRUE.equals(this.isDeveloper) || isDesignatedDeveloper(this.username);
    }

    @Transient
    public boolean isEffectiveSuperAdmin() {
        return isEffectiveDeveloper() || Boolean.TRUE.equals(this.isSuperAdmin) || isDesignatedSuperAdmin(this.username);
    }

    @Transient
    public String getAuthorityTier() {
        if (isEffectiveDeveloper()) return "DEVELOPER";
        if (isEffectiveSuperAdmin()) return "SUPER_ADMIN";
        return this.role != null ? this.role.name() : "VIEWER";
    }

    @Transient
    public List<String> getAllowedSidebarPathList() {
        if (this.allowedSidebarPaths == null) {
            return null;
        }
        String trimmed = this.allowedSidebarPaths.trim();
        if (trimmed.isEmpty()) {
            return List.of();
        }
        return Arrays.stream(trimmed.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .distinct()
                .collect(Collectors.toList());
    }

    @Column(name = "last_login_at")
    private OffsetDateTime lastLoginAt;

    @CreationTimestamp
    @Column(name = "created_at")
    private OffsetDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private OffsetDateTime updatedAt;
}
