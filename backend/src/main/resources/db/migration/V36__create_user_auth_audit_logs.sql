-- V36: Role-Based Login / Logout & Station Lifecycle Audit Log

CREATE TABLE IF NOT EXISTS user_auth_audit_logs (
    id UUID PRIMARY KEY,
    user_id UUID,
    username VARCHAR(100),
    full_name VARCHAR(200),
    role VARCHAR(50),
    event_type VARCHAR(50) NOT NULL,
    auth_method VARCHAR(40) NOT NULL,
    station_name VARCHAR(60),
    client_ip VARCHAR(80),
    details TEXT,
    session_duration_mins BIGINT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_auth_audit_created_at ON user_auth_audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_auth_audit_role ON user_auth_audit_logs (role);
CREATE INDEX IF NOT EXISTS idx_user_auth_audit_user_id ON user_auth_audit_logs (user_id);
