-- V32: AQS-Vision System GoDaddy / SMTP Email Escalation Settings

CREATE TABLE IF NOT EXISTS vision_email_settings (
    id UUID PRIMARY KEY,
    enabled BOOLEAN NOT NULL DEFAULT FALSE,
    smtp_host VARCHAR(255) NOT NULL DEFAULT 'smtpout.secureserver.net',
    smtp_port INTEGER NOT NULL DEFAULT 465,
    use_ssl BOOLEAN NOT NULL DEFAULT TRUE,
    smtp_username VARCHAR(255),
    smtp_password VARCHAR(255),
    from_email VARCHAR(255),
    from_name VARCHAR(255) NOT NULL DEFAULT 'AQS-Vision System',
    recipient_emails TEXT,
    send_on_nc_lock BOOLEAN NOT NULL DEFAULT TRUE,
    send_on_repeat_nc BOOLEAN NOT NULL DEFAULT TRUE,
    send_on_nc_cleared BOOLEAN NOT NULL DEFAULT FALSE,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
