package com.mes.factory.repository.postgres;

import com.mes.factory.entity.postgres.VisionNcEscalation;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface VisionNcEscalationRepository extends JpaRepository<VisionNcEscalation, UUID> {

    List<VisionNcEscalation> findAllByOrderByEscalatedAtDesc();

    Optional<VisionNcEscalation> findFirstByStatusOrderByEscalatedAtDesc(String status);

    Optional<VisionNcEscalation> findFirstByStationNameAndStatusOrderByEscalatedAtDesc(String stationName, String status);

    List<VisionNcEscalation> findByStatusOrderByEscalatedAtDesc(String status);

    List<VisionNcEscalation> findByDataMatrixIgnoreCaseOrderByEscalatedAtDesc(String dataMatrix);

    long countByStatus(String status);

    long countByRepeatScanCountGreaterThan(int count);
}
