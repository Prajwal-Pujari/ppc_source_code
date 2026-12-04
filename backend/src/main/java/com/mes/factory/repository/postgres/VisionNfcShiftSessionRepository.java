package com.mes.factory.repository.postgres;

import com.mes.factory.entity.postgres.VisionNfcShiftSession;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public interface VisionNfcShiftSessionRepository extends JpaRepository<VisionNfcShiftSession, UUID> {

    Optional<VisionNfcShiftSession> findFirstByStationNameAndIsActiveTrueOrderByTappedInAtDesc(String stationName);

    List<VisionNfcShiftSession> findByStationNameAndIsActiveTrue(String stationName);

    List<VisionNfcShiftSession> findTop100ByOrderByTappedInAtDesc();
}
