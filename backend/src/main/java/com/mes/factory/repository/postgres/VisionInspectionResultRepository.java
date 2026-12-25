package com.mes.factory.repository.postgres;

import com.mes.factory.entity.postgres.VisionInspectionResult;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface VisionInspectionResultRepository extends JpaRepository<VisionInspectionResult, UUID> {

    Page<VisionInspectionResult> findAllByOrderByCreatedAtDesc(Pageable pageable);

    List<VisionInspectionResult> findTop250ByOrderByCreatedAtDesc();

    List<VisionInspectionResult> findTop250ByIsRepeatNcTrueOrderByCreatedAtDesc();

    List<VisionInspectionResult> findByDataMatrixIgnoreCaseOrderByCreatedAtDesc(String dataMatrix);

    Optional<VisionInspectionResult> findFirstByDataMatrixIgnoreCaseAndInspectedAtAndScanAttemptAndPartId(
            String dataMatrix,
            OffsetDateTime inspectedAt,
            Integer scanAttempt,
            String partId
    );

    long countByDataMatrixIgnoreCase(String dataMatrix);

    long countByOverallResultIgnoreCase(String overallResult);

    long countByIsRepeatNcTrue();

    @Query("SELECT r FROM VisionInspectionResult r WHERE COALESCE(r.inspectedAt, r.createdAt) < :cutoff ORDER BY r.createdAt ASC")
    Page<VisionInspectionResult> findOlderThanCutoff(@Param("cutoff") OffsetDateTime cutoff, Pageable pageable);

    @Query("SELECT COUNT(r) FROM VisionInspectionResult r WHERE COALESCE(r.inspectedAt, r.createdAt) < :cutoff")
    long countOlderThanCutoff(@Param("cutoff") OffsetDateTime cutoff);

    @Modifying
    @Query("DELETE FROM VisionInspectionResult r WHERE r.id IN :ids")
    int deleteByIdIn(@Param("ids") Collection<UUID> ids);

    @Query(
            value = "SELECT * FROM vision_inspection_results r " +
                    "WHERE (:repeatOnly = FALSE OR r.is_repeat_nc = TRUE) " +
                    "AND (:pattern = '' " +
                    "  OR LOWER(COALESCE(r.data_matrix, '')) LIKE :pattern " +
                    "  OR LOWER(COALESCE(r.part_id, '')) LIKE :pattern " +
                    "  OR LOWER(COALESCE(r.operator_name, '')) LIKE :pattern " +
                    "  OR LOWER(COALESCE(r.prior_nc_code, '')) LIKE :pattern) " +
                    "ORDER BY r.created_at DESC LIMIT 250",
            nativeQuery = true
    )
    List<VisionInspectionResult> searchTop250(@Param("repeatOnly") boolean repeatOnly, @Param("pattern") String pattern);
}
