-- V41: High-Scale PostgreSQL Indexes for 1,000,000+ Vision Inspections, 4M+ Checkpoints & Multi-Year Archives

-- 1. Critical FK index on checkpoints (eliminates 4M-row sequential scans on checkpoint loads & cascade prunes)
CREATE INDEX IF NOT EXISTS idx_vision_checkpoints_result_id
    ON vision_inspection_checkpoints (result_id);

-- 2. Inspection results time-ordered, case-insensitive serial, KPI & cold-archive cutoff indexes
CREATE INDEX IF NOT EXISTS idx_vision_results_created_at_desc
    ON vision_inspection_results (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_vision_results_inspected_at
    ON vision_inspection_results (inspected_at);

CREATE INDEX IF NOT EXISTS idx_vision_results_lower_dm
    ON vision_inspection_results (LOWER(data_matrix));

CREATE INDEX IF NOT EXISTS idx_vision_results_lower_overall
    ON vision_inspection_results (LOWER(overall_result));

CREATE INDEX IF NOT EXISTS idx_vision_results_repeat_created
    ON vision_inspection_results (created_at DESC)
    WHERE is_repeat_nc = TRUE;

-- 3. NC Escalations composite indexes (sub-ms 3s IoT alarm polling, lock checks & cold-archive FK detach)
CREATE INDEX IF NOT EXISTS idx_vision_nc_status_escalated_desc
    ON vision_nc_escalations (status, escalated_at DESC);

CREATE INDEX IF NOT EXISTS idx_vision_nc_station_status_escalated_desc
    ON vision_nc_escalations (station_name, status, escalated_at DESC);

CREATE INDEX IF NOT EXISTS idx_vision_nc_escalated_at_desc
    ON vision_nc_escalations (escalated_at DESC);

CREATE INDEX IF NOT EXISTS idx_vision_nc_lower_dm
    ON vision_nc_escalations (LOWER(data_matrix));

CREATE INDEX IF NOT EXISTS idx_vision_nc_result_id
    ON vision_nc_escalations (inspection_result_id)
    WHERE inspection_result_id IS NOT NULL;

-- 4. Shift sessions ordering index
CREATE INDEX IF NOT EXISTS idx_vision_nfc_sessions_tapped_desc
    ON vision_nfc_shift_sessions (tapped_in_at DESC);
