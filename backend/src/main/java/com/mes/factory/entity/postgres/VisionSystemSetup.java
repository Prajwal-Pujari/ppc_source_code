package com.mes.factory.entity.postgres;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.OffsetDateTime;

@Entity
@Table(name = "vision_system_setup")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class VisionSystemSetup {

    @Id
    @Builder.Default
    private Short id = 1;

    @Column(name = "setup_completed", nullable = false)
    @Builder.Default
    private Boolean setupCompleted = false;

    @Column(name = "completed_at")
    private OffsetDateTime completedAt;

    @Column(name = "completed_by", length = 120)
    private String completedBy;

    @Column(name = "company_name", length = 200)
    private String companyName;

    @Column(name = "plant_name", length = 200)
    private String plantName;

    @Column(name = "plant_address", columnDefinition = "TEXT")
    private String plantAddress;

    @Column(name = "contact_email", length = 255)
    private String contactEmail;

    @Column(name = "contact_phone", length = 50)
    private String contactPhone;

    @Column(name = "qms_doc_no", length = 100)
    private String qmsDocNo;

    @Column(name = "logo_base64", columnDefinition = "TEXT")
    private String logoBase64;

    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt;
}
