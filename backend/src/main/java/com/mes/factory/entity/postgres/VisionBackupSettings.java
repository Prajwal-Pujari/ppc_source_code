package com.mes.factory.entity.postgres;

import jakarta.persistence.*;
import java.time.OffsetDateTime;

@Entity
@Table(name = "vision_backup_settings")
public class VisionBackupSettings {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "backup_dir", nullable = false, length = 500)
    private String backupDir = "/var/backups/ppc-vision";

    @Column(name = "folder_label", nullable = false, length = 120)
    private String folderLabel = "aqs-vision";

    @Column(name = "file_prefix", nullable = false, length = 120)
    private String filePrefix = "vision_backup";

    @Column(name = "include_csv", nullable = false)
    private Boolean includeCsv = Boolean.TRUE;

    @Column(name = "include_json_gz", nullable = false)
    private Boolean includeJsonGz = Boolean.TRUE;

    @Column(name = "auto_backup_enabled", nullable = false)
    private Boolean autoBackupEnabled = Boolean.TRUE;

    @Column(name = "retention_days", nullable = false)
    private Integer retentionDays = 365;

    @Column(name = "updated_at", nullable = false)
    private OffsetDateTime updatedAt = OffsetDateTime.now();

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }

    public String getBackupDir() { return backupDir; }
    public void setBackupDir(String backupDir) { this.backupDir = backupDir; }

    public String getFolderLabel() { return folderLabel; }
    public void setFolderLabel(String folderLabel) { this.folderLabel = folderLabel; }

    public String getFilePrefix() { return filePrefix; }
    public void setFilePrefix(String filePrefix) { this.filePrefix = filePrefix; }

    public Boolean getIncludeCsv() { return includeCsv; }
    public void setIncludeCsv(Boolean includeCsv) { this.includeCsv = includeCsv; }

    public Boolean getIncludeJsonGz() { return includeJsonGz; }
    public void setIncludeJsonGz(Boolean includeJsonGz) { this.includeJsonGz = includeJsonGz; }

    public Boolean getAutoBackupEnabled() { return autoBackupEnabled; }
    public void setAutoBackupEnabled(Boolean autoBackupEnabled) { this.autoBackupEnabled = autoBackupEnabled; }

    public Integer getRetentionDays() { return retentionDays; }
    public void setRetentionDays(Integer retentionDays) { this.retentionDays = retentionDays; }

    public OffsetDateTime getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(OffsetDateTime updatedAt) { this.updatedAt = updatedAt; }
}
