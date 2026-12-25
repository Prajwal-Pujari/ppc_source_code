import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface UserInfo {
  id: string;
  username: string;
  fullName: string;
  email?: string | null;
  role: string;
  employeeCode: string;
  factoryId: string;
  isCalibrationWorker?: boolean;
  isSuperAdmin?: boolean;
  isDeveloper?: boolean;
  authorityTier?: string;
  allowedSidebarPaths?: string[] | null;
  signatureUrl?: string;
}

interface AuthState {
  user: UserInfo | null;
  accessToken: string | null;
  refreshToken: string | null;
  isAuthenticated: boolean;
  setAuth: (user: UserInfo, accessToken: string, refreshToken: string) => void;
  updateUser: (partial: Partial<UserInfo>) => void;
  clearAuth: () => void;
  updateAccessToken: (token: string) => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      user: null,
      accessToken: null,
      refreshToken: null,
      isAuthenticated: false,
      setAuth: (user, accessToken, refreshToken) =>
        set({ user, accessToken, refreshToken, isAuthenticated: true }),
      updateUser: (partial) =>
        set((state) => ({
          user: state.user ? { ...state.user, ...partial } : null,
        })),
      clearAuth: () =>
        set({ user: null, accessToken: null, refreshToken: null, isAuthenticated: false }),
      updateAccessToken: (token) => set({ accessToken: token }),
    }),
    { name: 'mes-auth' }
  )
);
