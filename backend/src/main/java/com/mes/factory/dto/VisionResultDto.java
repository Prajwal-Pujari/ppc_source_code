package com.mes.factory.dto;

import lombok.AllArgsConstructor;
import lombok.Builder;
import lombok.Data;
import lombok.NoArgsConstructor;

import java.util.List;
import java.util.UUID;

@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class VisionResultDto {
    private String partId;
    private String dataMatrix;
    private String overallResult;
    private String inspectionMethod;
    private String inspectedAt;
    private Integer defectsFound;
    private UUID operatorId;
    private String operatorName;
    private String operatorNfcUid;
    private String shiftName;
    private String cameraStation;
    private Double partSimilarity;
    private String snapshotBase64;
    private List<VisionCheckpointDto> checkpoints;
}
