package com.mes.factory.entity.postgres;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UuidGenerator;

import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "user_auth_audit_logs")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class UserAuthAuditLog {

    @Id
    @GeneratedValue(strategy = GenerationType.AUTO)
    @UuidGenerator
    private UUID id;

    @Column(name = "user_id")
    private UUID userId;

    @Column(length = 100)
    private String username;

    @Column(name = "full_name", length = 200)
    private String fullName;

    @Column(length = 50)
    private String role;

    @Column(name = "event_type", nullable = false, length = 50)
    private String eventType;

    @Column(name = "auth_method", nullable = false, length = 40)
    private String authMethod;

    @Column(name = "station_name", length = 60)
    private String stationName;

    @Column(name = "client_ip", length = 80)
    private String clientIp;

    @Column(columnDefinition = "TEXT")
    private String details;

    @Column(name = "session_duration_mins")
    private Long sessionDurationMins;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false)
    private OffsetDateTime createdAt;
}
