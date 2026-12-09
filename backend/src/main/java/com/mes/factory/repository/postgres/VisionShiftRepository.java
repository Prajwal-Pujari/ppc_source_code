package com.mes.factory.repository.postgres;

import com.mes.factory.entity.postgres.VisionShift;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface VisionShiftRepository extends JpaRepository<VisionShift, Long> {
    List<VisionShift> findByIsActiveTrueOrderByStartTimeAsc();
    List<VisionShift> findAllByOrderByStartTimeAsc();
}
