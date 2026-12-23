import api from '@/lib/axios';
import type { ApiResponse } from '@/types/api.types';

export type IotAlarmMode = 'VOICE_WITH_FALLBACK' | 'SIREN_ONLY' | 'ALTERNATE_SIREN_VOICE';

export interface IotSettings {
  id?: string;
  enabled: boolean;
  deviceIp: string;
  udpPort: number;
  volumePercent: number;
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
  udpPort?: number;
  mode?: string;
  outputPin?: string;
  volumePercent?: number;
  error?: string;
}

export interface IotRuntimeStatus {
  enabled: boolean;
  autoTriggerOnNc: boolean;
  deviceIp: string;
  udpPort: number;
  volumePercent: number;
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

export const triggerIotDevice = async (ipAddress: string, sound?: string, udpPort?: number) => {
  const res = await api.post<ApiResponse<void>>('/iot/trigger', { ipAddress, sound, udpPort });
  return res.data;
};

export const speakToIotDevice = async (ipAddress: string, text: string, udpPort?: number) => {
  const res = await api.post<ApiResponse<void>>('/iot/speak', { ipAddress, text, udpPort });
  return res.data;
};

export const chimeIotDevice = async (ipAddress: string, udpPort?: number) => {
  const res = await api.post<ApiResponse<void>>('/iot/chime', { ipAddress, udpPort });
  return res.data;
};

export const setIotDeviceVolume = async (ipAddress: string, volumePercent: number) => {
  const res = await api.post<ApiResponse<{ volumePercent: number; ipAddress: string }>>('/iot/volume', {
    ipAddress,
    volumePercent,
  });
  return res.data;
};

export const stopIotAudio = async () => {
  const res = await api.post<ApiResponse<void>>('/iot/stop');
  return res.data;
};

export const pingIotDevice = async (ipAddress?: string, udpPort?: number) => {
  const res = await api.get<ApiResponse<IotPingStatus>>('/iot/ping', {
    params: {
      ...(ipAddress ? { ipAddress } : {}),
      ...(udpPort ? { udpPort } : {}),
    },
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
