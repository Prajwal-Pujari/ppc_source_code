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
  Bluetooth,
  ShieldAlert,
} from 'lucide-react';
import {
  triggerIotDevice,
  speakToIotDevice,
  chimeIotDevice,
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

  // Persisted IoT Settings (saved in PostgreSQL vision_iot_settings)
  const [enabled, setEnabled] = useState(false);
  const [ipAddress, setIpAddress] = useState('192.168.1.100');
  const [sound, setSound] = useState('emergency.raw');
  const [alarmMode, setAlarmMode] = useState<IotAlarmMode>('VOICE_WITH_FALLBACK');
  const [autoTriggerOnNc, setAutoTriggerOnNc] = useState(true);
  const [repeatIntervalSeconds, setRepeatIntervalSeconds] = useState(10);
  const [voiceMessageTemplate, setVoiceMessageTemplate] = useState('Alert! {defect}');
  const [chimeOnNcClear, setChimeOnNcClear] = useState(true);

  // Manual test controls (exact parity with aqs-automation IoT console)
  const [textMessage, setTextMessage] = useState('Alert! Missing thread detected.');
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
        setSound(d.soundFile || 'emergency.raw');
        setAlarmMode(d.alarmMode || 'VOICE_WITH_FALLBACK');
        setAutoTriggerOnNc(d.autoTriggerOnNc !== false);
        setRepeatIntervalSeconds(d.repeatIntervalSeconds || 10);
        setVoiceMessageTemplate(d.voiceMessageTemplate || 'Alert! {defect}');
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

  // Optional browser-side test repeat loop (kept from aqs-automation for manual speaker testing)
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (manualRepeatEnabled && currentPlayingSound && manualRepeatSeconds >= 5) {
      interval = setInterval(async () => {
        try {
          if (currentPlayingSound === 'tts.raw') {
            await speakToIotDevice(ipAddress, textMessage);
          } else {
            await triggerIotDevice(ipAddress, currentPlayingSound);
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
  }, [manualRepeatEnabled, manualRepeatSeconds, currentPlayingSound, ipAddress, textMessage]);

  const handleSaveSettings = async () => {
    if (!ipAddress.trim()) {
      showNotice('error', 'Please enter an ESP32 IP address or hostname.');
      return;
    }
    setIsSaving(true);
    try {
      const res = await saveIotSettings({
        enabled,
        deviceIp: ipAddress.trim(),
        soundFile: sound,
        alarmMode,
        autoTriggerOnNc,
        repeatIntervalSeconds: Math.max(5, Math.min(300, Number(repeatIntervalSeconds) || 10)),
        voiceMessageTemplate: voiceMessageTemplate.trim() || 'Alert! {defect}',
        chimeOnNcClear,
      });
      if (res.success && res.data) {
        setIpAddress(res.data.deviceIp);
        setRepeatIntervalSeconds(res.data.repeatIntervalSeconds);
      }
      const statusRes = await getIotRuntimeStatus();
      if (statusRes.success && statusRes.data) {
        setRuntimeStatus(statusRes.data);
      }
      showNotice(
        'success',
        enabled && autoTriggerOnNc
          ? 'IoT NC alarm settings saved & ARMED. Server will ring the ESP32 until NC closure.'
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
      const res = await pingIotDevice(ipAddress.trim());
      if (res.success && res.data) {
        setPingStatus(res.data);
        if (res.data.online) {
          showNotice(
            'success',
            `ESP32 reachable at ${res.data.host || ipAddress.trim()} · Bluetooth Speaker: ${
              res.data.bluetoothConnected ? 'CONNECTED' : 'SEARCHING'
            }`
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

  const handleTrigger = async () => {
    if (!ipAddress.trim()) {
      showNotice('error', 'Please enter an IP address');
      return;
    }
    setIsTriggering(true);
    try {
      await triggerIotDevice(ipAddress.trim(), sound);
      setCurrentPlayingSound(sound);
      setLastTriggerTime(new Date().toLocaleTimeString());
      showNotice('success', 'Alarm trigger sent to ESP32 speaker.');
    } catch (err: any) {
      showNotice('error', err?.response?.data?.message || 'Failed to trigger device');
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
      await chimeIotDevice(ipAddress.trim());
      setLastTriggerTime(new Date().toLocaleTimeString() + ' (Chime)');
      showNotice('success', 'Confirmation chime played on ESP32 speaker.');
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
      await speakToIotDevice(ipAddress.trim(), textMessage.trim());
      setCurrentPlayingSound('tts.raw');
      setLastTriggerTime(new Date().toLocaleTimeString() + ' (Voice)');
      showNotice('success', 'Voice announcement streamed to ESP32.');
    } catch (err: any) {
      showNotice('error', err?.response?.data?.message || 'Failed to send voice message');
    } finally {
      setIsSpeaking(false);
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

  const previewPhrase = (voiceMessageTemplate || 'Alert! {defect}').replace(
    '{defect}',
    'Missing thread and hole.'
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 1180 }}>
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
              ESP32 Bluetooth Audio Announcer &amp; automated Vision NC line-stop alarm until Supervisor closure.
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
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 380px), 1fr))',
            gap: 20,
            alignItems: 'start',
          }}
        >
          {/* Left Card: ESP32 Device Config & Automated NC Alarm Loop */}
          <div className="card" style={{ padding: 24 }}>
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
                  ESP32 v15.0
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
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Bluetooth size={14} />
                  Speaker:{' '}
                  <strong>{pingStatus.bluetoothConnected ? 'CONNECTED' : 'SEARCHING'}</strong>
                </span>
                <span className="font-mono" style={{ fontSize: 11 }}>
                  {pingStatus.ip || pingStatus.host} · {pingStatus.status || 'ONLINE'}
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
                      Server automatically triggers speaker over LAN (runs 24/7 even with browser closed)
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
                      Sends one short confirmation chime when the NC is cleared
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

              {/* Device IP Address */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                  Device IP Address
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <Wifi size={15} color="var(--slate)" style={{ position: 'absolute', left: 12 }} />
                  <input
                    type="text"
                    value={ipAddress}
                    onChange={(e) => setIpAddress(e.target.value)}
                    className="input"
                    style={{ minHeight: 38, fontSize: 14, paddingLeft: 36, width: '100%' }}
                    placeholder="e.g. 192.168.1.100 or factory-alarm.local"
                  />
                </div>
                <p style={{ fontSize: 11, color: 'var(--ash)', margin: 0 }}>
                  Local LAN IP address of the ESP32 Audio Announcer module on the same network as the server.
                </p>
              </div>

              {/* Alarm Mode & Repeat Interval */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: 12 }}>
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
                    <option value="SIREN_ONLY">Pre-Recorded Siren Only (100% Offline)</option>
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

              {/* Pre-Recorded Sound File */}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label style={{ fontSize: 13, fontWeight: 500, color: 'var(--charcoal)' }}>
                  Sound File (Siren / Fallback)
                </label>
                <select
                  value={sound}
                  onChange={(e) => setSound(e.target.value)}
                  className="input"
                  style={{ height: 38, fontSize: 13 }}
                >
                  <option value="emergency.raw">Emergency Alarm (emergency.raw)</option>
                  <option value="finish_him.raw">Finish Him (finish_him.raw)</option>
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
                  placeholder="Alert! {defect}"
                />
                <p style={{ fontSize: 11, color: 'var(--ash)', margin: 0 }}>
                  Keep short (&lt; 2.5s for ESP32 First-Word Lock buffer). Preview:{' '}
                  <strong style={{ color: 'var(--charcoal)' }}>&ldquo;{previewPhrase}&rdquo;</strong>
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

          {/* Right Column: Manual ESP32 Tester + System Integration Notes */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
            {/* Direct Manual Test Card (Exact controls from client/aqs-automation) */}
            <div className="card" style={{ padding: 24 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 18 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Volume2 size={18} color="var(--copper-bronze)" />
                  <h3 style={{ fontSize: 15, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                    ESP32 Audio Announcer — Manual Test
                  </h3>
                </div>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                {/* Trigger Siren & Chime */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10 }}>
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
                    {isTriggering ? 'Triggering...' : 'Test Pre-recorded Alarm'}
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
                    placeholder="Type a short message to be spoken on Bluetooth speaker..."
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
                    {isSpeaking ? 'Generating Audio...' : 'Send Voice Message'}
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

            {/* System Integration Card */}
            <div className="card" style={{ padding: 20 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
                <ServerCog size={17} color="var(--copper-bronze)" />
                <h3 style={{ fontSize: 14, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                  How Automated NC Alarm Works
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
                  When Vision AI detects a <strong>Missing M6 Thread</strong> or <strong>Missing Micro-Hole</strong>, an NC line-stop locks the station and immediately triggers the ESP32 speaker.
                </li>
                <li>
                  The backend automatically repeats the alert every <strong>{repeatIntervalSeconds}s</strong> until a Supervisor or Admin closes (<strong>CLEARED</strong>) the NC.
                </li>
                <li>
                  Voice phrases are cached in RAM; if factory internet drops, it seamlessly falls back to the ESP32 built-in Emergency Siren over local LAN.
                </li>
                <li>
                  Connects directly via Bluetooth A2DP to <strong>Mini boost 4</strong> (firmware stored in{' '}
                  <code>firmware/esp32_audio_announcer/</code>).
                </li>
              </ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
