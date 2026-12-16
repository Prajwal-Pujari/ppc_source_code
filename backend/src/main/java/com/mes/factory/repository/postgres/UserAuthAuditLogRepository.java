package com.mes.factory.repository.postgres;

import com.mes.factory.entity.postgres.UserAuthAuditLog;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.UUID;

@Repository
public interface UserAuthAuditLogRepository extends JpaRepository<UserAuthAuditLog, UUID> {

    List<UserAuthAuditLog> findTop200ByOrderByCreatedAtDesc();
}
