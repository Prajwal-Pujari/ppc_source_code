-- V39: Add Wi-Fi UDP audio streaming port (12345) & live volume control (0..100%) for ESP32 GPIO25 DAC speaker
ALTER TABLE vision_iot_settings
    ADD COLUMN IF NOT EXISTS udp_port INTEGER NOT NULL DEFAULT 12345,
    ADD COLUMN IF NOT EXISTS volume_percent INTEGER NOT NULL DEFAULT 80;

UPDATE vision_iot_settings
SET voice_message_template = 'Attention! Line stop. {defect}'
WHERE voice_message_template = 'Alert! {defect}';
