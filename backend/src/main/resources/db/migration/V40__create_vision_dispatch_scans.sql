-- V40: Pre-Dispatch 2D Data Matrix Verification Audit Log
CREATE TABLE IF NOT EXISTS vision_dispatch_scans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    data_matrix VARCHAR(255) NOT NULL,
    verdict VARCHAR(50) NOT NULL,
    summary_message TEXT,
    inspection_result_id UUID,
    nc_code VARCHAR(100),
    nc_status VARCHAR(50),
    nc_disposition VARCHAR(100),
    scanned_by_user_id UUID,
    scanned_by_name VARCHAR(255),
    station_name VARCHAR(100) NOT NULL DEFAULT 'DISPATCH-1',
    scanned_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vision_dispatch_scans_dm ON vision_dispatch_scans (LOWER(data_matrix));
CREATE INDEX IF NOT EXISTS idx_vision_dispatch_scans_scanned_at ON vision_dispatch_scans (scanned_at DESC);
