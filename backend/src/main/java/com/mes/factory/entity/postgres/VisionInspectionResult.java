package com.mes.factory.entity.postgres;

import jakarta.persistence.CascadeType;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.OneToMany;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.BatchSize;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;
import org.hibernate.annotations.UuidGenerator;

import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@Entity
@Table(name = "vision_inspection_results")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class VisionInspectionResult {

    @Id
    @GeneratedValue(strategy = GenerationType.AUTO)
    @UuidGenerator
    private UUID id;

    @Column(name = "part_id", nullable = false)
    private String partId;

    @Column(name = "data_matrix")
    private String dataMatrix;

    @Column(name = "overall_result", nullable = false)
    private String overallResult; // PASS or FAIL

    @Column(name = "inspection_method")
    private String inspectionMethod;

    @Column(name = "inspected_at")
    private OffsetDateTime inspectedAt;

    @Column(name = "defects_found")
    @Builder.Default
    private Integer defectsFound = 0;

    @Column(name = "operator_id")
    private UUID operatorId;

    @Column(name = "operator_name")
    private String operatorName;

    @Column(name = "operator_nfc_uid", length = 100)
    private String operatorNfcUid;

    @Column(name = "shift_name", length = 100)
    private String shiftName;

    @Column(name = "camera_station", length = 100)
    private String cameraStation;

    @Column(name = "part_similarity")
    private Double partSimilarity;

    @Column(name = "scan_attempt", nullable = false)
    @Builder.Default
    private Integer scanAttempt = 1;

    @Column(name = "is_repeat_nc", nullable = false)
    @Builder.Default
    private Boolean isRepeatNc = false;

    @Column(name = "prior_nc_code", length = 100)
    private String priorNcCode;

    @Column(name = "snapshot_base64", columnDefinition = "TEXT")
    private String snapshotBase64;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    private OffsetDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private OffsetDateTime updatedAt;

    @OneToMany(mappedBy = "result", cascade = CascadeType.ALL, orphanRemoval = true, fetch = jakarta.persistence.FetchType.EAGER)
    @BatchSize(size = 100)
    @Builder.Default
    private List<VisionInspectionCheckpoint> checkpoints = new ArrayList<>();
}
