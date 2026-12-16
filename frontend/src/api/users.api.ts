import api from '@/lib/axios';
import type { ApiResponse } from '@/types/api.types';
import type { User, UserRole } from '@/types/domain.types';
import type { UserInfo } from '@/types/auth.types';

export interface CreateUserPayload {
  fullName: string;
  username: string;
  password: string;
  role: UserRole;
  email?: string;
  phone?: string;
  department?: string;
  employeeCode?: string;
  nfcUid?: string;
  authorityPin?: string;
  canManageUsers?: boolean;
  isCalibrationWorker?: boolean;
  useDefaultSidebar?: boolean;
  allowedSidebarPaths?: string[];
}

export interface UpdateUserPayload {
  fullName?: string;
  email?: string;
  phone?: string;
  department?: string;
  employeeCode?: string;
  role?: UserRole;
  isActive?: boolean;
  canManageUsers?: boolean;
  isCalibrationWorker?: boolean;
  useDefaultSidebar?: boolean;
  allowedSidebarPaths?: string[];
}

export const getCurrentUserApi = async () => {
  const res = await api.get<ApiResponse<UserInfo>>('/users/me');
  return res.data;
};

export const getWorkers = async () => {
  const res = await api.get<ApiResponse<User[]>>('/users/workers');
  return res.data;
};

export const getUsersApi = async () => {
  const res = await api.get<ApiResponse<User[]>>('/users');
  return res.data;
};

export const createUserApi = async (data: CreateUserPayload) => {
  const res = await api.post<ApiResponse<User>>('/users', data);
  return res.data;
};

export const updateUserApi = async (userId: string, data: UpdateUserPayload) => {
  const res = await api.put<ApiResponse<User>>(`/users/${userId}`, data);
  return res.data;
};

export const updateUserSidebarAccessApi = async (
  userId: string,
  allowedSidebarPaths: string[],
  useDefaultSidebar: boolean
) => {
  const res = await api.patch<ApiResponse<User>>(`/users/${userId}/sidebar-access`, {
    allowedSidebarPaths,
    useDefaultSidebar,
  });
  return res.data;
};

export const toggleUserPermissionApi = async (userId: string, canManage: boolean) => {
  const res = await api.patch<ApiResponse<User>>(`/users/${userId}/permissions?canManage=${canManage}`);
  return res.data;
};

export const toggleCalibrationWorkerApi = async (userId: string, isCalibration: boolean) => {
  const res = await api.patch<ApiResponse<User>>(`/users/${userId}/calibration-worker?isCalibration=${isCalibration}`);
  return res.data;
};

export const updateUserSignatureApi = async (userId: string, signatureUrl: string) => {
  const res = await api.patch<ApiResponse<User>>(`/users/${userId}/signature`, { signatureUrl });
  return res.data;
};
