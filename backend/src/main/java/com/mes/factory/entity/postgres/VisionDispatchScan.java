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
@Table(name = "vision_dispatch_scans")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class VisionDispatchScan {

    @Id
    @GeneratedValue(strategy = GenerationType.AUTO)
    @UuidGenerator
    private UUID id;

    @Column(name = "data_matrix", nullable = false)
    private String dataMatrix;

    /**
     * APPROVED | REJECTED_NC_LOCKED | REJECTED_DISPOSITION | REWORK_PENDING_REINSPECTION | NOT_INSPECTED
     */
    @Column(name = "verdict", nullable = false, length = 50)
    private String verdict;

    @Column(name = "summary_message", columnDefinition = "TEXT")
    private String summaryMessage;

    @Column(name = "inspection_result_id")
    private UUID inspectionResultId;

    @Column(name = "nc_code", length = 100)
    private String ncCode;

    @Column(name = "nc_status", length = 50)
    private String ncStatus;

    @Column(name = "nc_disposition", length = 100)
    private String ncDisposition;

    @Column(name = "scanned_by_user_id")
    private UUID scannedByUserId;

    @Column(name = "scanned_by_name")
    private String scannedByName;

    @Column(name = "station_name", nullable = false, length = 100)
    @Builder.Default
    private String stationName = "DISPATCH-1";

    @CreationTimestamp
    @Column(name = "scanned_at", nullable = false, updatable = false)
    private OffsetDateTime scannedAt;
}
