export type PoStatus = 'DRAFT' | 'CONFIRMED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
export type PriorityLevel = 'NORMAL' | 'HIGH' | 'URGENT';
export type GaugeStatus = 'PENDING' | 'IN_PRODUCTION' | 'ON_HOLD' | 'COMPLETED' | 'REJECTED';
export type OperationStatus = 'PENDING' | 'QUEUED' | 'IN_PROGRESS' | 'COMPLETED' | 'SKIPPED' | 'REWORK';
export type RejectionCategory = 'DIMENSIONAL_ERROR' | 'SURFACE_DEFECT' | 'MATERIAL_DEFECT' | 'OPERATOR_ERROR' | 'MACHINE_ISSUE' | 'TOOLING_WEAR' | 'OTHER';
export type ActionTaken = 'REWORK' | 'SCRAP' | 'ACCEPT_WITH_DEVIATION';
export type UserRole = 'ADMIN' | 'SUPERVISOR' | 'WORKER' | 'QUALITY_INSPECTOR' | 'VIEWER';
export type WorkerStatus = 'AVAILABLE' | 'ON_BREAK' | 'WORKING' | 'OFF_SHIFT';
export type ReportType = 'IN_PROCESS' | 'PDIR' | 'LAYOUT' | 'FAI' | 'FAR' | 'INCOMING' | 'SETUP';

export interface User {
  id: string;
  fullName: string;
  username: string;
  role: UserRole;
  isActive: boolean;
  canManageUsers: boolean;
  canBackfillPqc?: boolean;
  employeeCode?: string;
  department?: string;
  phone?: string;
  signature?: string;
  assignedPassword?: string;
}
export interface PurchaseOrder {
  customerName: string;
  id: string;
  poNumber: string;
  workOrderNo: string;
  customer: { id: string; name: string };
  orderDate: string;
  expectedDeliveryDate: string;
  priority: PriorityLevel;
  status: PoStatus;
  specialInstructions?: string;
  totalGauges: number;
  completedGauges: number;
  rejectedGauges: number;
  createdAt: string;
  updatedAt: string;
}

export interface PoLineItem {
  id: string;
  gaugeMaster: { id: string; gaugeTypeName: string };
  nominalSize: number;
  sizeUnit: string;
  quantity: number;
  materialGradeOverride?: string;
  lineNotes?: string;
  operations: PoLineItemOperation[];
}

export interface PoLineItemOperation {
  id: string;
  operationMasterId: string;
  sequenceOrder: number;
  isMandatory: boolean;
}

export interface Gauge {
  id: string;
  serialNumber: string;
  gaugeTypeName: string;
  nominalSize: number;
  sizeUnit: string;
  materialGrade?: string;
  batchQuantity: number;
  status: GaugeStatus;
  rejectionCount: number;
  qrCodePath?: string;
  historyCardPath?: string;
  purchaseOrder?: Partial<PurchaseOrder>;
  createdAt: string;
  gaugeId?: string;
  partName?: string;
  currentLocation?: string;
  gaugeMaster?: any;
}

export interface GaugeOperation {
  id: string;
  operationName: string;
  sequenceOrder: number;
  status: OperationStatus;
  allocatedQuantity?: number;
  cycleTimeMins?: number;
  machineMaster?: { id: string; machineName: string; machineCode?: string };
  assignedTo?: { id: string; fullName: string; employeeCode: string };
  completedBy?: { id: string; fullName: string; employeeCode: string };
  assignedAt?: string;
  scheduledStart?: string;
  scheduledEnd?: string;
  actualStart?: string;
  actualEnd?: string;
  remarks?: string;
  qualityParams?: Record<string, any>;
  gauge?: { 
    id: string; 
    serialNumber: string; 
    gaugeTypeName: string; 
    categoryCode?: string;
    nominalSize: number;
    batchQuantity?: number;
    materialGrade?: string;
    gaugeMaster?: {
      id?: string;
      categoryCode?: string;
      gaugeTypeName?: string;
    };
    poLineItem?: { 
      lineNotes?: string;
      categoryCode?: string;
      gaugeMaster?: {
        categoryCode?: string;
      };
    };
    purchaseOrder?: any;
  };
  machineMaster?: {
    id: string;
    machineCode: string;
    name: string;
  };
  setupInfo?: {
    setupStatus: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';
    setupTimeMins?: number;
    setupCompletedAt?: string;
    setupCompletedBy?: { id: string; fullName: string };
    poLineItemOperationId?: string;
  };
  machineMasterId?: string;
  operationMaster?: any;
  operationMasterId?: string;
  gaugeMasterId?: string;
}

export interface MachineMaster {
  id: string;
  machineCode: string;
  name: string;
  isActive: boolean;
}

export interface NcRecord {
  id: string;
  rejectionCategory: RejectionCategory;
  rejectionReason: string;
  actionTaken: ActionTaken;
  deviationNote?: string;
  initiatedBy?: { id: string; fullName: string };
  createdAt: string;
}

export interface Customer {
  id: string;
  name: string;
  gstNumber?: string;
  address?: string;
  contactPerson?: string;
  email?: string;
  phone?: string;
  isActive: boolean;
}

export interface GaugeMaster {
  id: string;
  gaugeTypeName: string;
  categoryCode?: string;
  defaultMaterialGrade?: string;
  unitOfMeasurement?: string;
  notes?: string;
  isActive: boolean;
}

export interface OperationMaster {
  id: string;
  operationName: string;
  operationCode: string;
  department?: string;
  skillLevel?: string;
  instructions?: string;
  isOutsourced: boolean;
  isActive: boolean;
  createdAt?: string;
}

export interface DashboardSummary {
  completedGaugesToday: number;
  operationsCompletedToday: number;
  activeWorkers: number;
  operationsInProgress: number;
  operationsOverdue: number;
  posDueWithin7Days: number;
}

export type QuestionType = 'PASS_FAIL' | 'NUMERIC' | 'TEXT' | 'CHOICE';

export interface PqcQuestion {
  id?: string;
  sequenceOrder: number;
  questionText: string;
  questionType: QuestionType;
  expectedAnswer?: string;
  unit?: string;
  minValue?: number;
  maxValue?: number;
  choices?: string[];
  isCritical: boolean;
  checkingMethod?: string;
  showInPdir?: boolean;
  isFirstPiece?: boolean;
  isLastPiece?: boolean;
  isInProcess?: boolean;
  isActive?: boolean;
}

export interface PqcQuestionSet {
  id: string;
  operationMaster: OperationMaster;
  gaugeMaster?: GaugeMaster;
  name: string;
  inspectionFrequency: string;
  isActive: boolean;
  questions: PqcQuestion[];
  createdAt?: string;
}

export interface HourlyInspectionSlot {
  slotNumber: number;
  targetHour: number;
  scheduledTime?: string;
  status: 'LOGGED' | 'ACTIVE' | 'LOCKED' | 'MISSED';
  logId?: string;
  logTime?: string;
  inspectorName?: string;
  actualQty?: number;
  passedQty?: number;
  rejectedQty?: number;
  reworkQty?: number;
  scrapQty?: number;
  isFailed?: boolean;
  isEscalated?: boolean;
  escalationReason?: string;
  incidentType?: string;
  incidentRemarks?: string;
  isBackfill?: boolean;
  unlockTime?: string;
  secondsUntilUnlock?: number;
}

export interface PieceInspectionInfo {
  status: 'PENDING' | 'PASSED' | 'FAILED' | 'LOCKED' | 'NOT_STARTED' | 'MISSED' | string;
  isFailed?: boolean;
  logId?: string;
  logTime?: string;
  inspectorName?: string;
  actualQty?: number;
  passedQty?: number;
  rejectedQty?: number;
  reworkQty?: number;
  scrapQty?: number;
}

export interface CompletionProgress {
  operationId: string;
  operationName: string;
  plannedQty: number;
  totalPassedQty: number;
  totalActualQty: number;
  readyForCompletion: boolean;
  inspectionIntervalHours?: number;
  intervalHours?: number;
  defaultShiftHours?: number;
  maxSlots?: number;
  totalLoggedSlots?: number;
  isLocked?: boolean;
  unlockTime?: string | null;
  secondsUntilUnlock?: number;
  isOverdue?: boolean;
  missedIntervalCount?: number;
  lastInspectionTime?: string | null;
  lastInspectorName?: string | null;
  lastInspectorId?: string | null;
  firstInspectorName?: string | null;
  firstInspectorId?: string | null;
  shiftName?: string | null;
  shiftId?: string | null;
  slots?: HourlyInspectionSlot[];
  firstPiece?: PieceInspectionInfo;
  lastPiece?: PieceInspectionInfo;
}

export interface PqcMeasurement {
  questionId: string;
  parameterName: string;
  expectedAnswer?: string;
  minValue?: number;
  maxValue?: number;
  unit?: string;
  actualValue?: any;
  checkingMethod?: string;
  showInPdir?: boolean;
}

export interface PqcBatchLog {
  logId: string;
  logTime: string;
  inspectorName: string;
  inspectedQty: number;
  passedQty: number;
  rejectedQty: number;
  reworkQty: number;
  scrapQty: number;
  remarks?: string;
  shiftName?: string;
  machineName?: string;
  incidentType?: string;
  incidentDurationMins?: number;
  incidentRemarks?: string;
  measurements: PqcMeasurement[];
}

export interface QualityReportOperation {
  operationId: string;
  operationName: string;
  operationCode?: string;
  operationStatus?: string;
  sequenceOrder: number;
  machineId?: string;
  machineName?: string;
  machineCode?: string;
  allocatedQuantity?: number;
  batches: PqcBatchLog[];
  configuredParameters?: PqcMeasurement[];
}

export interface ApprovalDto {
  shiftId: string;
  inspectionDate: string;
  inspectorName: string;
  signature: string;
  approvedAt: string;
  qualityRemark?: string;
  additionalNote?: string;
  approverDesignation?: string;
}

export interface QualityReportDto {
  poId: string;
  poNumber: string;
  customerName: string;
  gaugeId: string;
  serialNumber: string;
  partName: string;
  targetQuantity: number;
  reportType: string;
  generatedAt: string;
  customerLogo?: string;
  docNo?: string;
  revNo?: string;
  issueDate?: string;
  inspectionIntervalHours?: number;
  defaultShiftHours?: number;
  gaugeStatus?: string;
  isInspectionCompleted?: boolean;
  totalOperations?: number;
  completedOperations?: number;
  approvals: ApprovalDto[];
  operations: QualityReportOperation[];
}
