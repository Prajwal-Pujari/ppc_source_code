import api from '@/lib/axios';
import type { ApiResponse } from '@/types/api.types';
import type { AuthResponse } from '@/types/auth.types';

export const loginApi = async (username: string, password: string) => {
  const res = await api.post<ApiResponse<AuthResponse>>('/auth/login', { username, password });
  return res.data;
};

export const badgeLoginApi = async (nfcUid: string, stationName = 'STATION-1') => {
  const res = await api.post<ApiResponse<AuthResponse>>('/auth/badge-login', { nfcUid, stationName });
  return res.data;
};

export interface BadgeToggleResponse {
  action: 'TAPPED_IN' | 'HANDOVER_LOGIN' | 'TAPPED_OUT' | 'DEBOUNCED';
  cameraAction: 'START' | 'STOP' | 'KEEP';
  operatorName?: string;
  previousOperator?: string | null;
  durationMins?: number;
  shiftName?: string;
  auth?: AuthResponse;
}

export const badgeToggleApi = async (nfcUid: string, stationName = 'STATION-1') => {
  const res = await api.post<ApiResponse<BadgeToggleResponse>>('/auth/badge-toggle', { nfcUid, stationName });
  return res.data;
};

export const refreshTokenApi = async (refreshToken: string) => {
  const res = await api.post<ApiResponse<AuthResponse>>('/auth/refresh', { refreshToken });
  return res.data;
};

export const logoutApi = async (refreshToken?: string) => {
  await api.post('/auth/logout', { refreshToken });
};

export interface SetupStatusResponse {
  setupCompleted: boolean;
  companyName: string;
  plantName: string;
  plantAddress: string;
  contactEmail: string;
  contactPhone: string;
  qmsDocNo: string;
  logoBase64: string;
  completedAt?: string | null;
  completedBy?: string | null;
}

export interface SetupEmployeeInput {
  fullName: string;
  username: string;
  email: string;
  role: 'SUPERVISOR' | 'QUALITY_INSPECTOR' | 'WORKER' | 'VIEWER' | 'ADMIN';
  password: string;
  nfcUid?: string;
  authorityPin?: string;
  employeeCode?: string;
}

export interface SetupCompletePayload {
  customer: {
    companyName: string;
    plantName?: string;
    plantAddress?: string;
    contactEmail?: string;
    contactPhone?: string;
    qmsDocNo?: string;
    logoBase64?: string;
  };
  admin: {
    fullName: string;
    username: string;
    email: string;
    phone?: string;
    password: string;
    authorityPin?: string;
    nfcUid?: string;
  };
  employees: SetupEmployeeInput[];
}

export const getSetupStatusApi = async () => {
  const res = await api.get<ApiResponse<SetupStatusResponse>>('/auth/setup/status');
  return res.data;
};

export const completeSetupApi = async (payload: SetupCompletePayload) => {
  const res = await api.post<ApiResponse<{
    setupCompleted: boolean;
    companyName: string;
    plantName?: string;
    adminUsername: string;
    adminEmail: string;
    employeesCreated: number;
  }>>('/auth/setup/complete', payload);
  return res.data;
};
