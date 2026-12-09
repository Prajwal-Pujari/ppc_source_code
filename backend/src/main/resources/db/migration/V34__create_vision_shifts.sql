-- V34: Configurable Factory Shifts for AQS-Vision System (Shift Auto-Detection & Production Filtering)
CREATE TABLE IF NOT EXISTS vision_shifts (
    id          BIGSERIAL PRIMARY KEY,
    shift_name  VARCHAR(120) NOT NULL,
    start_time  VARCHAR(8) NOT NULL,
    end_time    VARCHAR(8) NOT NULL,
    break_mins  INTEGER NOT NULL DEFAULT 0,
    is_active   BOOLEAN NOT NULL DEFAULT TRUE,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO vision_shifts (shift_name, start_time, end_time, break_mins, is_active)
SELECT 'Shift A', '06:00', '14:00', 30, TRUE
WHERE NOT EXISTS (SELECT 1 FROM vision_shifts);

INSERT INTO vision_shifts (shift_name, start_time, end_time, break_mins, is_active)
SELECT 'Shift B', '14:00', '22:00', 30, TRUE
WHERE NOT EXISTS (SELECT 1 FROM vision_shifts WHERE shift_name = 'Shift B');

INSERT INTO vision_shifts (shift_name, start_time, end_time, break_mins, is_active)
SELECT 'Shift C', '22:00', '06:00', 30, TRUE
WHERE NOT EXISTS (SELECT 1 FROM vision_shifts WHERE shift_name = 'Shift C');
