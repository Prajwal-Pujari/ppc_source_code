package com.mes.factory.entity.postgres;

import jakarta.persistence.*;
import java.time.OffsetDateTime;

@Entity
@Table(name = "vision_shifts")
public class VisionShift {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(name = "shift_name", nullable = false, length = 120)
    private String shiftName;

    @Column(name = "start_time", nullable = false, length = 8)
    private String startTime; // HH:mm

    @Column(name = "end_time", nullable = false, length = 8)
    private String endTime;   // HH:mm

    @Column(name = "break_mins", nullable = false)
    private Integer breakMins = 0;

    @Column(name = "is_active", nullable = false)
    private Boolean isActive = Boolean.TRUE;

    @Column(name = "created_at", nullable = false)
    private OffsetDateTime createdAt = OffsetDateTime.now();

    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }

    public String getShiftName() { return shiftName; }
    public void setShiftName(String shiftName) { this.shiftName = shiftName; }

    public String getStartTime() { return startTime; }
    public void setStartTime(String startTime) { this.startTime = startTime; }

    public String getEndTime() { return endTime; }
    public void setEndTime(String endTime) { this.endTime = endTime; }

    public Integer getBreakMins() { return breakMins; }
    public void setBreakMins(Integer breakMins) { this.breakMins = breakMins; }

    public Boolean getIsActive() { return isActive; }
    public void setIsActive(Boolean isActive) { this.isActive = isActive; }

    public OffsetDateTime getCreatedAt() { return createdAt; }
    public void setCreatedAt(OffsetDateTime createdAt) { this.createdAt = createdAt; }
}
