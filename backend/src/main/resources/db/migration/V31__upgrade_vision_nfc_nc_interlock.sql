-- V31: Vision NFC Worker Shift Accountability, Hard NC Escalation Line-Stop Interlock & Repeat-Scan Audit

-- 1. Add NFC badge UID & higher-authority clearance PIN directly onto MES users
ALTER TABLE users ADD COLUMN IF NOT EXISTS nfc_uid VARCHAR(100);
ALTER TABLE users ADD COLUMN IF NOT EXISTS authority_pin VARCHAR(20);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_nfc_uid ON users(nfc_uid) WHERE nfc_uid IS NOT NULL;

-- 2. Enhance vision_inspection_results with shift, NFC operator, anti-spoof similarity & repeat-NC tracking
ALTER TABLE vision_inspection_results ADD COLUMN IF NOT EXISTS operator_id UUID;
ALTER TABLE vision_inspection_results ADD COLUMN IF NOT EXISTS operator_name VARCHAR(255);
ALTER TABLE vision_inspection_results ADD COLUMN IF NOT EXISTS operator_nfc_uid VARCHAR(100);
ALTER TABLE vision_inspection_results ADD COLUMN IF NOT EXISTS shift_name VARCHAR(100);
ALTER TABLE vision_inspection_results ADD COLUMN IF NOT EXISTS camera_station VARCHAR(100);
ALTER TABLE vision_inspection_results ADD COLUMN IF NOT EXISTS part_similarity DOUBLE PRECISION;
ALTER TABLE vision_inspection_results ADD COLUMN IF NOT EXISTS scan_attempt INTEGER NOT NULL DEFAULT 1;
ALTER TABLE vision_inspection_results ADD COLUMN IF NOT EXISTS is_repeat_nc BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE vision_inspection_results ADD COLUMN IF NOT EXISTS prior_nc_code VARCHAR(100);
ALTER TABLE vision_inspection_results ADD COLUMN IF NOT EXISTS snapshot_base64 TEXT;

CREATE INDEX IF NOT EXISTS idx_vision_results_data_matrix ON vision_inspection_results(data_matrix);
CREATE INDEX IF NOT EXISTS idx_vision_results_repeat_nc ON vision_inspection_results(is_repeat_nc);

-- 3. NFC Worker Shift Tap-In Sessions
CREATE TABLE IF NOT EXISTS vision_nfc_shift_sessions (
    id UUID PRIMARY KEY,
    user_id UUID,
    operator_name VARCHAR(255) NOT NULL,
    employee_code VARCHAR(50),
    role VARCHAR(50) NOT NULL,
    nfc_uid VARCHAR(100) NOT NULL,
    shift_name VARCHAR(100) NOT NULL,
    station_name VARCHAR(100) NOT NULL DEFAULT 'STATION-1',
    tapped_in_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    tapped_out_at TIMESTAMP WITH TIME ZONE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    CONSTRAINT fk_vision_nfc_session_user
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_vision_nfc_active ON vision_nfc_shift_sessions(station_name, is_active);

-- 4. Hard Line-Stop NC Escalations & Higher-Authority Clearance Audit
CREATE TABLE IF NOT EXISTS vision_nc_escalations (
    id UUID PRIMARY KEY,
    nc_code VARCHAR(100) NOT NULL UNIQUE,
    inspection_result_id UUID,
    part_id VARCHAR(255) NOT NULL,
    data_matrix VARCHAR(255) NOT NULL,
    missing_operation_id VARCHAR(100),
    missing_operation_name VARCHAR(255) NOT NULL,
    balloon VARCHAR(100),
    defect_type VARCHAR(255),
    ai_class VARCHAR(100),
    ai_confidence DOUBLE PRECISION,
    defect_image_base64 TEXT,
    operator_id UUID,
    operator_name VARCHAR(255),
    operator_nfc_uid VARCHAR(100),
    shift_name VARCHAR(100),
    station_name VARCHAR(100),
    status VARCHAR(50) NOT NULL DEFAULT 'LOCKED',
    escalated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    cleared_by_user_id UUID,
    cleared_by_name VARCHAR(255),
    cleared_by_role VARCHAR(50),
    cleared_by_nfc_uid VARCHAR(100),
    disposition VARCHAR(100),
    clearance_remarks TEXT,
    cleared_at TIMESTAMP WITH TIME ZONE,
    repeat_scan_count INTEGER NOT NULL DEFAULT 0,
    last_repeat_scan_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT fk_vision_nc_result
        FOREIGN KEY (inspection_result_id) REFERENCES vision_inspection_results(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_vision_nc_status ON vision_nc_escalations(status);
CREATE INDEX IF NOT EXISTS idx_vision_nc_data_matrix ON vision_nc_escalations(data_matrix);
