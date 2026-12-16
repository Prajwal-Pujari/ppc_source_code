-- V35: Customer First-Time Onboarding Setup & BCrypt-ready Authority PIN

CREATE TABLE IF NOT EXISTS vision_system_setup (
    id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    setup_completed BOOLEAN NOT NULL DEFAULT FALSE,
    completed_at TIMESTAMPTZ,
    completed_by VARCHAR(120),
    company_name VARCHAR(200),
    plant_name VARCHAR(200),
    plant_address TEXT,
    contact_email VARCHAR(255),
    contact_phone VARCHAR(50),
    qms_doc_no VARCHAR(100),
    logo_base64 TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO vision_system_setup (id, setup_completed)
VALUES (1, FALSE)
ON CONFLICT (id) DO NOTHING;

-- Widen authority_pin to store irreversible BCrypt hashes ($2a$10$...)
ALTER TABLE users
    ALTER COLUMN authority_pin TYPE VARCHAR(120);
