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
import org.hibernate.annotations.UpdateTimestamp;
import org.hibernate.annotations.UuidGenerator;

import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "vision_nc_escalations")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class VisionNcEscalation {

    @Id
    @GeneratedValue(strategy = GenerationType.AUTO)
    @UuidGenerator
    private UUID id;

    @Column(name = "nc_code", nullable = false, unique = true, length = 100)
    private String ncCode;

    @Column(name = "inspection_result_id")
    private UUID inspectionResultId;

    @Column(name = "part_id", nullable = false)
    private String partId;

    @Column(name = "data_matrix", nullable = false)
    private String dataMatrix;

    @Column(name = "missing_operation_id", length = 100)
    private String missingOperationId;

    @Column(name = "missing_operation_name", nullable = false)
    private String missingOperationName;

    @Column(name = "balloon", length = 100)
    private String balloon;

    @Column(name = "defect_type")
    private String defectType;

    @Column(name = "ai_class", length = 100)
    private String aiClass;

    @Column(name = "ai_confidence")
    private Double aiConfidence;

    @Column(name = "defect_image_base64", columnDefinition = "TEXT")
    private String defectImageBase64;

    @Column(name = "operator_id")
    private UUID operatorId;

    @Column(name = "operator_name")
    private String operatorName;

    @Column(name = "operator_nfc_uid", length = 100)
    private String operatorNfcUid;

    @Column(name = "shift_name", length = 100)
    private String shiftName;

    @Column(name = "station_name", length = 100)
    private String stationName;

    @Column(name = "status", nullable = false, length = 50)
    @Builder.Default
    private String status = "LOCKED"; // LOCKED or CLEARED

    @CreationTimestamp
    @Column(name = "escalated_at", nullable = false, updatable = false)
    private OffsetDateTime escalatedAt;

    @Column(name = "cleared_by_user_id")
    private UUID clearedByUserId;

    @Column(name = "cleared_by_name")
    private String clearedByName;

    @Column(name = "cleared_by_role", length = 50)
    private String clearedByRole;

    @Column(name = "cleared_by_nfc_uid", length = 100)
    private String clearedByNfcUid;

    @Column(name = "disposition", length = 100)
    private String disposition;

    @Column(name = "clearance_remarks", columnDefinition = "TEXT")
    private String clearanceRemarks;

    @Column(name = "cleared_at")
    private OffsetDateTime clearedAt;

    @Column(name = "repeat_scan_count", nullable = false)
    @Builder.Default
    private Integer repeatScanCount = 0;

    @Column(name = "last_repeat_scan_at")
    private OffsetDateTime lastRepeatScanAt;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private OffsetDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private OffsetDateTime updatedAt;
}
