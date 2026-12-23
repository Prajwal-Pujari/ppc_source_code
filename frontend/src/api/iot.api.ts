import api from '@/lib/axios';
import type { ApiResponse } from '@/types/api.types';

export type IotAlarmMode = 'VOICE_WITH_FALLBACK' | 'SIREN_ONLY' | 'ALTERNATE_SIREN_VOICE';

export interface IotSettings {
  id?: string;
  enabled: boolean;
  deviceIp: string;
  soundFile: string;
  alarmMode: IotAlarmMode;
  autoTriggerOnNc: boolean;
  repeatIntervalSeconds: number;
  voiceMessageTemplate: string;
  chimeOnNcClear: boolean;
  updatedAt?: string;
}

export interface IotPingStatus {
  online: boolean;
  host?: string;
  status?: string;
  ip?: string;
  bluetoothConnected?: boolean;
  freeHeap?: number;
  error?: string;
}

export interface IotRuntimeStatus {
  enabled: boolean;
  autoTriggerOnNc: boolean;
  deviceIp: string;
  alarmMode: IotAlarmMode;
  repeatIntervalSeconds: number;
  hasActiveNc: boolean;
  ringing: boolean;
  silenced: boolean;
  activeNcId?: string | null;
  activeNcCode?: string | null;
  activePartId?: string | null;
  activeDefect?: string | null;
  activeSpokenPhrase?: string | null;
  repeatCount: number;
  lastFiredAt?: string | null;
  lastAction?: string | null;
  lastError?: string | null;
}

export const triggerIotDevice = async (ipAddress: string, sound?: string) => {
  const res = await api.post<ApiResponse<void>>('/iot/trigger', { ipAddress, sound });
  return res.data;
};

export const speakToIotDevice = async (ipAddress: string, text: string) => {
  const res = await api.post<ApiResponse<void>>('/iot/speak', { ipAddress, text });
  return res.data;
};

export const chimeIotDevice = async (ipAddress: string) => {
  const res = await api.post<ApiResponse<void>>('/iot/chime', { ipAddress });
  return res.data;
};

export const pingIotDevice = async (ipAddress?: string) => {
  const res = await api.get<ApiResponse<IotPingStatus>>('/iot/ping', {
    params: ipAddress ? { ipAddress } : undefined,
  });
  return res.data;
};

export const getIotSettings = async () => {
  const res = await api.get<ApiResponse<IotSettings>>('/iot/settings');
  return res.data;
};

export const saveIotSettings = async (payload: Partial<IotSettings>) => {
  const res = await api.put<ApiResponse<IotSettings>>('/iot/settings', payload);
  return res.data;
};

export const getIotRuntimeStatus = async () => {
  const res = await api.get<ApiResponse<IotRuntimeStatus>>('/iot/status');
  return res.data;
};

export const silenceIotAlarm = async () => {
  const res = await api.post<ApiResponse<IotRuntimeStatus>>('/iot/silence');
  return res.data;
};

export const resumeIotAlarm = async () => {
  const res = await api.post<ApiResponse<IotRuntimeStatus>>('/iot/resume');
  return res.data;
};
