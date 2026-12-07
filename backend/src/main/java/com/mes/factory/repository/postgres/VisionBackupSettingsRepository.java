package com.mes.factory.repository.postgres;

import com.mes.factory.entity.postgres.VisionBackupSettings;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface VisionBackupSettingsRepository extends JpaRepository<VisionBackupSettings, Long> {
    Optional<VisionBackupSettings> findFirstByOrderByIdAsc();
}
