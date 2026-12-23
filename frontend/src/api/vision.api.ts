import axios from 'axios';
import api from '@/lib/axios';

// ============================================================================
// Configurable Python Optical / GPU Training Engine URLs
// (Local camera PC runs on localhost:8050; TARS RTX 5060 Ti runs on 100.85.73.117:8050)
// ============================================================================
const CAMERA_URL_KEY = 'ppc_vision_camera_engine_url';
const TRAIN_URL_KEY = 'ppc_vision_training_engine_url';

export function getDynamicHostEngineUrl(): string {
  if (typeof window !== 'undefined' && window.location?.hostname) {
    return `http://${window.location.hostname}:8050`;
  }
  return 'http://localhost:8050';
}

export const DEFAULT_LOCAL_ENGINE_URL = getDynamicHostEngineUrl();
export const DEFAULT_TARS_GPU_URL = 'http://100.85.73.117:8050';

export function getCameraEngineUrl(): string {
  const saved = localStorage.getItem(CAMERA_URL_KEY);
  // If user is browsing from a phone/tablet over LAN/Static IP, don't get stuck on saved 'localhost'
  if (saved && typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    if (saved.includes('localhost') || saved.includes('127.0.0.1')) {
      return getDynamicHostEngineUrl();
    }
  }
  return (saved || getDynamicHostEngineUrl()).replace(/\/+$/, '');
}

export function setCameraEngineUrl(url: string): string {
  const clean = (url || getDynamicHostEngineUrl()).trim().replace(/\/+$/, '');
  localStorage.setItem(CAMERA_URL_KEY, clean);
  return clean;
}

export function getTrainingEngineUrl(): string {
  const saved = localStorage.getItem(TRAIN_URL_KEY);
  if (saved && typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    if (saved.includes('localhost') || saved.includes('127.0.0.1')) {
      return getDynamicHostEngineUrl();
    }
  }
  return (saved || getDynamicHostEngineUrl()).replace(/\/+$/, '');
}

export function setTrainingEngineUrl(url: string): string {
  const clean = (url || getDynamicHostEngineUrl()).trim().replace(/\/+$/, '');
  localStorage.setItem(TRAIN_URL_KEY, clean);
  return clean;
}

// ============================================================================
// Camera Engine Shift Lifecycle Controls (Start / Stop / Reset) & Auth Audit Logs
// ============================================================================
export async function startCameraEngine(): Promise<void> {
  try {
    await axios.post(`${getCameraEngineUrl()}/api/camera/start`, {}, { timeout: 3000 });
  } catch {
    // Non-blocking if camera engine is on another station or offline
  }
}

export async function stopCameraEngine(): Promise<void> {
  try {
    await axios.post(`${getCameraEngineUrl()}/api/camera/stop`, {}, { timeout: 3000 });
  } catch {
    // Non-blocking
  }
}

export async function resetCameraEngine(): Promise<void> {
  try {
    await axios.post(`${getCameraEngineUrl()}/api/camera/reset`, {}, { timeout: 4000 });
  } catch {
    // Non-blocking
  }
}

export async function recordStationResetApi(stationName = 'STATION-1'): Promise<void> {
  try {
    await api.post('/vision/station/reset', { stationName });
  } catch {
    // Non-blocking
  }
}

export interface AuthAuditLogItem {
  id: string;
  userId?: string;
  username?: string;
  fullName?: string;
  role?: string;
  eventType: string;
  authMethod: string;
  stationName?: string;
  clientIp?: string;
  details?: string;
  sessionDurationMins?: number | null;
  createdAt: string;
}

export async function getAuthAuditLogs(role?: string, search?: string): Promise<AuthAuditLogItem[]> {
  const params: Record<string, string> = {};
  if (role && role !== 'ALL') params.role = role;
  if (search && search.trim()) params.search = search.trim();
  const res = await api.get<AuthAuditLogItem[]>('/vision/auth-logs', { params });
  return res.data || [];
}

// ============================================================================
// Exact Sabre Turbine Housing Checkpoints (1-Cam Manual & 4-Cam Fixture Ready)
// ============================================================================
export interface SabreCheckpointSpec {
  id: string;
  name: string;
  shortName: string;
  balloon: string;
  expectedClass: 'thread_present' | 'hole_present';
  missingClass: 'thread_missing' | 'hole_missing';
  cameraSlot: string;
  guidance: string;
  infersCheckpoints?: { id: string; name: string; balloon: string }[];
}

export const SABRE_CHECKPOINTS: SabreCheckpointSpec[] = [
  {
    id: 'THD_M6_3',
    name: 'M6 Threaded Hole',
    shortName: 'M6 Thread',
    balloon: 'Balloons 70-73',
    expectedClass: 'thread_present',
    missingClass: 'thread_missing',
    cameraSlot: 'CAM-1',
    guidance: 'Center the M6 Threaded Hole in the optical reticle for thread verification.',
  },
  {
    id: 'THD_FLANGE_BORE',
    name: 'Flange Bore Threaded Hole',
    shortName: 'Flange Bore Thread',
    balloon: 'Flange Bore 1 & 2',
    expectedClass: 'thread_present',
    missingClass: 'thread_missing',
    cameraSlot: 'CAM-2',
    guidance: 'Align the threaded hole adjacent to Flange Bore 1 & 2 inside the optical reticle.',
  },
  {
    id: 'HOLSET_HOLE_1',
    name: 'Holset Marking Zone Micro-Hole #1',
    shortName: 'Holset Hole #1',
    balloon: 'HOLSET Marking Zone',
    expectedClass: 'hole_present',
    missingClass: 'hole_missing',
    cameraSlot: 'CAM-3',
    guidance: 'Position micro-hole #1 on the HOLSET marking / back side face inside the reticle.',
  },
  {
    id: 'HOLSET_HOLE_2',
    name: 'Holset Marking Zone Micro-Hole #2',
    shortName: 'Holset Hole #2',
    balloon: 'HOLSET Back Side',
    expectedClass: 'hole_present',
    missingClass: 'hole_missing',
    cameraSlot: 'CAM-4',
    guidance: 'Position micro-hole #2 on the HOLSET marking / back side face inside the reticle.',
  },
];

// ============================================================================
// TypeScript Contracts — Java Spring Boot + PostgreSQL MES Backend
// ============================================================================
export interface VisionCheckpointRecord {
  id?: string;
  checkpointId?: string;
  checkpointName?: string;
  name?: string;
  balloon?: string;
  expectedClass?: string;
  aiClass?: string;
  aiConfidence?: number;
  resultStatus?: string;
  result?: string;
  defectType?: string | null;
}

export interface VisionInspectionRecord {
  id: string;
  partId: string;
  dataMatrix: string;
  overallResult: 'PASS' | 'FAIL';
  inspectionMethod: string;
  inspectedAt: string;
  defectsFound: number;
  operatorId?: string;
  operatorName?: string;
  operatorNfcUid?: string;
  shiftName?: string;
  cameraStation?: string;
  partSimilarity?: number;
  scanAttempt: number;
  isRepeatNc: boolean;
  priorNcCode?: string | null;
  snapshotBase64?: string | null;
  createdAt?: string;
  checkpoints: VisionCheckpointRecord[];
}

export interface VisionNfcShiftSession {
  id: string;
  userId?: string;
  operatorName: string;
  employeeCode?: string;
  role: string;
  nfcUid: string;
  shiftName: string;
  stationName: string;
  tappedInAt: string;
  tappedOutAt?: string | null;
  isActive: boolean;
}

export interface VisionNcEscalation {
  id: string;
  ncCode: string;
  inspectionResultId?: string;
  partId: string;
  dataMatrix: string;
  missingOperationId?: string;
  missingOperationName: string;
  balloon?: string;
  defectType?: string;
  aiClass?: string;
  aiConfidence?: number;
  defectImageBase64?: string | null;
  operatorId?: string;
  operatorName?: string;
  operatorNfcUid?: string;
  shiftName?: string;
  stationName?: string;
  status: 'LOCKED' | 'CLEARED';
  escalatedAt: string;
  clearedByUserId?: string;
  clearedByName?: string;
  clearedByRole?: string;
  clearedByNfcUid?: string;
  disposition?: string;
  clearanceRemarks?: string;
  clearedAt?: string;
  repeatScanCount: number;
  lastRepeatScanAt?: string | null;
}

export interface VisionNfcUser {
  id: string;
  fullName: string;
  username: string;
  employeeCode?: string;
  role: string;
  department?: string;
  isActive: boolean;
  nfcUid?: string | null;
  authorityPin?: string | null;
  hasAuthorityPin: boolean;
}

export interface PartHistoryResponse {
  dataMatrix: string;
  totalScans: number;
  hasPriorNc: boolean;
  priorNcCount: number;
  latestNc: VisionNcEscalation | null;
  latestResult?: VisionInspectionRecord | null;
  priorNcs: VisionNcEscalation[];
  priorResults: VisionInspectionRecord[];
  allowed: boolean;
  scanDecision: 'ALLOW_NEW' | 'BLOCK_ALREADY_PASSED' | 'ALLOW_REWORK_RESCAN' | 'BLOCK_NOT_REWORK';
  decisionTitle: string;
  decisionMessage: string;
}

export interface VisionSummaryResponse {
  totalInspections: number;
  passedCount: number;
  failedCount: number;
  firstPassYieldPct: number;
  lockedNcCount: number;
  totalNcEscalations: number;
  repeatNcScans: number;
  repeatNcParts: number;
  currentShift: string;
  activeSession: VisionNfcShiftSession | null;
  activeLock: VisionNcEscalation | null;
}

// ============================================================================
// TypeScript Contracts — Python Optical & GPU Training Engine
// ============================================================================
export interface OpticalLiveState {
  class_name: string;
  confidence: number;
  all_probs: Record<string, number>;
  is_hole: boolean;
  is_threaded: boolean;
  is_wrong_part: boolean;
  part_present?: boolean;
  motion_score?: number;
  is_stable?: boolean;
  focus_score?: number;
  barcode_mode?: 'both' | 'scanner' | 'camera';
  part_identity: {
    enabled: boolean;
    is_verified: boolean;
    similarity: number;
    threshold: number;
    status_label: string;
  };
  data_matrix: string | null;
  inference_ms: number;
  camera: {
    connected: boolean;
    source: string;
    label: string;
    serial?: string | null;
    product?: string | null;
    resolution: [number, number];
    fps: number;
    auto_exposure: boolean;
    exposure_us: number;
    auto_wb: boolean;
    crop_box_size: number;
    roi_rect?: [number, number, number, number] | null;
    last_error: string | null;
  };
  model: {
    is_loaded: boolean;
    arch: string;
    backend: string;
    image_size: number;
    class_names: string[];
    val_accuracy: number;
    trained_epoch: number;
    part_lock_enabled: boolean;
    part_similarity_threshold: number;
    enhance_threads?: boolean;
    preprocess_mode?: string;
    encrypted_vault?: boolean;
    device: string;
    onnx_available: boolean;
  };
}

export interface VisionArchiveListResponse {
  backupDir: string;
  totalFiles: number;
  totalSizeBytes: number;
  schedule: string;
  files: {
    relativePath: string;
    filename: string;
    sizeBytes: number;
    modifiedAt: string;
    type: 'GZIP_ARCHIVE' | 'CSV_REPORT';
  }[];
}

export interface TrainingStatusResponse {
  status: 'IDLE' | 'INITIALIZING' | 'TRAINING' | 'COMPLETED' | 'STOPPED' | 'ERROR';
  error: string | null;
  arch?: string;
  image_size?: number;
  current_epoch: number;
  total_epochs: number;
  batch_progress: number;
  best_val_acc: number;
  best_epoch: number;
  throughput_ips?: number;
  elapsed_sec?: number;
  eta_sec?: number;
  class_names?: string[];
  history: {
    epoch: number;
    train_loss: number;
    train_acc: number;
    val_loss: number;
    val_acc: number;
    lr?: number;
  }[];
  confusion_matrix: number[][];
  per_class_metrics: {
    class_name: string;
    precision: number;
    recall: number;
    f1: number;
    support: number;
  }[];
  augmented_samples: { label: string; image: string }[];
  val_gallery: { true_label: string; pred_label: string; confidence: number; correct: boolean; image: string }[];
  gradcam_samples: { true_label: string; pred_label: string; confidence: number; image: string }[];
  part_fingerprint: { enabled: boolean; count?: number; threshold?: number; min_sim?: number; mean_sim?: number };
  onnx_exported: boolean;
  log_lines: string[];
  gpu: {
    cuda_available: boolean;
    device_name: string;
    vram_total_gb: number;
    vram_used_gb: number;
    cuda_version: string | null;
    pytorch_version: string;
  };
  dataset: {
    counts: Record<string, number>;
    active_classes: string[];
  };
  model: OpticalLiveState['model'];
}

// ============================================================================
// Java Spring Boot MES Vision API Calls (PostgreSQL-backed)
// ============================================================================
export const getVisionSummary = (station = 'STATION-1') =>
  api.get<VisionSummaryResponse>('/vision/summary', { params: { station } }).then((r) => r.data);

export const getVisionResults = (params?: { repeatNcOnly?: boolean; search?: string }) =>
  api.get<VisionInspectionRecord[]>('/vision/results', { params }).then((r) => r.data);

export const submitVisionResult = (payload: {
  partId: string;
  dataMatrix: string;
  overallResult: 'PASS' | 'FAIL';
  inspectionMethod: string;
  inspectedAt: string;
  defectsFound: number;
  operatorId?: string;
  operatorName?: string;
  operatorNfcUid?: string;
  shiftName?: string;
  cameraStation?: string;
  partSimilarity?: number;
  snapshotBase64?: string | null;
  checkpoints: {
    id: string;
    name: string;
    balloon: string;
    expectedClass: string;
    aiClass: string;
    aiConfidence: number;
    result: 'PASS' | 'FAIL';
    defectType: string | null;
  }[];
}) => api.post('/vision/results', payload).then((r) => r.data);

export const getPartHistory = (dataMatrix: string) =>
  api.get<PartHistoryResponse>(`/vision/parts/${encodeURIComponent(dataMatrix)}/history`).then((r) => r.data);

export type DispatchVerdict =
  | 'APPROVED'
  | 'REJECTED_NC_LOCKED'
  | 'REJECTED_DISPOSITION'
  | 'REWORK_PENDING_REINSPECTION'
  | 'NOT_INSPECTED';

export interface DispatchScanLogRecord {
  id: string;
  dataMatrix: string;
  verdict: DispatchVerdict;
  summaryMessage?: string | null;
  inspectionResultId?: string | null;
  ncCode?: string | null;
  ncStatus?: string | null;
  ncDisposition?: string | null;
  scannedByUserId?: string | null;
  scannedByName?: string | null;
  stationName: string;
  scannedAt: string;
}

export interface DispatchVerifyResponse {
  dataMatrix: string;
  verdict: DispatchVerdict;
  tone: 'GREEN' | 'RED' | 'AMBER';
  clearedForDispatch: boolean;
  headline: string;
  subheadline: string;
  actionGuidance: string;
  verifiedAt: string;
  duplicateScan?: boolean;
  totalInspectionScans: number;
  hasPriorNc: boolean;
  wasReworkedAndPassed: boolean;
  latestResult: VisionInspectionRecord | null;
  checkpoints: VisionCheckpointRecord[];
  latestNc: VisionNcEscalation | null;
  priorNcs: VisionNcEscalation[];
  priorDispatchCount: number;
  previouslyDispatchedAt?: string | null;
  previouslyDispatchedBy?: string | null;
  dispatchScanLog?: DispatchScanLogRecord | null;
}

export interface DispatchGateSummaryResponse {
  totalToday: number;
  clearedToday: number;
  blockedToday: number;
  unscannedToday: number;
  currentShift: string;
  recentScans: DispatchScanLogRecord[];
}

export const verifyPartForDispatch = (
  dataMatrix: string,
  options?: { stationName?: string; recordScan?: boolean }
) =>
  api
    .post<DispatchVerifyResponse>('/vision/dispatch/verify', {
      dataMatrix,
      stationName: options?.stationName || 'DISPATCH-1',
      recordScan: options?.recordScan !== false,
    })
    .then((r) => r.data);

export const getDispatchGateSummary = () =>
  api.get<DispatchGateSummaryResponse>('/vision/dispatch/summary').then((r) => r.data);

export const getActiveNcLock = (station = 'STATION-1') =>
  api.get<{ activeLock: VisionNcEscalation | null }>('/vision/nc/active-lock', { params: { station } }).then((r) => r.data);

export const getVisionNcs = (params?: { status?: string; repeatOnly?: boolean; search?: string }) =>
  api.get<VisionNcEscalation[]>('/vision/ncs', { params }).then((r) => r.data);

export const clearVisionNc = (
  id: string,
  payload: { nfcUid?: string; authorityPin?: string; disposition: string; remarks: string }
) => api.post<VisionNcEscalation>(`/vision/nc/${id}/clear`, payload).then((r) => r.data);

export const tapInWorkerNfc = (payload: { nfcUid: string; shiftName?: string; stationName?: string }) =>
  api.post<VisionNfcShiftSession>('/vision/nfc/tap', payload).then((r) => r.data);

export const getActiveNfcSession = (station = 'STATION-1') =>
  api
    .get<{ activeSession: VisionNfcShiftSession | Record<string, never>; hasActiveSession: boolean; currentShift: string }>(
      '/vision/nfc/active',
      { params: { station } }
    )
    .then((r) => r.data);

export const signOutNfcSession = (stationName = 'STATION-1') =>
  api.post('/vision/nfc/sign-out', { stationName }).then((r) => r.data);

export const getNfcShiftSessions = () =>
  api.get<VisionNfcShiftSession[]>('/vision/nfc/sessions').then((r) => r.data);

export interface VisionShiftDto {
  id?: number;
  shiftName: string;
  startTime: string;
  endTime: string;
  breakMins: number;
  isActive?: boolean;
}

export const getVisionShifts = () =>
  api.get<VisionShiftDto[]>('/vision/shifts').then((r) => r.data);

export const createVisionShift = (payload: {
  shiftName: string;
  startTime: string;
  endTime: string;
  breakMins?: number;
}) => api.post<VisionShiftDto>('/vision/shifts', payload).then((r) => r.data);

export const deleteVisionShift = (id: number) =>
  api.delete(`/vision/shifts/${id}`).then((r) => r.data);

export const getNfcUsers = () =>
  api.get<VisionNfcUser[]>('/vision/nfc/users').then((r) => r.data);

export const updateUserNfcBadge = (userId: string, payload: { nfcUid?: string; authorityPin?: string }) =>
  api.put(`/vision/nfc/users/${userId}`, payload).then((r) => r.data);

export interface VisionEmailSettingsDto {
  enabled: boolean;
  smtpHost: string;
  smtpPort: number;
  useSsl: boolean;
  smtpUsername: string;
  smtpPassword?: string;
  hasPassword?: boolean;
  fromEmail: string;
  fromName: string;
  recipientEmails: string;
  sendOnNcLock: boolean;
  sendOnRepeatNc: boolean;
  sendOnNcCleared: boolean;
}

export const getVisionEmailSettings = () =>
  api.get<VisionEmailSettingsDto>('/vision/email-settings').then((r) => r.data);

export const saveVisionEmailSettings = (payload: Partial<VisionEmailSettingsDto>) =>
  api.put<VisionEmailSettingsDto>('/vision/email-settings', payload).then((r) => r.data);

export const sendVisionTestEmail = (recipient?: string) =>
  api.post<{ message: string }>('/vision/email-settings/test', recipient ? { recipient } : {}).then((r) => r.data);

export interface VisionBackupSettingsDto {
  backupDir: string;
  folderLabel: string;
  filePrefix: string;
  includeCsv: boolean;
  includeJsonGz: boolean;
  autoBackupEnabled: boolean;
  retentionDays: number;
  resolvedRootPath?: string;
  resolvedTargetPath?: string;
  hostBackupDir?: string;
  hostTargetPath?: string;
  hostMountHint?: string;
  schedule?: string;
  updatedAt?: string | null;
}

export interface VisionFolderBrowseResponse {
  currentPath: string;
  parentPath: string | null;
  defaultRoot: string;
  writable: boolean;
  folders: Array<{ name: string; path: string; writable: boolean }>;
}

export const getVisionBackupSettings = () =>
  api.get<VisionBackupSettingsDto>('/vision/archive/settings').then((r) => r.data);

export const saveVisionBackupSettings = (payload: Partial<VisionBackupSettingsDto>) =>
  api.put<VisionBackupSettingsDto>('/vision/archive/settings', payload).then((r) => r.data);

export const browseVisionBackupFolders = (path?: string) =>
  api.get<VisionFolderBrowseResponse>('/vision/archive/browse', { params: path ? { path } : {} }).then((r) => r.data);

export const createVisionBackupFolder = (parentPath: string, folderName: string) =>
  api.post<VisionFolderBrowseResponse>('/vision/archive/mkdir', { parentPath, folderName }).then((r) => r.data);

export const getVisionArchives = () =>
  api.get<VisionArchiveListResponse>('/vision/archive/list').then((r) => r.data);

export const triggerVisionBackupNow = () =>
  api.post('/vision/archive/backup-now').then((r) => r.data);

export const rotateVisionColdArchive = (olderThanDays = 365, pruneHotTable = false) =>
  api.post('/vision/archive/cold-rotate', null, { params: { olderThanDays, pruneHotTable } }).then((r) => r.data);

export const getVisionArchiveDownloadUrl = (relativePath: string) =>
  `/api/v1/vision/archive/download?path=${encodeURIComponent(relativePath)}`;

export interface VisionArchiveRestoreResponse {
  sourceFile: string;
  restoredInspections: number;
  skippedInspections: number;
  restoredEscalations: number;
  skippedEscalations: number;
  restoredSessions: number;
  skippedSessions: number;
  message: string;
}

export const restoreVisionArchiveFromPath = (path: string) =>
  api.post<VisionArchiveRestoreResponse>('/vision/archive/restore-path', { path }).then((r) => r.data);

export const restoreVisionArchiveUpload = (file: File) => {
  const fd = new FormData();
  fd.append('file', file);
  return api
    .post<VisionArchiveRestoreResponse>('/vision/archive/restore-upload', fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    .then((r) => r.data);
};

export interface ColdArchiveSearchMatch {
  partId: string;
  dataMatrix: string;
  overallResult: string;
  inspectedAt: string;
  defectsFound: number;
  operatorName: string;
  shiftName: string;
  scanAttempt: number;
  isRepeatNc: boolean;
  priorNcCode?: string | null;
  sourceArchive: string;
  isColdArchive: boolean;
}

export interface ColdArchiveSearchResponse {
  query: string;
  year: string;
  result: string;
  filesScanned: number;
  recordsScanned: number;
  matchCount: number;
  truncated: boolean;
  durationMs: number;
  availableYears: string[];
  matches: ColdArchiveSearchMatch[];
}

export const searchVisionColdArchives = (params: {
  query?: string;
  year?: string;
  result?: string;
  limit?: number;
}) => api.get<ColdArchiveSearchResponse>('/vision/archive/search', { params }).then((r) => r.data);

export const purgeAllVisionData = (masterKey: string) =>
  api
    .post<{
      deletedInspections: number;
      deletedCheckpoints: number;
      deletedEscalations: number;
      deletedShiftSessions: number;
      message: string;
    }>('/vision/admin/purge-all', { masterKey })
    .then((r) => r.data);

// ============================================================================
// Python Optical & GPU Engine API Calls (Local Camera OR TARS GPU Server)
// ============================================================================
export const fetchOpticalLive = (baseUrl = getCameraEngineUrl(), slot?: string) =>
  axios
    .get<OpticalLiveState>(`${baseUrl}/api/ai/live`, {
      params: slot ? { slot } : undefined,
      timeout: 2500,
    })
    .then((r) => r.data);

export const fetchQuadCamerasLive = (baseUrl = getCameraEngineUrl()) =>
  axios
    .get<{ slots: Record<string, OpticalLiveState>; active_cameras: number }>(`${baseUrl}/api/cameras/live`, { timeout: 2500 })
    .then((r) => r.data);

export const captureOpticalSnapshot = (baseUrl = getCameraEngineUrl()) =>
  axios.post(`${baseUrl}/api/ai/snapshot`, {}, { timeout: 5000 }).then((r) => r.data);

export interface DetectedCameraDevice {
  index: number;
  serial: string;
  family: string;
  product: string;
  firmware_version: number;
  device_id: number;
  in_use: boolean;
  source: string;
  index_source: string;
  label: string;
  driver: string;
  assigned_slot?: string | null;
  attached?: boolean;
  locked_by_other_app?: boolean;
}

export interface CameraDetectResponse {
  bluefox_count: number;
  cameras: DetectedCameraDevice[];
  attached_count?: number;
  message?: string;
  slots: Record<string, OpticalLiveState['camera'] | null>;
}

export const detectOpticalCameras = (includeUsb = false, baseUrl = getCameraEngineUrl()) =>
  axios
    .get<CameraDetectResponse>(`${baseUrl}/api/cameras/detect`, {
      params: { include_usb: includeUsb },
      timeout: 5000,
    })
    .then((r) => r.data);

export const autoAttachOpticalCameras = (baseUrl = getCameraEngineUrl()) =>
  axios.post<CameraDetectResponse>(`${baseUrl}/api/cameras/auto-attach`, {}, { timeout: 8000 }).then((r) => r.data);

export const updateOpticalCameraConfig = (
  payload: {
    source?: string;
    auto_exposure?: boolean;
    exposure_us?: number;
    auto_wb?: boolean;
    crop_box_size?: number;
    roi_rect?: [number, number, number, number] | null;
    clear_roi_rect?: boolean;
    barcode_mode?: 'both' | 'scanner' | 'camera';
  },
  baseUrl = getCameraEngineUrl()
) => axios.post(`${baseUrl}/api/camera/config`, payload, { timeout: 6000 }).then((r) => r.data);

export const updateSlotCameraConfig = (
  slot: string,
  payload: {
    source?: string;
    auto_exposure?: boolean;
    exposure_us?: number;
    auto_wb?: boolean;
    crop_box_size?: number;
    roi_rect?: [number, number, number, number] | null;
    clear_roi_rect?: boolean;
    barcode_mode?: 'both' | 'scanner' | 'camera';
  },
  baseUrl = getCameraEngineUrl()
) => axios.post(`${baseUrl}/api/cameras/${encodeURIComponent(slot)}/config`, payload, { timeout: 6000 }).then((r) => r.data);

export const fetchDatasetStats = (baseUrl = getCameraEngineUrl()) =>
  axios.get(`${baseUrl}/api/dataset/stats`, { timeout: 4000 }).then((r) => r.data);

export interface DatasetHealthResponse {
  latest_date: string | null;
  legacy_dates: string[];
  legacy_total: number;
  by_class_dates: Record<string, Record<string, number>>;
  warnings: string[];
}

export const fetchDatasetHealth = (baseUrl = getCameraEngineUrl()) =>
  axios.get<DatasetHealthResponse>(`${baseUrl}/api/dataset/health`, { timeout: 4000 }).then((r) => r.data);

export const archiveLegacyDataset = (datePrefix?: string, baseUrl = getCameraEngineUrl()) =>
  axios
    .post<{
      moved: number;
      moved_by_class?: Record<string, number>;
      archived_dates?: string[];
      archive_dir?: string | null;
      message?: string;
      stats?: any;
      health?: DatasetHealthResponse;
    }>(`${baseUrl}/api/dataset/archive-legacy`, datePrefix ? { date_prefix: datePrefix } : {}, { timeout: 15000 })
    .then((r) => r.data);

export const fetchDatasetSamples = (className: string, limit = 36, baseUrl = getCameraEngineUrl()) =>
  axios.get(`${baseUrl}/api/dataset/samples/${className}`, { params: { limit }, timeout: 6000 }).then((r) => r.data);

export const captureDatasetSample = (
  payload: { class_name: string; count?: number; interval_ms?: number; slot?: string },
  baseUrl = getCameraEngineUrl()
) => axios.post(`${baseUrl}/api/dataset/capture`, payload, { timeout: 15000 }).then((r) => r.data);

export const uploadDatasetFiles = (className: string, files: File[], baseUrl = getCameraEngineUrl()) => {
  const fd = new FormData();
  files.forEach((f) => fd.append('files', f));
  return axios.post(`${baseUrl}/api/dataset/upload/${className}`, fd, { timeout: 30000 }).then((r) => r.data);
};

export const deleteDatasetSample = (className: string, filename: string, baseUrl = getCameraEngineUrl()) =>
  axios.delete(`${baseUrl}/api/dataset/sample/${className}/${encodeURIComponent(filename)}`, { timeout: 5000 }).then((r) => r.data);

export const fetchTrainingStatus = (baseUrl = getTrainingEngineUrl()) =>
  axios.get<TrainingStatusResponse>(`${baseUrl}/api/training/status`, { timeout: 4000 }).then((r) => r.data);

export const startModelTraining = (
  payload: { arch: string; image_size: number; epochs: number; batch_size: number; learning_rate: number },
  baseUrl = getTrainingEngineUrl()
) => axios.post(`${baseUrl}/api/training/start`, payload, { timeout: 6000 }).then((r) => r.data);

export const stopModelTraining = (baseUrl = getTrainingEngineUrl()) =>
  axios.post(`${baseUrl}/api/training/stop`, {}, { timeout: 4000 }).then((r) => r.data);

export const reloadVisionModel = (baseUrl = getCameraEngineUrl()) =>
  axios.post(`${baseUrl}/api/models/reload`, {}, { timeout: 8000 }).then((r) => r.data);

export async function syncDatasetLocalToRemote(localUrl: string, remoteUrl: string): Promise<{ extracted: number }> {
  const zipRes = await axios.get(`${localUrl}/api/dataset/export-zip`, { responseType: 'blob', timeout: 60000 });
  const fd = new FormData();
  fd.append('file', new File([zipRes.data], 'sabre_dataset.zip', { type: 'application/zip' }));
  const importRes = await axios.post(`${remoteUrl}/api/dataset/import-zip`, fd, { timeout: 60000 });
  return importRes.data;
}

export async function deployModelRemoteToLocal(remoteUrl: string, localUrl: string): Promise<{ deployed: string[] }> {
  const deployed: string[] = [];
  for (const filename of ['best_model.pth.enc', 'best_model.onnx.enc', 'best_model.pth', 'best_model.onnx', 'model_meta.json']) {
    try {
      const dl = await axios.get(`${remoteUrl}/api/models/download/${filename}`, { responseType: 'blob', timeout: 60000 });
      const fd = new FormData();
      fd.append('file', new File([dl.data], filename));
      await axios.post(`${localUrl}/api/models/upload`, fd, { timeout: 60000 });
      deployed.push(filename);
    } catch {
      // Optional artifact
    }
  }
  return { deployed };
}
