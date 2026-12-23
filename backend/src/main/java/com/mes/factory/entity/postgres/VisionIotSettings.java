package com.mes.factory.entity.postgres;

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
@Table(name = "vision_iot_settings")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class VisionIotSettings {

    @Id
    @GeneratedValue(strategy = GenerationType.AUTO)
    @UuidGenerator
    private UUID id;

    @Column(name = "enabled", nullable = false)
    @Builder.Default
    private Boolean enabled = false;

    @Column(name = "device_ip", nullable = false, length = 120)
    @Builder.Default
    private String deviceIp = "192.168.1.100";

    @Column(name = "sound_file", nullable = false, length = 80)
    @Builder.Default
    private String soundFile = "emergency.raw";

    /**
     * VOICE_WITH_FALLBACK: Speaks concise defect voice clip via ESP32 /upload_tts; falls back to siren if offline.
     * SIREN_ONLY: Triggers ESP32 built-in siren via /trigger (100% offline LAN).
     * ALTERNATE_SIREN_VOICE: Alternates siren on odd beats and spoken defect on even beats.
     */
    @Column(name = "alarm_mode", nullable = false, length = 32)
    @Builder.Default
    private String alarmMode = "VOICE_WITH_FALLBACK";

    @Column(name = "auto_trigger_on_nc", nullable = false)
    @Builder.Default
    private Boolean autoTriggerOnNc = true;

    @Column(name = "repeat_interval_seconds", nullable = false)
    @Builder.Default
    private Integer repeatIntervalSeconds = 10;

    @Column(name = "voice_message_template", nullable = false, length = 255)
    @Builder.Default
    private String voiceMessageTemplate = "Alert! {defect}";

    @Column(name = "chime_on_nc_clear", nullable = false)
    @Builder.Default
    private Boolean chimeOnNcClear = true;

    @UpdateTimestamp
    @Column(name = "updated_at")
    private OffsetDateTime updatedAt;
}
