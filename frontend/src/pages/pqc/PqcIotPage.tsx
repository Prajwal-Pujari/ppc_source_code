import { useState, useEffect, useCallback } from 'react';
import {
  Wifi,
  Volume2,
  VolumeX,
  Loader2,
  ServerCog,
  Router,
  Mic,
  Bell,
  BellRing,
  Save,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Radio,
  ShieldAlert,
  Square,
  Sliders,
} from 'lucide-react';
import {
  triggerIotDevice,
  speakToIotDevice,
  chimeIotDevice,
  setIotDeviceVolume,
  stopIotAudio,
  pingIotDevice,
  getIotSettings,
  saveIotSettings,
  getIotRuntimeStatus,
  silenceIotAlarm,
  resumeIotAlarm,
  type IotAlarmMode,
  type IotPingStatus,
  type IotRuntimeStatus,
} from '@/api/iot.api';
import { useUiStore } from '@/store/uiStore';

export default function PqcIotPage() {
  const setPageTitle = useUiStore((s) => s.setPageTitle);

  // Persisted IoT Settings (PostgreSQL vision_iot_settings)
  const [enabled, setEnabled] = useState(false);
  const [ipAddress, setIpAddress] = useState('192.168.1.100');
  const [udpPort, setUdpPort] = useState(12345);
  const [volumePercent, setVolumePercent] = useState(80);
  const [sound, setSound] = useState('emergency.raw');
  const [alarmMode, setAlarmMode] = useState<IotAlarmMode>('VOICE_WITH_FALLBACK');
  const [autoTriggerOnNc, setAutoTriggerOnNc] = useState(true);
  const [repeatIntervalSeconds, setRepeatIntervalSeconds] = useState(10);
  const [voiceMessageTemplate, setVoiceMessageTemplate] = useState('Attention! Line stop. {defect}');
  const [chimeOnNcClear, setChimeOnNcClear] = useState(true);

  // Manual test controls
  const [textMessage, setTextMessage] = useState('Attention! Line stop. Missing M6 thread detected.');
  const [manualRepeatEnabled, setManualRepeatEnabled] = useState(false);
  const [manualRepeatSeconds, setManualRepeatSeconds] = useState(10);
  const [currentPlayingSound, setCurrentPlayingSound] = useState<string | null>(null);

  // UI & runtime state
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isTriggering, setIsTriggering] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isChiming, setIsChiming] = useState(false);
  const [isPinging, setIsPinging] = useState(false);
  const [isSettingVolume, setIsSettingVolume] = useState(false);
  const [isTogglingSilence, setIsTogglingSilence] = useState(false);
  const [lastTriggerTime, setLastTriggerTime] = useState<string | null>(null);

  const [pingStatus, setPingStatus] = useState<IotPingStatus | null>(null);
  const [runtimeStatus, setRuntimeStatus] = useState<IotRuntimeStatus | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const showNotice = useCallback((type: 'success' | 'error', text: string) => {
    setNotice({ type, text });
  }, []);

  useEffect(() => {
    setPageTitle('IoT Devices');
  }, [setPageTitle]);

  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(t);
  }, [notice]);

  const loadSettingsAndStatus = useCallback(async () => {
    setLoadingSettings(true);
    try {
      const [settingsRes, statusRes] = await Promise.all([
        getIotSettings(),
        getIotRuntimeStatus(),
      ]);
      if (settingsRes.success && settingsRes.data) {
        const d = settingsRes.data;
        setEnabled(Boolean(d.enabled));
        setIpAddress(d.deviceIp || '192.168.1.100');
        setUdpPort(d.udpPort || 12345);
        setVolumePercent(d.volumePercent ?? 80);
        setSound(d.soundFile || 'emergency.raw');
        setAlarmMode(d.alarmMode || 'VOICE_WITH_FALLBACK');
        setAutoTriggerOnNc(d.autoTriggerOnNc !== false);
        setRepeatIntervalSeconds(d.repeatIntervalSeconds || 10);
        setVoiceMessageTemplate(d.voiceMessageTemplate || 'Attention! Line stop. {defect}');
        setChimeOnNcClear(d.chimeOnNcClear !== false);
      }
      if (statusRes.success && statusRes.data) {
        setRuntimeStatus(statusRes.data);
      }
    } catch (err: any) {
      showNotice('error', err?.response?.data?.message || 'Failed to load IoT settings');
    } finally {
      setLoadingSettings(false);
    }
  }, [showNotice]);

  useEffect(() => {
    void loadSettingsAndStatus();
  }, [loadSettingsAndStatus]);

  // Poll live backend NC alarm runtime status every 3s
  useEffect(() => {
    const timer = setInterval(async () => {
      try {
        const res = await getIotRuntimeStatus();
        if (res.success && res.data) {
          setRuntimeStatus(res.data);
        }
      } catch {
        // silent background poll
      }
    }, 3000);
    return () => clearInterval(timer);
  }, []);

  // Optional browser-side test repeat loop
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (manualRepeatEnabled && currentPlayingSound && manualRepeatSeconds >= 5) {
      interval = setInterval(async () => {
        try {
          if (currentPlayingSound === 'tts.raw') {
            await speakToIotDevice(ipAddress, textMessage, udpPort);
          } else {
            await triggerIotDevice(ipAddress, currentPlayingSound, udpPort);
          }
          setLastTriggerTime(new Date().toLocaleTimeString() + ' (Manual Repeat)');
        } catch {
          // ignore transient repeat failure
        }
      }, manualRepeatSeconds * 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [manualRepeatEnabled, manualRepeatSeconds, currentPlayingSound, ipAddress, udpPort, textMessage]);

  const handleSaveSettings = async () => {
    if (!ipAddress.trim()) {
      showNotice('error', 'Please enter an ESP32 IP address.');
      return;
    }
    setIsSaving(true);
    try {
      const res = await saveIotSettings({
        enabled,
        deviceIp: ipAddress.trim(),
        udpPort: Math.max(1, Math.min(65535, Number(udpPort) || 12345)),
        volumePercent: Math.max(0, Math.min(100, Number(volumePercent) || 80)),
        soundFile: sound,
        alarmMode,
        autoTriggerOnNc,
        repeatIntervalSeconds: Math.max(5, Math.min(300, Number(repeatIntervalSeconds) || 10)),
        voiceMessageTemplate: voiceMessageTemplate.trim() || 'Attention! Line stop. {defect}',
        chimeOnNcClear,
      });
      if (res.success && res.data) {
        setIpAddress(res.data.deviceIp);
        setUdpPort(res.data.udpPort);
        setVolumePercent(res.data.volumePercent);
        setRepeatIntervalSeconds(res.data.repeatIntervalSeconds);
      }
      const statusRes = await getIotRuntimeStatus();
      if (statusRes.success && statusRes.data) {
        setRuntimeStatus(statusRes.data);
      }
      showNotice(
        'success',
        enabled && autoTriggerOnNc
          ? 'IoT NC alarm settings saved & ARMED. Server will stream alerts to ESP32 until NC closure.'
          : 'IoT device settings saved.'
      );
    } catch (err: any) {
      showNotice('error', err?.response?.data?.message || 'Failed to save IoT settings');
    } finally {
      setIsSaving(false);
    }
  };

  const handlePing = async () => {
    if (!ipAddress.trim()) {
      showNotice('error', 'Please enter an IP address first.');
      return;
    }
    setIsPinging(true);
    try {
      const res = await pingIotDevice(ipAddress.trim(), udpPort);
      if (res.success && res.data) {
        setPingStatus(res.data);
        if (res.data.online) {
          if (typeof res.data.volumePercent === 'number') {
            setVolumePercent(res.data.volumePercent);
          }
          showNotice(
            'success',
            `ESP32 Wi-Fi DAC online at ${res.data.host || ipAddress.trim()} · UDP ${res.data.udpPort || udpPort} · Volume ${
              res.data.volumePercent ?? volumePercent
            }%`
          );
        } else {
          showNotice('error', res.data.error || `ESP32 at ${ipAddress.trim()} did not respond.`);
        }
      }
    } catch (err: any) {
      setPingStatus({ online: false, error: 'Ping failed' });
      showNotice('error', err?.response?.data?.message || 'Could not reach ESP32 device');
    } finally {
      setIsPinging(false);
    }
  };

  const handleApplyLiveVolume = async (nextVol: number) => {
    setVolumePercent(nextVol);
    if (!ipAddress.trim()) return;
    setIsSettingVolume(true);
    try {
      const res = await setIotDeviceVolume(ipAddress.trim(), nextVol);
      if (res.success && res.data) {
        setVolumePercent(res.data.volumePercent);
        setPingStatus((prev) => (prev ? { ...prev, volumePercent: res.data.volumePercent } : prev));
      }
    } catch {
      // ignore if ESP32 temporarily offline while dragging
    } finally {
      setIsSettingVolume(false);
    }
  };

  const handleTrigger = async () => {
    if (!ipAddress.trim()) {
      showNotice('error', 'Please enter an IP address');
      return;
    }
    setIsTriggering(true);
    try {
      await triggerIotDevice(ipAddress.trim(), sound, udpPort);
      setCurrentPlayingSound(sound);
      setLastTriggerTime(new Date().toLocaleTimeString());
      showNotice('success', `Alarm streamed over UDP ${udpPort} to ESP32 speaker.`);
    } catch (err: any) {
      showNotice('error', err?.response?.data?.message || 'Failed to stream alarm to ESP32');
    } finally {
      setIsTriggering(false);
    }
  };

  const handleChime = async () => {
    if (!ipAddress.trim()) {
      showNotice('error', 'Please enter an IP address');
      return;
    }
    setIsChiming(true);
    try {
      await chimeIotDevice(ipAddress.trim(), udpPort);
      setLastTriggerTime(new Date().toLocaleTimeString() + ' (Chime)');
      showNotice('success', 'Confirmation chime streamed to ESP32 speaker.');
    } catch (err: any) {
      showNotice('error', err?.response?.data?.message || 'Failed to send chime');
    } finally {
      setIsChiming(false);
    }
  };

  const handleSpeak = async () => {
    if (!ipAddress.trim()) {
      showNotice('error', 'Please enter an IP address');
      return;
    }
    if (!textMessage.trim()) {
      showNotice('error', 'Please enter a message to speak');
      return;
    }
    setIsSpeaking(true);
    try {
      await speakToIotDevice(ipAddress.trim(), textMessage.trim(), udpPort);
      setCurrentPlayingSound('tts.raw');
      setLastTriggerTime(new Date().toLocaleTimeString() + ' (Voice)');
      showNotice('success', 'Uncompressed 44.1 kHz voice streamed to ESP32.');
    } catch (err: any) {
      showNotice('error', err?.response?.data?.message || 'Failed to send voice message');
    } finally {
      setIsSpeaking(false);
    }
  };

  const handleStopAudio = async () => {
    setManualRepeatEnabled(false);
    try {
      await stopIotAudio();
      showNotice('success', 'Stopped active audio stream.');
    } catch {
      // ignore
    }
  };

  const handleToggleSilence = async () => {
    setIsTogglingSilence(true);
    try {
      const res = runtimeStatus?.silenced ? await resumeIotAlarm() : await silenceIotAlarm();
      if (res.success && res.data) {
        setRuntimeStatus(res.data);
      }
      showNotice(
        'success',
        runtimeStatus?.silenced ? 'Active NC alarm resumed.' : 'Alarm muted for this NC (NC remains LOCKED until cleared).'
      );
    } catch (err: any) {
      showNotice('error', err?.response?.data?.message || 'Failed to update alarm state');
    } finally {
      setIsTogglingSilence(false);
    }
  };

  const previewPhrase = (voiceMessageTemplate || 'Attention! Line stop. {defect}').replace(
    '{defect}',
    'Missing M6 thread and micro hole.'
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, width: '100%', maxWidth: 1560, margin: '0 auto' }}>
      {/* Header Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}>
        <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
          <div
            style={{
              width: 46,
              height: 46,
              borderRadius: 12,
              background: 'linear-gradient(135deg, #2B2A29 0%, #4D2B28 100%)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              boxShadow: '0 4px 12px rgba(48, 49, 47, 0.16)',
            }}
          >
            <Router size={22} color="#FAF8F5" />
          </div>
          <div>
            <h2 style={{ fontSize: 20, fontWeight: 700, color: 'var(--charcoal)', margin: 0 }}>
              IoT Device Management
            </h2>
            <p style={{ fontSize: 12, color: 'var(--ash)', margin: '3px 0 0' }}>
              ESP32 Wi-Fi DAC Speaker (GPIO25 · UDP {udpPort}) &amp; automated Vision NC line-stop alarm until Supervisor closure.
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span
            className="badge"
            style={{
              backgroundColor:
                enabled && autoTriggerOnNc ? 'rgba(16, 185, 129, 0.12)' : 'rgba(107, 114, 128, 0.12)',
              color: enabled && autoTriggerOnNc ? '#059669' : 'var(--slate)',
              padding: '6px 12px',
              fontSize: 11,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Radio size={13} />
            {enabled && autoTriggerOnNc ? 'NC Auto-Alarm Armed' : 'NC Auto-Alarm Standby'}
          </span>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handlePing}
            disabled={isPinging}
            style={{ minHeight: 36, fontSize: 12, display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            {isPinging ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            Check ESP32
          </button>
        </div>
      </div>

      {/* Inline Notification */}
      {notice && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 10,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
            fontSize: 13,
            fontWeight: 500,
            background: notice.type === 'success' ? 'rgba(16, 185, 129, 0.1)' : 'rgba(225, 29, 72, 0.1)',
            border: `1px solid ${notice.type === 'success' ? 'rgba(16, 185, 129, 0.3)' : 'rgba(225, 29, 72, 0.3)'}`,
            color: notice.type === 'success' ? '#047857' : '#BE123C',
          }}
        >
          {notice.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Live Active NC Alarm Status Banner */}
      {runtimeStatus?.hasActiveNc && (
        <div
          style={{
            padding: '16px 20px',
            borderRadius: 12,
            background: runtimeStatus.silenced
              ? 'rgba(180, 83, 9, 0.08)'
              : 'linear-gradient(135deg, rgba(225, 29, 72, 0.12) 0%, rgba(139, 58, 58, 0.14) 100%)',
            border: `1.5px solid ${runtimeStatus.silenced ? 'rgba(180, 83, 9, 0.35)' : 'rgba(225, 29, 72, 0.45)'}`,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 14,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, minWidth: 0, flex: 1 }}>
            <div
              style={{
                width: 40,
                height: 40,
                borderRadius: 10,
                background: runtimeStatus.silenced ? '#B45309' : '#E11D48',
                color: '#FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              {runtimeStatus.silenced ? <VolumeX size={20} /> : <BellRing size={20} />}
            </div>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  fontSize: 14,
                  fontWeight: 700,
                  color: runtimeStatus.silenced ? '#92400E' : '#9F1239',
                }}
              >
                {runtimeStatus.ringing
                  ? `ACTIVE NC ALARM RINGING — ${runtimeStatus.activeNcCode}`
                  : runtimeStatus.silenced
                    ? `ACTIVE NC ALARM MUTED — ${runtimeStatus.activeNcCode}`
                    : `ACTIVE NC LOCKED (IoT Disabled) — ${runtimeStatus.activeNcCode}`}
              </div>
              <div style={{ fontSize: 12, color: 'var(--charcoal)', marginTop: 3 }}>
                <strong>Defect:</strong> {runtimeStatus.activeDefect || 'Missing Feature'} ·{' '}
                <strong>Part:</strong> <span className="font-mono">{runtimeStatus.activePartId || '—'}</span>
              </div>
              <div style={{ fontSize: 11, color: 'var(--slate)', marginTop: 4 }}>
                Repeats fired: <strong>{runtimeStatus.repeatCount}</strong> (every {runtimeStatus.repeatIntervalSeconds}s until NC closure)
                {runtimeStatus.lastAction ? ` · ${runtimeStatus.lastAction}` : ''}
                {runtimeStatus.lastError ? ` · Error: ${runtimeStatus.lastError}` : ''}
              </div>
            </div>
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={handleToggleSilence}
            disabled={isTogglingSilence}
            style={{
              minHeight: 36,
              fontSize: 12,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              borderColor: runtimeStatus.silenced ? '#B45309' : '#E11D48',
              color: runtimeStatus.silenced ? '#92400E' : '#BE123C',
            }}
          >
            {isTogglingSilence ? (
              <Loader2 size={14} className="animate-spin" />
            ) : runtimeStatus.silenced ? (
              <Volume2 size={14} />
            ) : (
              <VolumeX size={14} />
            )}
            {runtimeStatus.silenced ? 'Resume Alarm' : 'Mute Current NC'}
          </button>
        </div>
      )}

      {loadingSettings ? (
        <div className="card" style={{ padding: 48, textAlign: 'center', color: 'var(--ash)' }}>
          <Loader2 size={24} className="animate-spin" style={{ margin: '0 auto 10px' }} />
          <div style={{ fontSize: 13 }}>Loading IoT device configuration...</div>
        </div>
      ) : (
        <div
          className="iot-main-grid"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))',
            gap: 20,
            alignItems: 'start',
            width: '100%',
          }}
        >
          {/* Left Card: ESP32 Wi-Fi DAC Config & Automated NC Alarm Loop */}
          <div className="card" style={{ padding: 24, minWidth: 0 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <ShieldAlert size={18} color="var(--copper-bronze)" />
                <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                  Automated NC Line-Stop Alarm
                </h3>
              </div>
              {pingStatus ? (
                <span
                  className="badge"
                  style={{
                    backgroundColor: pingStatus.online
                      ? 'rgba(16, 185, 129, 0.12)'
                      : 'rgba(225, 29, 72, 0.1)',
                    color: pingStatus.online ? '#059669' : '#BE123C',
                    fontSize: 11,
                  }}
                >
                  {pingStatus.online ? 'ESP32 Online' : 'Unreachable'}
                </span>
              ) : (
                <span
                  className="badge"
                  style={{
                    backgroundColor: 'rgba(105, 64, 60, 0.08)',
                    color: 'var(--copper-bronze)',
                    fontSize: 11,
                  }}
                >
                  Wi-Fi DAC · GPIO25
                </span>
              )}
            </div>

            {pingStatus?.online && (
              <div
                style={{
                  marginBottom: 18,
                  padding: '10px 12px',
                  borderRadius: 8,
                  background: 'rgba(16, 185, 129, 0.07)',
                  border: '1px solid rgba(16, 185, 129, 0.22)',
                  fontSize: 12,
                  color: '#065F46',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 8,
                }}
              >
                <span>
                  Output: <strong>{pingStatus.outputPin || 'GPIO25 (DAC1)'}</strong> · Volume:{' '}
                  <strong>{pingStatus.volumePercent ?? volumePercent}%</strong>
                </span>
                <span className="font-mono" style={{ fontSize: 11 }}>
                  {pingStatus.ip || pingStatus.host}:{pingStatus.udpPort || udpPort} UDP
                </span>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* Master Enable + Auto Trigger Checkboxes */}
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 10,
                  background: 'var(--bone-white)',
                  border: '1px solid var(--silk)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    gap: 12,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--charcoal)' }}>
                      Enable ESP32 IoT Alarm
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ash)' }}>
                      Server streams 44.1 kHz PCM over LAN UDP (runs 24/7 even with browser closed)
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={enabled}
                    onChange={(e) => setEnabled(e.target.checked)}
                    style={{ width: 18, height: 18, accentColor: 'var(--copper-bronze)', cursor: 'pointer' }}
                  />
                </label>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    gap: 12,
                    borderTop: '1px solid var(--silk)',
                    paddingTop: 10,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                      Auto-Ring on Missing Hole / Missing Thread NC
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ash)' }}>
                      Keeps repeating alert until Supervisor / Admin closes the NC lock
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={autoTriggerOnNc}
                    onChange={(e) => setAutoTriggerOnNc(e.target.checked)}
                    style={{ width: 18, height: 18, accentColor: 'var(--copper-bronze)', cursor: 'pointer' }}
                  />
                </label>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    cursor: 'pointer',
                    gap: 12,
                    borderTop: '1px solid var(--silk)',
                    paddingTop: 10,
                  }}
                >
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                      Play All-Clear Chime on NC Closure
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--ash)' }}>
                      Stops alarm within 12 ms and plays a short confirmation chime when cleared
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={chimeOnNcClear}
                    onChange={(e) => setChimeOnNcClear(e.target.checked)}
                    style={{ width: 18, height: 18, accentColor: 'var(--copper-bronze)', cursor: 'pointer' }}
                  />
                </label>
              </div>

              {/* Device IP Address + UDP Port */}
              <div className="iot-split-row" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 128px', gap: 12 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                    ESP32 IP Address
                  </label>
                  <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                    <Wifi size={15} color="var(--slate)" style={{ position: 'absolute', left: 12 }} />
                    <input
                      type="text"
                      value={ipAddress}
                      onChange={(e) => setIpAddress(e.target.value)}
                      className="input"
                      style={{ minHeight: 38, fontSize: 14, paddingLeft: 36, width: '100%' }}
                      placeholder="e.g. 192.168.1.105"
                    />
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                    UDP Port
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={65535}
                    value={udpPort}
                    onChange={(e) => setUdpPort(Number(e.target.value))}
                    className="input font-mono"
                    style={{ minHeight: 38, fontSize: 14, width: '100%' }}
                  />
                </div>
              </div>

              {/* Live ESP32 Volume Slider (/vol?v=N) */}
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 10,
                  background: 'var(--bone-white)',
                  border: '1px solid var(--silk)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label
                    style={{
                      fontSize: 13,
                      fontWeight: 500,
                      color: 'var(--charcoal)',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                    }}
                  >
                    <Sliders size={14} color="var(--copper-bronze)" />
                    Speaker Volume (ESP32 Live)
                  </label>
                  <span className="font-mono" style={{ fontSize: 13, fontWeight: 700, color: 'var(--copper-bronze)' }}>
                    {volumePercent}% {isSettingVolume ? '· syncing...' : ''}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={volumePercent}
                  onChange={(e) => setVolumePercent(Number(e.target.value))}
                  onMouseUp={(e) => void handleApplyLiveVolume(Number((e.target as HTMLInputElement).value))}
                  onTouchEnd={(e) => void handleApplyLiveVolume(Number((e.target as HTMLInputElement).value))}
                  style={{ width: '100%', accentColor: 'var(--copper-bronze)', cursor: 'pointer' }}
                />
              </div>

              {/* Alarm Mode & Repeat Interval */}
              <div className="iot-split-row" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 144px', gap: 12 }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                    NC Alarm Mode
                  </label>
                  <select
                    value={alarmMode}
                    onChange={(e) => setAlarmMode(e.target.value as IotAlarmMode)}
                    className="input"
                    style={{ height: 38, fontSize: 13 }}
                  >
                    <option value="VOICE_WITH_FALLBACK">Voice Defect + Siren Fallback</option>
                    <option value="ALTERNATE_SIREN_VOICE">Alternate Siren &amp; Voice</option>
                    <option value="SIREN_ONLY">Emergency Siren Only (100% Offline)</option>
                  </select>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                    Repeat Every
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      type="number"
                      min={5}
                      max={300}
                      value={repeatIntervalSeconds}
                      onChange={(e) => setRepeatIntervalSeconds(Number(e.target.value))}
                      className="input"
                      style={{ height: 38, fontSize: 14, width: '100%' }}
                    />
                    <span style={{ fontSize: 12, color: 'var(--ash)', flexShrink: 0 }}>sec</span>
                  </div>
                </div>
              </div>

              {/* Built-in Alarm Sound Profile */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                  Alarm Tone (Siren / Offline Fallback)
                </label>
                <select
                  value={sound}
                  onChange={(e) => setSound(e.target.value)}
                  className="input"
                  style={{ height: 38, fontSize: 13 }}
                >
                  <option value="emergency.raw">Emergency Sweep Siren (emergency.raw)</option>
                  <option value="finish_him.raw">Urgent Shop-Floor Quad Buzzer (finish_him.raw)</option>
                </select>
              </div>

              {/* Voice Announcement Template */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                  NC Voice Template
                </label>
                <input
                  type="text"
                  value={voiceMessageTemplate}
                  onChange={(e) => setVoiceMessageTemplate(e.target.value)}
                  className="input"
                  style={{ minHeight: 38, fontSize: 13 }}
                  placeholder="Attention! Line stop. {defect}"
                />
                <p style={{ fontSize: 11, color: 'var(--ash)', margin: 0 }}>
                  Preview: <strong style={{ color: 'var(--charcoal)' }}>&ldquo;{previewPhrase}&rdquo;</strong>
                </p>
              </div>

              {/* Save Settings Button */}
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleSaveSettings}
                disabled={isSaving}
                style={{
                  width: '100%',
                  minHeight: 42,
                  display: 'flex',
                  justifyContent: 'center',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 14,
                  fontWeight: 600,
                }}
              >
                {isSaving ? <Loader2 size={17} className="animate-spin" /> : <Save size={17} />}
                {isSaving ? 'Saving Settings...' : 'Save IoT Alarm Settings'}
              </button>
            </div>
          </div>

          {/* Right Column: Manual ESP32 Tester + Hardware Notes */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>
            <div className="card" style={{ padding: 24, minWidth: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Volume2 size={18} color="var(--copper-bronze)" />
                  <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                    ESP32 Wi-Fi Speaker — Manual Test
                  </h3>
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={handleStopAudio}
                  style={{ minHeight: 30, fontSize: 11, padding: '0 10px', display: 'inline-flex', alignItems: 'center', gap: 5 }}
                >
                  <Square size={11} /> Stop Audio
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* Trigger Siren & Chime */}
                <div className="iot-split-row" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 10 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={handleTrigger}
                    disabled={isTriggering || isSpeaking || isChiming}
                    style={{
                      minHeight: 40,
                      display: 'flex',
                      justifyContent: 'center',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 13,
                      backgroundColor: '#C81E3A',
                    }}
                  >
                    {isTriggering ? <Loader2 size={16} className="animate-spin" /> : <ServerCog size={16} />}
                    {isTriggering ? 'Streaming Alarm...' : 'Test Pre-recorded Alarm'}
                  </button>

                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={handleChime}
                    disabled={isTriggering || isSpeaking || isChiming}
                    style={{
                      minHeight: 40,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 13,
                      padding: '0 14px',
                    }}
                  >
                    {isChiming ? <Loader2 size={15} className="animate-spin" /> : <Bell size={15} />}
                    Test Chime
                  </button>
                </div>

                {/* Dynamic Voice Message */}
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    borderTop: '1px solid var(--silk)',
                    paddingTop: 16,
                  }}
                >
                  <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                    Dynamic Voice Message
                  </label>
                  <textarea
                    value={textMessage}
                    onChange={(e) => setTextMessage(e.target.value)}
                    className="input"
                    rows={2}
                    style={{ fontSize: 13, resize: 'none' }}
                    placeholder="Type any announcement to stream over Wi-Fi UDP to GPIO25 speaker..."
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={handleSpeak}
                    disabled={isTriggering || isSpeaking || isChiming}
                    style={{
                      width: '100%',
                      minHeight: 40,
                      display: 'flex',
                      justifyContent: 'center',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 13,
                      backgroundColor: '#2B2A29',
                    }}
                  >
                    {isSpeaking ? <Loader2 size={16} className="animate-spin" /> : <Mic size={16} />}
                    {isSpeaking ? 'Streaming Voice...' : 'Send Voice Message'}
                  </button>
                </div>

                {/* Manual Auto-Repeat Test Toggle */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 10,
                    padding: '10px 14px',
                    backgroundColor: 'var(--bone-white)',
                    borderRadius: 8,
                    border: '1px solid var(--silk)',
                  }}
                >
                  <label
                    htmlFor="manual-auto-repeat"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--charcoal)',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={manualRepeatEnabled}
                      onChange={(e) => setManualRepeatEnabled(e.target.checked)}
                      id="manual-auto-repeat"
                      style={{ width: 15, height: 15, accentColor: 'var(--copper-bronze)', cursor: 'pointer' }}
                    />
                    Auto-Repeat Last Test Audio
                  </label>

                  {manualRepeatEnabled && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: 12, color: 'var(--ash)' }}>Every:</span>
                      <input
                        type="number"
                        value={manualRepeatSeconds}
                        onChange={(e) => setManualRepeatSeconds(Number(e.target.value))}
                        className="input"
                        style={{ width: 64, height: 30, fontSize: 13, padding: '0 8px' }}
                        min={5}
                      />
                      <span style={{ fontSize: 12, color: 'var(--ash)' }}>sec</span>
                    </div>
                  )}
                </div>

                {(lastTriggerTime || runtimeStatus?.lastAction) && (
                  <div style={{ fontSize: 11, color: 'var(--slate)', textAlign: 'center' }}>
                    {lastTriggerTime && <div>Last manual test: {lastTriggerTime}</div>}
                    {runtimeStatus?.lastAction && (
                      <div style={{ marginTop: 2 }}>Server alarm log: {runtimeStatus.lastAction}</div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Hardware & Protocol Notes Card */}
            <div className="card" style={{ padding: 20 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <ServerCog size={17} color="var(--copper-bronze)" />
                <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                  ESP32 Wi-Fi DAC Architecture
                </h3>
              </div>

              <ul
                style={{
                  margin: 0,
                  paddingLeft: 18,
                  fontSize: 12,
                  color: 'var(--slate)',
                  lineHeight: 1.65,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                <li>
                  Streams uncompressed <strong>44.1 kHz 16-bit mono PCM</strong> directly over <strong>UDP port {udpPort}</strong> to your ESP32&apos;s built-in <strong>GPIO25 (DAC1)</strong> pin — zero Bluetooth dropouts and no clip-length limit.
                </li>
                <li>
                  When Vision AI locks an NC for a <strong>Missing M6 Thread</strong> or <strong>Missing Micro-Hole</strong>, the alarm repeats every <strong>{repeatIntervalSeconds}s</strong> until a Supervisor or Admin clears the NC (stops within 12 ms upon clearance).
                </li>
                <li>
                  Live volume slider syncs directly with <code>http://&lt;esp32-ip&gt;/vol?v=N</code>.
                </li>
                <li>
                  If plant internet drops, voice alerts automatically fall back to the built-in offline Emergency Siren over LAN.
                </li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
