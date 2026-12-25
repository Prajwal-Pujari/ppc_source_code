-- V42: Add Developer supreme authority tier (above Super-Admin)
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_developer BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE users
SET is_developer = TRUE,
    is_super_admin = TRUE,
    role = 'ADMIN',
    can_manage_users = TRUE
WHERE LOWER(username) = 'prajwal';

UPDATE users
SET is_super_admin = TRUE,
    role = 'ADMIN',
    can_manage_users = TRUE
WHERE LOWER(username) = 'harish_natu';
