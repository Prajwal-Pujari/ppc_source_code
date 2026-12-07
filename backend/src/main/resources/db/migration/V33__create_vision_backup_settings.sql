-- V33: Persistent Backup Folder Location & File Structure Settings for AQS-Vision System
CREATE TABLE IF NOT EXISTS vision_backup_settings (
    id                  BIGSERIAL PRIMARY KEY,
    backup_dir          VARCHAR(500) NOT NULL DEFAULT '/var/backups/ppc-vision',
    folder_label        VARCHAR(120) NOT NULL DEFAULT 'aqs-vision',
    file_prefix         VARCHAR(120) NOT NULL DEFAULT 'vision_backup',
    include_csv         BOOLEAN NOT NULL DEFAULT TRUE,
    include_json_gz     BOOLEAN NOT NULL DEFAULT TRUE,
    auto_backup_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    retention_days      INTEGER NOT NULL DEFAULT 365,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO vision_backup_settings (
    backup_dir, folder_label, file_prefix, include_csv, include_json_gz, auto_backup_enabled, retention_days
)
SELECT
    '/var/backups/ppc-vision', 'aqs-vision', 'vision_backup', TRUE, TRUE, TRUE, 365
WHERE NOT EXISTS (SELECT 1 FROM vision_backup_settings);
