-- V37: Per-user sidebar access permissions & Super-Admin flag (restricting /pqc/vision-studio to prajwal & harish_natu)

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS allowed_sidebar_paths TEXT;

ALTER TABLE users
    ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN NOT NULL DEFAULT FALSE;

-- Automatically designate the two Super-Admin accounts
UPDATE users
SET is_super_admin = TRUE,
    role = 'ADMIN',
    can_manage_users = TRUE
WHERE LOWER(username) IN ('prajwal', 'harish_natu');
