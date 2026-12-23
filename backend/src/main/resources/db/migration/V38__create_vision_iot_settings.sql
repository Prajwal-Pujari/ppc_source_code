-- V38: Persistent IoT Audio Announcer (ESP32) configuration for automated Vision NC alarms
CREATE TABLE IF NOT EXISTS vision_iot_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    device_ip VARCHAR(120) NOT NULL DEFAULT '192.168.1.100',
    sound_file VARCHAR(80) NOT NULL DEFAULT 'emergency.raw',
    alarm_mode VARCHAR(32) NOT NULL DEFAULT 'VOICE_WITH_FALLBACK',
    auto_trigger_on_nc BOOLEAN NOT NULL DEFAULT TRUE,
    repeat_interval_seconds INTEGER NOT NULL DEFAULT 10,
    voice_message_template VARCHAR(255) NOT NULL DEFAULT 'Alert! {defect}',
    chime_on_nc_clear BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO vision_iot_settings (
    enabled,
    device_ip,
    sound_file,
    alarm_mode,
    auto_trigger_on_nc,
    repeat_interval_seconds,
    voice_message_template,
    chime_on_nc_clear
)
SELECT FALSE, '192.168.1.100', 'emergency.raw', 'VOICE_WITH_FALLBACK', TRUE, 10, 'Alert! {defect}', TRUE
WHERE NOT EXISTS (SELECT 1 FROM vision_iot_settings);
