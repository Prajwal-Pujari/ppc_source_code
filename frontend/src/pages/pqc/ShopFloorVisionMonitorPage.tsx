import React, { useEffect, useState, useRef, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Maximize2, Minimize2, ArrowLeft, Lock, Unlock, Check, X, LogOut, Nfc } from 'lucide-react';
import {
  SABRE_CHECKPOINTS,
  getCameraEngineUrl,
  fetchQuadCamerasLive,
  getVisionSummary,
  getPartHistory,
  submitVisionResult,
  clearVisionNc,
  signOutNfcSession,
  tapInWorkerNfc,
} from '@/api/vision.api';
import type {
  OpticalLiveState,
  VisionNcEscalation,
  VisionSummaryResponse,
} from '@/api/vision.api';
import { useAuthStore } from '@/store/authStore';

const STATION_NAME = 'STATION-1';
const PASS_CONF = 0.72;
const FAIL_CONF = 0.80;
const PASS_HOLD_MS = 2000;
const FAIL_HOLD_MS = 3000;

const CLASS_TEXT: Record<string, string> = {
  thread_present: 'THREAD OK',
  thread_missing: 'THREAD MISSING',
  hole_present: 'HOLE OK',
  hole_missing: 'HOLE MISSING',
  wrong_part: 'WRONG PART',
  background: 'EMPTY',
  standby: 'STANDBY',
  threaded: 'THREAD OK',
  plain: 'HOLE OK',
};

type VerdictScreen =
  | null
  | { type: 'PASS'; serial: string; detail: string }
  | { type: 'CLEARED'; serial: string; detail: string }
  | { type: 'DENIED'; serial: string; detail: string };

export default function ShopFloorVisionMonitorPage() {
  const navigate = useNavigate();
  const currentUser = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const [engineUrl] = useState(getCameraEngineUrl());
  const [showTapOutModal, setShowTapOutModal] = useState(false);
  const [tapOutBadge, setTapOutBadge] = useState('');
  const [tapOutBusy, setTapOutBusy] = useState(false);
  const [tapOutErr, setTapOutErr] = useState<string | null>(null);
  const [engineOnline, setEngineOnline] = useState(false);
  const [slots, setSlots] = useState<Record<string, OpticalLiveState>>({});
  const [summary, setSummary] = useState<VisionSummaryResponse | null>(null);
  const [activeLock, setActiveLock] = useState<VisionNcEscalation | null>(null);

  // Active cycle state
  const [activeSerial, setActiveSerial] = useState<string | null>(null);
  const [fixtureSeated, setFixtureSeated] = useState(false);
  const [checkpointResults, setCheckpointResults] = useState<
    Record<string, { status: 'PENDING' | 'PASS' | 'FAIL'; aiClass?: string; conf?: number }>
  >({});
  const [verdictScreen, setVerdictScreen] = useState<VerdictScreen>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Supervisor quick unlock on RED lock screen
  const [clearNfc, setClearNfc] = useState('');
  const [clearPin, setClearPin] = useState('');
  const [clearDisposition, setClearDisposition] = useState('REWORK');
  const [clearRemarks, setClearRemarks] = useState('');
  const [clearErr, setClearErr] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);

  const graceUntilRef = useRef<number>(0);
  const stableSinceRef = useRef<number | null>(null);
  const dwellRef = useRef<Record<string, { passStart: number | null; failStart: number | null }>>({});
  const submittingRef = useRef(false);
  const lastSerialRef = useRef<{ serial: string; at: number }>({ serial: '', at: 0 });

  const refreshMes = useCallback(async () => {
    try {
      const sum = await getVisionSummary(STATION_NAME);
      setSummary(sum);
      setActiveLock(sum.activeLock || null);
    } catch {
      // Keep running 24/7 across transient network drops
    }
  }, []);

  useEffect(() => {
    refreshMes();
    const t = setInterval(refreshMes, 4000);
    return () => clearInterval(t);
  }, [refreshMes]);

  const resetCycle = useCallback(() => {
    setActiveSerial(null);
    setFixtureSeated(false);
    setCheckpointResults({});
    dwellRef.current = {};
    stableSinceRef.current = null;
    submittingRef.current = false;
  }, []);

  const flashVerdict = useCallback((v: VerdictScreen, ms = 2800) => {
    setVerdictScreen(v);
    setTimeout(() => setVerdictScreen(null), ms);
  }, []);

  const startSerial = useCallback(
    async (raw: string) => {
      const serial = raw.trim().toUpperCase();
      if (!serial || activeLock) return;
      if (lastSerialRef.current.serial === serial && Date.now() - lastSerialRef.current.at < 5000) return;

      try {
        const hist = await getPartHistory(serial);
        if (!hist.allowed) {
          lastSerialRef.current = { serial, at: Date.now() };
          resetCycle();
          if (hist.scanDecision === 'BLOCK_ALREADY_PASSED') {
            flashVerdict({ type: 'CLEARED', serial, detail: 'ALREADY CLEARED' }, 3000);
          } else {
            flashVerdict({ type: 'DENIED', serial, detail: hist.decisionTitle.toUpperCase() }, 3500);
          }
          return;
        }
      } catch {
        // Proceed if lookup transient fails; backend submit enforces gate too
      }

      const savedRest = Number(localStorage.getItem('aqs_vision_step_rest_sec') || '5');
      const restMs = (Number.isFinite(savedRest) ? savedRest : 5) * 1000;
      graceUntilRef.current = Date.now() + restMs;
      stableSinceRef.current = null;
      dwellRef.current = {};
      setFixtureSeated(false);
      setCheckpointResults({});
      setActiveSerial(serial);
    },
    [activeLock, resetCycle, flashVerdict]
  );

  // Global 24/7 Zero-Click USB 2D Barcode Scanner Listener
  useEffect(() => {
    let buf = '';
    let lastTs = 0;
    const onKey = (e: KeyboardEvent) => {
      if (activeLock) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const now = Date.now();
      if (now - lastTs > 80) buf = '';
      lastTs = now;
      if (e.key === 'Enter') {
        const scanned = buf.trim();
        buf = '';
        if (scanned.length >= 6 && !activeSerial) {
          e.preventDefault();
          startSerial(scanned);
        }
      } else if (e.key.length === 1) {
        buf += e.key;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeLock, activeSerial, startSerial]);

  // 24/7 Live Quad Camera Polling + Autonomous Inspection Evaluation
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const data = await fetchQuadCamerasLive(engineUrl);
        if (!alive) return;
        setSlots(data.slots || {});
        setEngineOnline(true);

        const cam1 = data.slots?.['CAM-1'];
        if (!activeSerial && !activeLock && cam1?.data_matrix) {
          startSerial(cam1.data_matrix);
          return;
        }

        if (!activeSerial || activeLock || submittingRef.current) return;

        // Check active cameras (supports 4-cam parallel OR 1-cam sequential fallback on CAM-1)
        const connectedSlots = SABRE_CHECKPOINTS.filter((cp) => data.slots?.[cp.cameraSlot]?.camera?.connected);
        const multiCamMode = connectedSlots.length > 1;
        const primary = cam1;

        // Smart Fixture Placement Wait
        const now = Date.now();
        if (!fixtureSeated) {
          const anyPresent = multiCamMode
            ? connectedSlots.some((cp) => data.slots?.[cp.cameraSlot]?.part_present)
            : Boolean(primary?.part_present);
          const allStable = multiCamMode
            ? connectedSlots.every((cp) => data.slots?.[cp.cameraSlot]?.is_stable !== false)
            : primary?.is_stable !== false;

          if (now < graceUntilRef.current || !anyPresent || !allStable) {
            stableSinceRef.current = null;
            return;
          }
          if (!stableSinceRef.current) stableSinceRef.current = now;
          if (now - stableSinceRef.current < 850) return;
          setFixtureSeated(true);
          return;
        }

        // Evaluate pending checkpoints
        const nextResults = { ...checkpointResults };
        let failedCpId: string | null = null;

        const targets = multiCamMode
          ? SABRE_CHECKPOINTS.filter((cp) => !nextResults[cp.id])
          : [SABRE_CHECKPOINTS.find((cp) => !nextResults[cp.id])].filter(Boolean) as typeof SABRE_CHECKPOINTS;

        for (const cp of targets) {
          const cam = multiCamMode ? data.slots?.[cp.cameraSlot] : primary;
          if (!cam || !cam.camera?.connected || cam.is_stable === false) continue;
          if (cam.is_wrong_part || (cam.part_identity?.enabled && !cam.part_identity?.is_verified)) continue;

          if (!dwellRef.current[cp.id]) dwellRef.current[cp.id] = { passStart: null, failStart: null };
          const d = dwellRef.current[cp.id];

          const isPass =
            (cam.class_name === cp.expectedClass ||
              (cp.expectedClass === 'thread_present' && cam.class_name === 'threaded') ||
              (cp.expectedClass === 'hole_present' && cam.class_name === 'plain')) &&
            cam.confidence >= PASS_CONF;
          const isFail = cam.class_name === cp.missingClass && cam.confidence >= FAIL_CONF;

          if (isPass) {
            d.failStart = null;
            if (!d.passStart) d.passStart = now;
            if (now - d.passStart >= PASS_HOLD_MS) {
              nextResults[cp.id] = { status: 'PASS', aiClass: cam.class_name, conf: cam.confidence };
            }
          } else if (isFail) {
            d.passStart = null;
            if (!d.failStart) d.failStart = now;
            if (now - d.failStart >= FAIL_HOLD_MS) {
              nextResults[cp.id] = { status: 'FAIL', aiClass: cam.class_name, conf: cam.confidence };
              failedCpId = cp.id;
              break;
            }
          } else {
            d.passStart = null;
            d.failStart = null;
          }
        }

        if (Object.keys(nextResults).length !== Object.keys(checkpointResults).length) {
          setCheckpointResults(nextResults);
        }

        const allPassed = SABRE_CHECKPOINTS.every((cp) => nextResults[cp.id]?.status === 'PASS');

        if (failedCpId || allPassed) {
          submittingRef.current = true;
          const payloadCps: {
            id: string;
            name: string;
            balloon: string;
            expectedClass: string;
            aiClass: string;
            aiConfidence: number;
            result: 'PASS' | 'FAIL';
            defectType: string | null;
          }[] = [];

          for (const cp of SABRE_CHECKPOINTS) {
            const r = nextResults[cp.id];
            if (!r) continue;
            payloadCps.push({
              id: cp.id,
              name: cp.name,
              balloon: cp.balloon,
              expectedClass: cp.expectedClass,
              aiClass: r.aiClass || 'unknown',
              aiConfidence: r.conf ?? 0,
              result: r.status === 'PASS' ? 'PASS' : 'FAIL',
              defectType:
                r.status === 'PASS'
                  ? null
                  : cp.expectedClass === 'thread_present'
                  ? 'MISSING_INTERNAL_THREAD'
                  : 'MISSING_HOLSET_HOLE',
            });
            if (cp.infersCheckpoints && r.status === 'PASS') {
              for (const inf of cp.infersCheckpoints) {
                payloadCps.push({
                  id: inf.id,
                  name: inf.name,
                  balloon: inf.balloon,
                  expectedClass: cp.expectedClass,
                  aiClass: 'inferred_from_M6_3',
                  aiConfidence: r.conf ?? 1,
                  result: 'PASS',
                  defectType: null,
                });
              }
            }
          }

          try {
            const res = await submitVisionResult({
              partId: 'SABRE-TURBINE-HOUSING',
              dataMatrix: activeSerial,
              overallResult: failedCpId ? 'FAIL' : 'PASS',
              inspectionMethod: multiCamMode ? 'AI_QUAD_24X7' : 'AI_SINGLE_24X7',
              inspectedAt: new Date().toISOString(),
              defectsFound: failedCpId ? 1 : 0,
              operatorId: summary?.activeSession?.userId || currentUser?.id,
              operatorName: summary?.activeSession?.operatorName || currentUser?.fullName,
              operatorNfcUid: summary?.activeSession?.nfcUid,
              shiftName: summary?.activeSession?.shiftName || summary?.currentShift,
              cameraStation: STATION_NAME,
              checkpoints: payloadCps,
            });
            lastSerialRef.current = { serial: activeSerial, at: Date.now() };
            if (failedCpId) {
              setActiveLock(res.escalation || null);
            } else {
              flashVerdict({ type: 'PASS', serial: activeSerial, detail: '6 / 6 VERIFIED' }, 2600);
            }
            resetCycle();
            await refreshMes();
          } catch {
            submittingRef.current = false;
            await refreshMes();
          }
        }
      } catch {
        if (alive) setEngineOnline(false);
      }
    };

    poll();
    const t = setInterval(poll, 260);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [engineUrl, activeSerial, activeLock, fixtureSeated, checkpointResults, summary, currentUser, startSerial, resetCycle, flashVerdict, refreshMes]);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen?.().then(() => setIsFullscreen(false)).catch(() => {});
    }
  };

  const handleEndShiftLogout = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setTapOutBusy(true);
    setTapOutErr(null);
    try {
      if (tapOutBadge.trim()) {
        // Tap same badge to sign out (or switch to next shift's operator!)
        const res = await tapInWorkerNfc({ nfcUid: tapOutBadge.trim(), stationName: STATION_NAME });
        if (res?.isActive) {
          // A different operator tapped in for the next shift!
          setShowTapOutModal(false);
          setTapOutBadge('');
          await refreshMes();
          return;
        }
      } else {
        await signOutNfcSession(STATION_NAME);
      }
      clearAuth();
      navigate('/login');
    } catch (err: any) {
      setTapOutErr(err?.response?.data?.error || 'Could not sign out shift.');
    } finally {
      setTapOutBusy(false);
    }
  };

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLock) return;
    setClearing(true);
    setClearErr(null);
    try {
      await clearVisionNc(activeLock.id, {
        nfcUid: clearNfc.trim() || undefined,
        authorityPin: clearPin.trim() || undefined,
        disposition: clearDisposition,
        remarks: clearRemarks.trim() || 'Cleared at shop-floor quad monitor',
      });
      setActiveLock(null);
      setClearNfc('');
      setClearPin('');
      setClearRemarks('');
      resetCycle();
      await refreshMes();
    } catch (err: any) {
      setClearErr(err?.response?.data?.error || 'Authority verification failed');
    } finally {
      setClearing(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: '#11100F',
        color: '#F5F2ED',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 50,
        fontFamily: 'Inter, -apple-system, sans-serif',
      }}
    >
      {/* Minimal Top Instrument Bar */}
      <div
        className="quad-header"
        style={{
          minHeight: 52,
          padding: '8px 16px',
          background: '#181715',
          borderBottom: '1px solid rgba(255,255,255,0.08)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          <Link
            to="/pqc/auto-vision-inspection"
            style={{ color: '#A39C92', display: 'inline-flex', alignItems: 'center', gap: 6, textDecoration: 'none', fontSize: 12 }}
          >
            <ArrowLeft size={14} /> AQS-Vision
          </Link>
          <span style={{ opacity: 0.2 }}>|</span>
          <span style={{ fontSize: 13, fontWeight: 600, letterSpacing: '0.06em' }}>AQS-VISION SYSTEM · QUAD OPTICAL</span>
          <span
            className="font-mono"
            style={{
              fontSize: 11,
              padding: '3px 10px',
              borderRadius: 999,
              background: activeSerial ? 'rgba(212, 176, 106, 0.16)' : 'rgba(255,255,255,0.06)',
              color: activeSerial ? '#C49590' : '#A39C92',
              border: '1px solid rgba(255,255,255,0.08)',
            }}
          >
            {activeSerial
              ? `${activeSerial} · ${fixtureSeated ? 'INSPECTING' : 'PLACE IN FIXTURE'}`
              : 'READY · SCAN 2D'}
          </span>
        </div>

        <div className="font-mono" style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 12, flexWrap: 'wrap' }}>
          <span style={{ color: '#C49590' }}>
            {summary?.activeSession?.operatorName || currentUser?.fullName || 'NO BADGE'}
            {summary?.activeSession?.shiftName ? ` · ${summary.activeSession.shiftName}` : ''}
          </span>
          <span style={{ color: '#52C488' }}>PASS {summary?.passedCount ?? 0}</span>
          <span style={{ color: '#EF6461' }}>NC {summary?.failedCount ?? 0}</span>
          <span style={{ color: '#C49590' }}>{summary ? `${summary.firstPassYieldPct.toFixed(1)}%` : '--'}</span>
          <button
            type="button"
            onClick={() => {
              setTapOutBadge('');
              setTapOutErr(null);
              setShowTapOutModal(true);
            }}
            style={{
              background: 'rgba(239, 100, 97, 0.14)',
              border: '1px solid rgba(239, 100, 97, 0.35)',
              color: '#FCA5A5',
              borderRadius: 6,
              padding: '4px 10px',
              fontSize: 11,
              fontWeight: 600,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
            title="Tap RFID/NFC Card to End Shift or Switch Operator"
          >
            <LogOut size={12} /> End Shift
          </button>
          <button
            onClick={toggleFullscreen}
            style={{
              background: 'rgba(255,255,255,0.06)',
              border: '1px solid rgba(255,255,255,0.1)',
              color: '#F5F2ED',
              borderRadius: 6,
              padding: '5px 8px',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
            }}
            title="Toggle Fullscreen"
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        </div>
      </div>

      {/* 2x2 Precision Quad Camera Grid (Stacks cleanly on Mobile / Tablet) */}
      <div
        className="quad-grid"
        style={{
          flex: 1,
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gridTemplateRows: '1fr 1fr',
          gap: 10,
          padding: 10,
          minHeight: 0,
          overflowY: 'auto',
        }}
      >
        {SABRE_CHECKPOINTS.map((cp) => {
          const cam = slots[cp.cameraSlot];
          const res = checkpointResults[cp.id];
          const connected = Boolean(engineOnline && cam?.camera?.connected);
          const isPass = res?.status === 'PASS';
          const isFail = res?.status === 'FAIL';

          const borderColor = isPass
            ? '#52C488'
            : isFail
            ? '#EF6461'
            : connected && cam?.class_name === cp.expectedClass && cam.confidence >= PASS_CONF
            ? 'rgba(82, 196, 136, 0.55)'
            : 'rgba(255,255,255,0.09)';

          return (
            <div
              key={cp.id}
              style={{
                position: 'relative',
                background: '#161513',
                borderRadius: 12,
                overflow: 'hidden',
                border: `1.5px solid ${borderColor}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transition: 'border-color 0.2s ease',
              }}
            >
              {engineOnline ? (
                <img
                  src={`${engineUrl}/api/cameras/${cp.cameraSlot}/stream?quality=76`}
                  alt={cp.cameraSlot}
                  style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
                />
              ) : (
                <div className="font-mono" style={{ fontSize: 12, color: '#706A61' }}>
                  {cp.cameraSlot} · ENGINE OFFLINE
                </div>
              )}

              {/* Top-Left Minimal Slot Label */}
              <div
                className="font-mono"
                style={{
                  position: 'absolute',
                  top: 12,
                  left: 12,
                  padding: '5px 10px',
                  borderRadius: 6,
                  background: 'rgba(17, 16, 15, 0.78)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  fontSize: 11,
                  letterSpacing: '0.06em',
                }}
              >
                {cp.cameraSlot} · {cp.shortName.toUpperCase()}
              </div>

              {/* Top-Right Status Pill */}
              <div
                className="font-mono"
                style={{
                  position: 'absolute',
                  top: 12,
                  right: 12,
                  padding: '5px 10px',
                  borderRadius: 6,
                  background: isPass
                    ? '#235B3D'
                    : isFail
                    ? '#7B2424'
                    : 'rgba(17, 16, 15, 0.78)',
                  color: '#F5F2ED',
                  fontSize: 11,
                  fontWeight: 600,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                {isPass && <Check size={12} />}
                {isFail && <X size={12} />}
                {isPass
                  ? 'PASS'
                  : isFail
                  ? 'FAIL'
                  : connected
                  ? `${cam?.camera.fps || 0} FPS`
                  : 'STANDBY'}
              </div>

              {/* Bottom Minimal AI Reading */}
              <div
                className="font-mono"
                style={{
                  position: 'absolute',
                  bottom: 12,
                  left: 12,
                  right: 12,
                  padding: '7px 12px',
                  borderRadius: 8,
                  background: 'rgba(17, 16, 15, 0.8)',
                  border: '1px solid rgba(255,255,255,0.08)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  fontSize: 11,
                }}
              >
                <span style={{ color: '#E8E2D9' }}>
                  {connected ? CLASS_TEXT[cam?.class_name || 'standby'] || cam?.class_name : 'STANDBY'}
                </span>
                <span style={{ color: '#C49590', fontWeight: 600 }}>
                  {connected ? `${Math.round((cam?.confidence || 0) * 100)}%` : '--'}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* FULL-SCREEN GREEN / RED VERDICT SCREEN */}
      {verdictScreen && !activeLock && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: verdictScreen.type === 'DENIED' ? '#6E2020' : '#1E4D34',
            color: '#FAF8F5',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 14,
            zIndex: 80,
          }}
        >
          <div style={{ fontSize: 84, fontWeight: 700, letterSpacing: '-0.03em', lineHeight: 1 }}>
            {verdictScreen.type === 'PASS'
              ? 'PASS'
              : verdictScreen.type === 'CLEARED'
              ? 'ALREADY CLEARED'
              : 'DENIED'}
          </div>
          <div className="font-mono" style={{ fontSize: 22, opacity: 0.92 }}>
            {verdictScreen.serial}
          </div>
          <div className="font-mono" style={{ fontSize: 14, letterSpacing: '0.12em', opacity: 0.78 }}>
            {verdictScreen.detail}
          </div>
        </div>
      )}

      {/* FULL-SCREEN RED HARD NC LINE-STOP LOCKDOWN SCREEN */}
      {activeLock && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: '#6B1D1D',
            color: '#FAF8F5',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 32,
            gap: 18,
            zIndex: 90,
          }}
        >
          <Lock size={44} strokeWidth={1.6} />
          <div style={{ fontSize: 72, fontWeight: 700, letterSpacing: '-0.03em', lineHeight: 1 }}>
            STOP · NC
          </div>
          <div className="font-mono" style={{ fontSize: 22 }}>
            {activeLock.missingOperationName.toUpperCase()}
          </div>
          <div className="font-mono" style={{ fontSize: 14, opacity: 0.85 }}>
            {activeLock.ncCode} · {activeLock.dataMatrix} · {activeLock.operatorName || 'UNASSIGNED'}
          </div>

          <form
            onSubmit={handleUnlock}
            className="quad-unlock-form"
            style={{
              marginTop: 20,
              width: '100%',
              maxWidth: 680,
              background: 'rgba(18, 17, 15, 0.45)',
              border: '1px solid rgba(255,255,255,0.18)',
              borderRadius: 12,
              padding: 18,
              display: 'grid',
              gridTemplateColumns: '1fr 1fr 1fr auto',
              gap: 10,
              alignItems: 'center',
            }}
          >
            <input
              className="input input-mono"
              placeholder="Supervisor NFC..."
              value={clearNfc}
              onChange={(e) => setClearNfc(e.target.value)}
              style={{ minHeight: 38 }}
            />
            <input
              type="password"
              className="input input-mono"
              placeholder="Master Key / PIN..."
              value={clearPin}
              onChange={(e) => setClearPin(e.target.value)}
              style={{ minHeight: 38 }}
            />
            <select
              className="input"
              value={clearDisposition}
              onChange={(e) => setClearDisposition(e.target.value)}
              style={{ minHeight: 38 }}
            >
              <option value="REWORK">REWORK</option>
              <option value="QUARANTINED">QUARANTINED</option>
              <option value="SCRAP">SCRAP</option>
              <option value="FALSE_ALARM_OVERRIDE">OVERRIDE OK</option>
            </select>
            <button
              type="submit"
              disabled={clearing}
              className="btn"
              style={{ minHeight: 38, background: '#FAF8F5', color: '#6B1D1D', fontWeight: 700, gap: 6 }}
            >
              <Unlock size={14} /> {clearing ? '...' : 'CLEAR'}
            </button>
          </form>
          {clearErr && <div className="font-mono" style={{ fontSize: 12, color: '#FFD6D6' }}>{clearErr}</div>}
        </div>
      )}

      {/* End Shift / RFID Tap-Out or Next-Shift Handover Modal */}
      {showTapOutModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(10, 9, 8, 0.82)',
            backdropFilter: 'blur(6px)',
            zIndex: 80,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
          onClick={() => setShowTapOutModal(false)}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 420,
              background: '#1C1A18',
              border: '1px solid rgba(255,255,255,0.12)',
              borderRadius: 14,
              padding: 24,
              color: '#F5F2ED',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Nfc size={18} color="#C49590" />
                <span style={{ fontSize: 15, fontWeight: 700 }}>End Shift / RFID Tap-Out</span>
              </div>
              <button
                type="button"
                onClick={() => setShowTapOutModal(false)}
                style={{ background: 'none', border: 'none', color: '#A39C92', cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <p style={{ fontSize: 12, color: '#A39C92', margin: '0 0 14px', lineHeight: 1.5 }}>
              Tap your RFID / NFC card to sign out of <strong style={{ color: '#F5F2ED' }}>{summary?.activeSession?.shiftName || 'your shift'}</strong>,
              or tap the incoming operator&apos;s card to hand over the station immediately.
            </p>
            <form onSubmit={handleEndShiftLogout} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                type="text"
                autoFocus
                className="input input-mono"
                placeholder="Tap RFID / NFC badge..."
                value={tapOutBadge}
                onChange={(e) => setTapOutBadge(e.target.value)}
                style={{ minHeight: 40, background: '#11100F', color: '#F5F2ED', border: '1px solid rgba(255,255,255,0.16)' }}
              />
              {tapOutErr && <div style={{ fontSize: 12, color: '#FCA5A5' }}>{tapOutErr}</div>}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  disabled={tapOutBusy}
                  onClick={() => handleEndShiftLogout()}
                  style={{
                    background: '#8B3A3A',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: 8,
                    padding: '9px 14px',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {tapOutBusy ? 'Signing Out...' : 'Sign Out Now'}
                </button>
                <button
                  type="submit"
                  disabled={tapOutBusy || !tapOutBadge.trim()}
                  style={{
                    background: '#69403C',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: 8,
                    padding: '9px 16px',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: tapOutBusy || !tapOutBadge.trim() ? 'not-allowed' : 'pointer',
                    opacity: tapOutBusy || !tapOutBadge.trim() ? 0.5 : 1,
                  }}
                >
                  Confirm Badge
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
