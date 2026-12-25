export interface LoginRequest {
  username: string;
  password: string;
}

export interface AuthResponse {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  user: UserInfo;
}

export interface UserInfo {
  id: string;
  username: string;
  fullName: string;
  email?: string | null;
  role: UserRole;
  employeeCode: string;
  factoryId: string;
  calibrationWorker?: boolean;
  isCalibrationWorker?: boolean;
  isSuperAdmin?: boolean;
  superAdmin?: boolean;
  isDeveloper?: boolean;
  developer?: boolean;
  authorityTier?: string;
  allowedSidebarPaths?: string[] | null;
  signatureUrl?: string;
}

export type UserRole = 'ADMIN' | 'SUPERVISOR' | 'WORKER' | 'QUALITY_INSPECTOR' | 'VIEWER';
