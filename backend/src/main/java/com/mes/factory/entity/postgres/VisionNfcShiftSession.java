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
@Table(name = "vision_nfc_shift_sessions")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class VisionNfcShiftSession {

    @Id
    @GeneratedValue(strategy = GenerationType.AUTO)
    @UuidGenerator
    private UUID id;

    @Column(name = "user_id")
    private UUID userId;

    @Column(name = "operator_name", nullable = false)
    private String operatorName;

    @Column(name = "employee_code", length = 50)
    private String employeeCode;

    @Column(name = "role", nullable = false, length = 50)
    private String role;

    @Column(name = "nfc_uid", nullable = false, length = 100)
    private String nfcUid;

    @Column(name = "shift_name", nullable = false, length = 100)
    private String shiftName;

    @Column(name = "station_name", nullable = false, length = 100)
    @Builder.Default
    private String stationName = "STATION-1";

    @CreationTimestamp
    @Column(name = "tapped_in_at", nullable = false, updatable = false)
    private OffsetDateTime tappedInAt;

    @Column(name = "tapped_out_at")
    private OffsetDateTime tappedOutAt;

    @Column(name = "is_active", nullable = false)
    @Builder.Default
    private Boolean isActive = true;
}
