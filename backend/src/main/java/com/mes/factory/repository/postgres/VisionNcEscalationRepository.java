package com.mes.factory.repository.postgres;

import com.mes.factory.entity.postgres.VisionNcEscalation;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface VisionNcEscalationRepository extends JpaRepository<VisionNcEscalation, UUID> {

    Page<VisionNcEscalation> findAllByOrderByEscalatedAtDesc(Pageable pageable);

    List<VisionNcEscalation> findTop300ByOrderByEscalatedAtDesc();

    Optional<VisionNcEscalation> findFirstByStatusOrderByEscalatedAtDesc(String status);

    Optional<VisionNcEscalation> findFirstByStationNameAndStatusOrderByEscalatedAtDesc(String stationName, String status);

    List<VisionNcEscalation> findByDataMatrixIgnoreCaseOrderByEscalatedAtDesc(String dataMatrix);

    boolean existsByNcCode(String ncCode);

    long countByStatus(String status);

    long countByRepeatScanCountGreaterThan(int count);

    @Modifying
    @Query("UPDATE VisionNcEscalation e SET e.inspectionResultId = NULL WHERE e.inspectionResultId IN :resultIds")
    int clearInspectionResultIds(@Param("resultIds") Collection<UUID> resultIds);

    @Query(
            value = "SELECT * FROM vision_nc_escalations e " +
                    "WHERE (:status = '' OR UPPER(e.status) = :status) " +
                    "AND (:repeatOnly = FALSE OR COALESCE(e.repeat_scan_count, 0) > 0) " +
                    "AND (:pattern = '' " +
                    "  OR LOWER(COALESCE(e.nc_code, '')) LIKE :pattern " +
                    "  OR LOWER(COALESCE(e.data_matrix, '')) LIKE :pattern " +
                    "  OR LOWER(COALESCE(e.missing_operation_name, '')) LIKE :pattern " +
                    "  OR LOWER(COALESCE(e.operator_name, '')) LIKE :pattern) " +
                    "ORDER BY e.escalated_at DESC LIMIT 300",
            nativeQuery = true
    )
    List<VisionNcEscalation> searchTop300(
            @Param("status") String status,
            @Param("repeatOnly") boolean repeatOnly,
            @Param("pattern") String pattern
    );
}
