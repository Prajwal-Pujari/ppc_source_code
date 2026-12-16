package com.mes.factory.repository.postgres;

import com.mes.factory.entity.postgres.VisionSystemSetup;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

@Repository
public interface VisionSystemSetupRepository extends JpaRepository<VisionSystemSetup, Short> {
}
