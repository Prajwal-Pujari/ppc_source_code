package com.mes.factory.repository.postgres;

import com.mes.factory.entity.postgres.VisionDispatchScan;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.time.OffsetDateTime;
import java.util.List;
import java.util.UUID;

@Repository
public interface VisionDispatchScanRepository extends JpaRepository<VisionDispatchScan, UUID> {

    List<VisionDispatchScan> findTop30ByOrderByScannedAtDesc();

    List<VisionDispatchScan> findTop200ByOrderByScannedAtDesc();

    Page<VisionDispatchScan> findAllByOrderByScannedAtDesc(Pageable pageable);

    List<VisionDispatchScan> findByDataMatrixIgnoreCaseOrderByScannedAtDesc(String dataMatrix);

    List<VisionDispatchScan> findByScannedAtAfterOrderByScannedAtDesc(OffsetDateTime since);

    boolean existsByDataMatrixIgnoreCaseAndScannedAtAndVerdict(String dataMatrix, OffsetDateTime scannedAt, String verdict);
}
