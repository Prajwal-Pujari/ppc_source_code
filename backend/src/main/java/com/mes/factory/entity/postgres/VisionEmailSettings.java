package com.mes.factory.entity.postgres;

import com.fasterxml.jackson.annotation.JsonIgnore;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.UpdateTimestamp;
import org.hibernate.annotations.UuidGenerator;

import java.time.OffsetDateTime;
import java.util.UUID;

@Entity
@Table(name = "vision_email_settings")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class VisionEmailSettings {

    @Id
    @GeneratedValue(strategy = GenerationType.AUTO)
    @UuidGenerator
    private UUID id;

    @Column(name = "enabled", nullable = false)
    @Builder.Default
    private Boolean enabled = false;

    @Column(name = "smtp_host", nullable = false)
    @Builder.Default
    private String smtpHost = "smtpout.secureserver.net";

    @Column(name = "smtp_port", nullable = false)
    @Builder.Default
    private Integer smtpPort = 465;

    @Column(name = "use_ssl", nullable = false)
    @Builder.Default
    private Boolean useSsl = true;

    @Column(name = "smtp_username")
    private String smtpUsername;

    @Column(name = "smtp_password")
    @JsonIgnore
    private String smtpPassword;

    @Column(name = "from_email")
    private String fromEmail;

    @Column(name = "from_name", nullable = false)
    @Builder.Default
    private String fromName = "AQS-Vision System";

    @Column(name = "recipient_emails", columnDefinition = "TEXT")
    private String recipientEmails;

    @Column(name = "send_on_nc_lock", nullable = false)
    @Builder.Default
    private Boolean sendOnNcLock = true;

    @Column(name = "send_on_repeat_nc", nullable = false)
    @Builder.Default
    private Boolean sendOnRepeatNc = true;

    @Column(name = "send_on_nc_cleared", nullable = false)
    @Builder.Default
    private Boolean sendOnNcCleared = false;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private OffsetDateTime updatedAt;
}
