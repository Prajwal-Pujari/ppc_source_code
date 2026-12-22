import React, { useEffect, useState, useRef, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Maximize2,
  Minimize2,
  ArrowLeft,
  Lock,
  Unlock,
  Check,
  X,
  LogOut,
  Nfc,
  ScanBarcode,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react';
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
const FAIL_CONF = 0.70;
const PASS_HOLD_MS = 1600;
const FAIL_HOLD_MS = 2200;
const STEP_SWITCH_BEAT_MS = 400;

// Modern Industrial Precision Palette (Matte Obsidian + Signal Crimson + Mint Emerald)
const PALETTE = {
  bg: '#0A0A0A',
  surface: '#121211',
  hairline: 'rgba(255, 255, 255, 0.09)',
  textPrimary: '#F4F2EE',
  textMuted: '#8F8A82',
  // Modern Red (Inspecting Active Frame & Defects)
  red: '#E11D48',
  redSoft: 'rgba(225, 29, 72, 0.16)',
  redText: '#FDA4AF',
  redSurface: '#1D090E',
  // Modern Green (Pass & 2D Scan Confirmed)
  green: '#10B981',
  greenSoft: 'rgba(16, 185, 129, 0.16)',
  greenText: '#6EE7B7',
  greenSurface: '#071E17',
  // Warm Champagne Accent (Part Seating)
  sand: '#D4A373',
  sandSoft: 'rgba(212, 163, 115, 0.16)',
};

const CLASS_TEXT: Record<string, string> = {
  thread_present: 'Thread OK',
  thread_missing: 'Thread Missing',
  hole_present: 'Hole OK',
  hole_missing: 'Hole Missing',
  wrong_part: 'Wrong Part',
  background: 'No Feature',
  standby: 'Standby',
  threaded: 'Thread OK',
  plain: 'Hole OK',
};

type CheckpointResultEntry = {
  status: 'PASS' | 'FAIL';
  aiClass: string;
  conf: number;
};

type VerdictScreen =
  | null
  | { type: 'PASS'; serial: string; detail: string }
  | { type: 'CLEARED'; serial: string; detail: string }
  | { type: 'DENIED'; serial: string; detail: string };

function playTone(type: 'scan' | 'pass' | 'fail' | 'complete' | 'alarm') {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const beep = (freq: number, start: number, dur: number, vol = 0.08, wave: OscillatorType = 'sine') => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, ctx.currentTime + start);
      gain.gain.setValueAtTime(vol, ctx.currentTime + start);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + start);
      osc.stop(ctx.currentTime + start + dur);
    };
    if (type === 'scan') {
      beep(880, 0, 0.08, 0.08);
      beep(1174, 0.09, 0.12, 0.08);
    } else if (type === 'pass') {
      beep(920, 0, 0.1, 0.07);
    } else if (type === 'fail') {
      beep(310, 0, 0.16, 0.1, 'sawtooth');
    } else if (type === 'complete') {
      beep(784, 0, 0.1, 0.08);
      beep(1046, 0.11, 0.18, 0.09);
    } else if (type === 'alarm') {
      beep(270, 0, 0.2, 0.12, 'sawtooth');
      beep(205, 0.24, 0.3, 0.12, 'sawtooth');
    }
  } catch {
    // WebAudio optional
  }
}

export default function ShopFloorVisionMonitorPage() {
  const navigate = useNavigate();
  const currentUser = useAuthStore((s) => s.user);
  const clearAuth = useAuthStore((s) => s.clearAuth);
  const [engineUrl] = useState(getCameraEngineUrl());

  // Shift Tap-Out & Manual 2D Modals
  const [showTapOutModal, setShowTapOutModal] = useState(false);
  const [tapOutBadge, setTapOutBadge] = useState('');
  const [tapOutBusy, setTapOutBusy] = useState(false);
  const [tapOutErr, setTapOutErr] = useState<string | null>(null);
  const [showManualScan, setShowManualScan] = useState(false);
  const [manualScanVal, setManualScanVal] = useState('');

  // Live Engine & MES State
  const [engineOnline, setEngineOnline] = useState(false);
  const [slots, setSlots] = useState<Record<string, OpticalLiveState>>({});
  const [summary, setSummary] = useState<VisionSummaryResponse | null>(null);
  const [activeLock, setActiveLock] = useState<VisionNcEscalation | null>(null);

  // Sequential 4-Camera Inspection Cycle (CAM-1 -> CAM-2 -> CAM-3 -> CAM-4)
  const [activeSerial, setActiveSerial] = useState<string | null>(null);
  const [scanDoneToast, setScanDoneToast] = useState<string | null>(null);
  const [fixtureSeated, setFixtureSeated] = useState(false);
  const [restSecsLeft, setRestSecsLeft] = useState(0);
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [stepProgress, setStepProgress] = useState(0);
  const [stepProgressTone, setStepProgressTone] = useState<'idle' | 'pass' | 'fail'>('idle');
  const [checkpointResults, setCheckpointResults] = useState<Record<string, CheckpointResultEntry>>({});
  const [lastSubmittedCheckpoints, setLastSubmittedCheckpoints] = useState<
    Array<{ slot: string; name: string; status: 'PASS' | 'FAIL'; aiClass: string; conf: number }>
  >([]);
  const [verdictScreen, setVerdictScreen] = useState<VerdictScreen>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Supervisor clearance inputs on NC lock screen
  const [clearNfc, setClearNfc] = useState('');
  const [clearPin, setClearPin] = useState('');
  const [clearDisposition, setClearDisposition] = useState('REWORK');
  const [clearRemarks, setClearRemarks] = useState('');
  const [clearErr, setClearErr] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);

  const graceUntilRef = useRef<number>(0);
  const stepCooldownUntilRef = useRef<number>(0);
  const stableSinceRef = useRef<number | null>(null);
  const dwellRef = useRef<{ passStart: number | null; failStart: number | null }>({ passStart: null, failStart: null });
  const submittingRef = useRef(false);
  const lastSerialRef = useRef<{ serial: string; at: number }>({ serial: '', at: 0 });
  const scanTimerRef = useRef<number | null>(null);

  const refreshMes = useCallback(async () => {
    try {
      const sum = await getVisionSummary(STATION_NAME);
      setSummary(sum);
      setActiveLock(sum.activeLock || null);
    } catch {
      // Resilient across transient network drops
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
    setRestSecsLeft(0);
    setActiveStepIndex(0);
    setStepProgress(0);
    setStepProgressTone('idle');
    setCheckpointResults({});
    dwellRef.current = { passStart: null, failStart: null };
    stableSinceRef.current = null;
    stepCooldownUntilRef.current = 0;
    submittingRef.current = false;
  }, []);

  const flashVerdict = useCallback((v: VerdictScreen, ms = 2600) => {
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
            playTone('pass');
            flashVerdict({ type: 'CLEARED', serial, detail: 'ALREADY CLEARED' }, 2800);
          } else {
            playTone('alarm');
            flashVerdict({ type: 'DENIED', serial, detail: hist.decisionTitle.toUpperCase() }, 3200);
          }
          return;
        }
      } catch {
        // Backend submit enforces gate too
      }

      playTone('scan');
      if (scanTimerRef.current) window.clearTimeout(scanTimerRef.current);
      setScanDoneToast(serial);
      scanTimerRef.current = window.setTimeout(() => setScanDoneToast(null), 1600);

      // Brief 2s seating grace in quad cabinet mode so inspection begins promptly
      const savedRest = Number(localStorage.getItem('aqs_vision_step_rest_sec') || '2');
      const restSec = Number.isFinite(savedRest) ? Math.max(0, Math.min(4, savedRest)) : 2;
      graceUntilRef.current = Date.now() + restSec * 1000;
      stepCooldownUntilRef.current = 0;
      stableSinceRef.current = null;
      dwellRef.current = { passStart: null, failStart: null };
      setFixtureSeated(false);
      setRestSecsLeft(restSec);
      setActiveStepIndex(0);
      setStepProgress(0);
      setStepProgressTone('idle');
      setCheckpointResults({});
      setLastSubmittedCheckpoints([]);
      setActiveSerial(serial);
      setShowManualScan(false);
      setManualScanVal('');
    },
    [activeLock, resetCycle, flashVerdict]
  );

  // Global Zero-Click USB 2D Barcode Scanner Listener
  useEffect(() => {
    let buf = '';
    let lastTs = 0;
    const onKey = (e: KeyboardEvent) => {
      if (activeLock || showTapOutModal || showManualScan) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const now = Date.now();
      if (now - lastTs > 150) buf = '';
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
  }, [activeLock, activeSerial, showTapOutModal, showManualScan, startSerial]);

  // Live Quad Polling + Strict Sequential 1-by-1 4-Camera Inspection (CAM-1 -> CAM-2 -> CAM-3 -> CAM-4)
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

        const connectedSlots = SABRE_CHECKPOINTS.filter((cp) => data.slots?.[cp.cameraSlot]?.camera?.connected);
        const multiCamMode = connectedSlots.length > 1;
        const primary = cam1;
        const now = Date.now();

        // Phase A: Part Seating & Stabilization
        if (!fixtureSeated) {
          const secsLeft = Math.max(0, Math.ceil((graceUntilRef.current - now) / 1000));
          setRestSecsLeft(secsLeft);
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
          if (now - stableSinceRef.current < 600) return;

          setFixtureSeated(true);
          setRestSecsLeft(0);
          setActiveStepIndex(0);
          dwellRef.current = { passStart: null, failStart: null };
          return;
        }

        // Phase B: Evaluate Active Camera Step (1 -> 2 -> 3 -> 4), NEVER aborting before all 4 finish
        const currentCp = SABRE_CHECKPOINTS[activeStepIndex];
        if (!currentCp) return;

        if (now < stepCooldownUntilRef.current) {
          setStepProgress(0);
          setStepProgressTone('idle');
          return;
        }

        const cam = multiCamMode ? data.slots?.[currentCp.cameraSlot] : primary;
        if (!cam || !cam.camera?.connected || cam.is_stable === false) {
          dwellRef.current = { passStart: null, failStart: null };
          setStepProgress(0);
          setStepProgressTone('idle');
          return;
        }

        if (
          cam.is_wrong_part ||
          cam.class_name === 'wrong_part' ||
          (cam.part_identity?.enabled && !cam.part_identity?.is_verified)
        ) {
          dwellRef.current = { passStart: null, failStart: null };
          setStepProgress(0);
          setStepProgressTone('fail');
          return;
        }

        const missingProb = cam.all_probs?.[currentCp.missingClass] ?? 0;
        const isPass =
          (cam.class_name === currentCp.expectedClass ||
            (currentCp.expectedClass === 'thread_present' && cam.class_name === 'threaded') ||
            (currentCp.expectedClass === 'hole_present' && cam.class_name === 'plain')) &&
          cam.confidence >= PASS_CONF &&
          missingProb < 0.2;

        const isFail = cam.class_name === currentCp.missingClass && cam.confidence >= FAIL_CONF;

        let finalizedStatus: 'PASS' | 'FAIL' | null = null;
        if (isPass) {
          dwellRef.current.failStart = null;
          if (!dwellRef.current.passStart) dwellRef.current.passStart = now;
          const prog = Math.min(1, (now - dwellRef.current.passStart) / PASS_HOLD_MS);
          setStepProgress(prog);
          setStepProgressTone('pass');
          if (prog >= 1) finalizedStatus = 'PASS';
        } else if (isFail) {
          dwellRef.current.passStart = null;
          if (!dwellRef.current.failStart) dwellRef.current.failStart = now;
          const prog = Math.min(1, (now - dwellRef.current.failStart) / FAIL_HOLD_MS);
          setStepProgress(prog);
          setStepProgressTone('fail');
          if (prog >= 1) finalizedStatus = 'FAIL';
        } else {
          dwellRef.current = { passStart: null, failStart: null };
          setStepProgress(0);
          setStepProgressTone('idle');
        }

        if (!finalizedStatus) return;

        const nextResults: Record<string, CheckpointResultEntry> = {
          ...checkpointResults,
          [currentCp.id]: {
            status: finalizedStatus,
            aiClass: cam.class_name,
            conf: cam.confidence,
          },
        };
        setCheckpointResults(nextResults);
        dwellRef.current = { passStart: null, failStart: null };
        setStepProgress(0);
        setStepProgressTone('idle');

        if (activeStepIndex < SABRE_CHECKPOINTS.length - 1) {
          playTone(finalizedStatus === 'PASS' ? 'pass' : 'fail');
          setActiveStepIndex(activeStepIndex + 1);
          if (multiCamMode) {
            stepCooldownUntilRef.current = now + STEP_SWITCH_BEAT_MS;
          } else {
            const savedRest = Number(localStorage.getItem('aqs_vision_step_rest_sec') || '4');
            stepCooldownUntilRef.current = now + (Number.isFinite(savedRest) ? Math.max(1, savedRest) : 4) * 1000;
          }
          return;
        }

        // Phase C: All 4 Cameras Audited -> Submit Consolidated Result & Raise Multi-Defect NC if needed
        submittingRef.current = true;
        const failedList = SABRE_CHECKPOINTS.filter((cp) => nextResults[cp.id]?.status === 'FAIL');
        const overallPass = failedList.length === 0;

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

        const auditList: Array<{ slot: string; name: string; status: 'PASS' | 'FAIL'; aiClass: string; conf: number }> = [];

        for (const cp of SABRE_CHECKPOINTS) {
          const r = nextResults[cp.id];
          if (!r) continue;
          auditList.push({
            slot: cp.cameraSlot,
            name: cp.name,
            status: r.status,
            aiClass: r.aiClass,
            conf: r.conf,
          });
          payloadCps.push({
            id: cp.id,
            name: cp.name,
            balloon: cp.balloon,
            expectedClass: cp.expectedClass,
            aiClass: r.aiClass || 'unknown',
            aiConfidence: r.conf ?? 0,
            result: r.status,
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

        setLastSubmittedCheckpoints(auditList);

        try {
          const res = await submitVisionResult({
            partId: 'SABRE-TURBINE-HOUSING',
            dataMatrix: activeSerial,
            overallResult: overallPass ? 'PASS' : 'FAIL',
            inspectionMethod: multiCamMode ? 'AI_QUAD_SEQUENTIAL_24X7' : 'AI_SINGLE_24X7',
            inspectedAt: new Date().toISOString(),
            defectsFound: failedList.length,
            operatorId: summary?.activeSession?.userId || currentUser?.id,
            operatorName: summary?.activeSession?.operatorName || currentUser?.fullName,
            operatorNfcUid: summary?.activeSession?.nfcUid,
            shiftName: summary?.activeSession?.shiftName || summary?.currentShift,
            cameraStation: STATION_NAME,
            checkpoints: payloadCps,
          });
          lastSerialRef.current = { serial: activeSerial, at: Date.now() };
          if (!overallPass) {
            playTone('alarm');
            setActiveLock(res.escalation || null);
          } else {
            playTone('complete');
            flashVerdict({ type: 'PASS', serial: activeSerial, detail: '4 / 4 CAMERAS VERIFIED' }, 2600);
          }
          resetCycle();
          await refreshMes();
        } catch {
          submittingRef.current = false;
          await refreshMes();
        }
      } catch {
        if (alive) setEngineOnline(false);
      }
    };

    poll();
    const t = setInterval(poll, 220);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [
    engineUrl,
    activeSerial,
    activeLock,
    fixtureSeated,
    activeStepIndex,
    checkpointResults,
    summary,
    currentUser,
    startSerial,
    resetCycle,
    flashVerdict,
    refreshMes,
  ]);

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
        const res = await tapInWorkerNfc({ nfcUid: tapOutBadge.trim(), stationName: STATION_NAME });
        if (res?.isActive) {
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
      setLastSubmittedCheckpoints([]);
      resetCycle();
      await refreshMes();
    } catch (err: any) {
      setClearErr(err?.response?.data?.error || 'Authority verification failed');
    } finally {
      setClearing(false);
    }
  };

  const isInspecting = Boolean(activeSerial && fixtureSeated && !activeLock && !verdictScreen);
  const isWaitingForPart = Boolean(activeSerial && !fixtureSeated && !activeLock && !verdictScreen);

  // Clean outer frame border: Modern Crimson when inspecting, Warm Sand when seating, Matte hairline when idle
  const outerBorderColor = activeLock
    ? PALETTE.red
    : isInspecting
    ? PALETTE.red
    : isWaitingForPart
    ? PALETTE.sand
    : '#1E1D1B';

  const lockDefectList = (activeLock?.missingOperationName || '')
    .split(' + ')
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: PALETTE.bg,
        color: PALETTE.textPrimary,
        display: 'flex',
        flexDirection: 'column',
        zIndex: 50,
        fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif',
        border: `${isInspecting || activeLock ? 5 : 2}px solid ${outerBorderColor}`,
        boxSizing: 'border-box',
        transition: 'border-color 0.2s ease, border-width 0.15s ease',
      }}
    >
      <style>{`
        @keyframes aqsLivePulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.35; }
        }
      `}</style>

      {/* SINGLE ULTRA-SLIM 42px TOP INSTRUMENT BAR */}
      <div
        className="quad-header"
        style={{
          height: 42,
          minHeight: 42,
          padding: '0 14px',
          background: PALETTE.surface,
          borderBottom: `1px solid ${PALETTE.hairline}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexShrink: 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Link
            to="/pqc/auto-vision-inspection"
            style={{
              color: PALETTE.textMuted,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              textDecoration: 'none',
              fontSize: 12,
              fontWeight: 500,
            }}
          >
            <ArrowLeft size={14} />
          </Link>
          <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.09em', color: PALETTE.textPrimary }}>
            AQS-VISION
          </span>
          <span style={{ fontSize: 11, color: PALETTE.textMuted }}>·</span>
          <span className="font-mono" style={{ fontSize: 11, color: PALETTE.textMuted }}>
            QUAD OPTICAL CELL
          </span>
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: engineOnline ? PALETTE.green : PALETTE.red,
            }}
            title={engineOnline ? 'Optical Engine Online' : 'Optical Engine Offline'}
          />
        </div>

        <div className="font-mono" style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11 }}>
          {!activeSerial && !activeLock && (
            <button
              type="button"
              onClick={() => setShowManualScan(true)}
              style={{
                background: 'rgba(255,255,255,0.06)',
                border: `1px solid ${PALETTE.hairline}`,
                color: PALETTE.textPrimary,
                borderRadius: 5,
                padding: '4px 9px',
                fontSize: 10.5,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
              title="Manual 2D Matrix Entry"
            >
              <ScanBarcode size={12} /> Manual 2D
            </button>
          )}

          {activeSerial && !activeLock && (
            <button
              type="button"
              onClick={resetCycle}
              style={{
                background: 'rgba(255,255,255,0.06)',
                border: `1px solid ${PALETTE.hairline}`,
                color: PALETTE.textMuted,
                borderRadius: 5,
                padding: '4px 9px',
                fontSize: 10.5,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
              title="Reset current part"
            >
              <RotateCcw size={11} /> Reset
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setTapOutBadge('');
              setTapOutErr(null);
              setShowTapOutModal(true);
            }}
            style={{
              background: 'transparent',
              border: `1px solid ${PALETTE.hairline}`,
              color: PALETTE.textMuted,
              borderRadius: 5,
              padding: '4px 9px',
              fontSize: 10.5,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
            }}
            title="End Shift / RFID Tap-Out"
          >
            <LogOut size={11} /> End Shift
          </button>

          <button
            onClick={toggleFullscreen}
            style={{
              background: 'transparent',
              border: `1px solid ${PALETTE.hairline}`,
              color: PALETTE.textMuted,
              borderRadius: 5,
              padding: '4px 7px',
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
            }}
            title="Toggle Fullscreen"
          >
            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </div>

      {/* MAIN SHOP-FLOOR INSTRUMENT LAYOUT: Exact 4:3 Border-Fitted 2x2 Camera Matrix + Right Telemetry Rail */}
      <div
        className="quad-main-layout"
        style={{
          flex: 1,
          display: 'flex',
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        {/* Left/Center Optical Stage — Container-sized so the 2x2 grid locks to EXACT 4:3 (zero black bars, zero crop, zero stretch!) */}
        <div
          className="quad-stage"
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            padding: 10,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            containerType: 'size' as any,
            background: '#080808',
          }}
        >
          <div
            className="quad-grid"
            style={{
              width: 'min(100cqw, calc(100cqh * 4 / 3))',
              height: 'min(100cqh, calc(100cqw * 3 / 4))',
              display: 'grid',
              gridTemplateColumns: '1fr 1fr',
              gridTemplateRows: '1fr 1fr',
              gap: 8,
            }}
          >
            {SABRE_CHECKPOINTS.map((cp, idx) => {
              const cam = slots[cp.cameraSlot];
              const res = checkpointResults[cp.id];
              const connected = Boolean(engineOnline && cam?.camera?.connected);
              const isPass = res?.status === 'PASS';
              const isFail = res?.status === 'FAIL';
              const isActiveCam = isInspecting && idx === activeStepIndex;
              const isQueued = Boolean(isInspecting && !res && !isActiveCam);

              const tileBorder = isActiveCam
                ? PALETTE.red
                : isFail
                ? PALETTE.red
                : isPass
                ? PALETTE.green
                : 'rgba(255, 255, 255, 0.14)';

              const tileBorderW = isActiveCam ? 3 : isPass || isFail ? 2.5 : 1;

              return (
                <div
                  key={cp.id}
                  style={{
                    position: 'relative',
                    background: '#050505',
                    borderRadius: 6,
                    overflow: 'hidden',
                    border: `${tileBorderW}px solid ${tileBorder}`,
                    boxSizing: 'border-box',
                    minHeight: 0,
                    minWidth: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    transition: 'border-color 0.2s ease',
                  }}
                >
                  {/* Exact 4:3 Sensor Frame — Border hugs every pixel of the camera view with 0% crop & 0% stretch */}
                  {engineOnline ? (
                    <img
                      src={`${engineUrl}/api/cameras/${cp.cameraSlot}/stream?quality=80`}
                      alt={cp.cameraSlot}
                      style={{
                        width: '100%',
                        height: '100%',
                        objectFit: 'contain',
                        display: 'block',
                        opacity: isQueued ? 0.48 : 1,
                        transition: 'opacity 0.2s ease',
                      }}
                    />
                  ) : (
                    <div
                      className="font-mono"
                      style={{
                        width: '100%',
                        height: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 12,
                        color: PALETTE.textMuted,
                      }}
                    >
                      {cp.cameraSlot} · OFFLINE
                    </div>
                  )}

                  {/* Top-Left Camera Tag */}
                  <div
                    className="font-mono"
                    style={{
                      position: 'absolute',
                      top: 8,
                      left: 8,
                      padding: '3px 8px',
                      borderRadius: 4,
                      background: 'rgba(10, 10, 10, 0.72)',
                      backdropFilter: 'blur(8px)',
                      border: `1px solid ${isActiveCam ? PALETTE.red : 'rgba(255,255,255,0.12)'}`,
                      color: PALETTE.textPrimary,
                      fontSize: 10,
                      fontWeight: 600,
                      letterSpacing: '0.05em',
                    }}
                  >
                    {cp.cameraSlot} · {cp.shortName.toUpperCase()}
                  </div>

                  {/* Top-Right Verdict Pill */}
                  <div
                    className="font-mono"
                    style={{
                      position: 'absolute',
                      top: 8,
                      right: 8,
                      padding: '3px 8px',
                      borderRadius: 4,
                      background: isPass
                        ? PALETTE.green
                        : isFail || isActiveCam
                        ? PALETTE.red
                        : 'rgba(10, 10, 10, 0.72)',
                      backdropFilter: isPass || isFail || isActiveCam ? 'none' : 'blur(8px)',
                      color: isPass ? '#042218' : '#FFFFFF',
                      fontSize: 10,
                      fontWeight: 700,
                      letterSpacing: '0.05em',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                    }}
                  >
                    {isPass && <Check size={11} strokeWidth={2.5} />}
                    {isFail && <X size={11} strokeWidth={2.5} />}
                    {isActiveCam && (
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: '50%',
                          background: '#FFFFFF',
                          animation: 'aqsLivePulse 0.75s infinite',
                        }}
                      />
                    )}
                    {isPass
                      ? `PASS · ${Math.round((res.conf || 0) * 100)}%`
                      : isFail
                      ? `${(CLASS_TEXT[res.aiClass] || 'DEFECT').toUpperCase()}`
                      : isActiveCam
                      ? 'INSPECTING'
                      : isQueued
                      ? `STEP ${idx + 1}`
                      : connected
                      ? `${cam?.camera.fps || 0} FPS`
                      : 'OFFLINE'}
                  </div>

                  {/* Bottom-Left Compact AI Reading */}
                  <div
                    className="font-mono"
                    style={{
                      position: 'absolute',
                      bottom: 8,
                      left: 8,
                      padding: '3px 8px',
                      borderRadius: 4,
                      background: 'rgba(10, 10, 10, 0.72)',
                      backdropFilter: 'blur(8px)',
                      border: '1px solid rgba(255,255,255,0.09)',
                      fontSize: 10,
                      color: isFail
                        ? PALETTE.redText
                        : isPass
                        ? PALETTE.greenText
                        : PALETTE.textPrimary,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                    }}
                  >
                    <span>{connected ? CLASS_TEXT[cam?.class_name || 'standby'] || cam?.class_name : 'Standby'}</span>
                    <span style={{ color: PALETTE.textMuted }}>
                      {connected ? `${Math.round((cam?.confidence || 0) * 100)}%` : '--'}
                    </span>
                  </div>

                  {/* Flush Bottom-Edge Progress Bar on Active Camera */}
                  {isActiveCam && (
                    <div
                      style={{
                        position: 'absolute',
                        left: 0,
                        right: 0,
                        bottom: 0,
                        height: 4,
                        background: 'rgba(0, 0, 0, 0.6)',
                      }}
                    >
                      <div
                        style={{
                          height: '100%',
                          width: `${Math.max(4, Math.round(stepProgress * 100))}%`,
                          background:
                            stepProgressTone === 'pass'
                              ? PALETTE.green
                              : stepProgressTone === 'fail'
                              ? PALETTE.red
                              : PALETTE.sand,
                          transition: 'width 0.14s linear',
                        }}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Right Minimalist Shop-Floor Telemetry Rail — Uses widescreen margin cleanly with zero clutter */}
        <aside
          className="quad-sidebar"
          style={{
            width: 288,
            flexShrink: 0,
            background: PALETTE.surface,
            borderLeft: `1px solid ${PALETTE.hairline}`,
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'space-between',
            gap: 16,
            overflowY: 'auto',
          }}
        >
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {/* 1. 2D Data Matrix Status Card */}
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 8,
                background: activeSerial ? PALETTE.greenSurface : 'rgba(255,255,255,0.025)',
                border: `1px solid ${activeSerial ? PALETTE.green : PALETTE.hairline}`,
              }}
            >
              <div
                className="font-mono"
                style={{
                  fontSize: 10,
                  letterSpacing: '0.1em',
                  color: activeSerial ? PALETTE.greenText : PALETTE.textMuted,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {activeSerial ? <CheckCircle2 size={13} color={PALETTE.green} /> : <ScanBarcode size={13} />}
                <span>{activeSerial ? '2D MATRIX SCANNED' : '2D DATA MATRIX'}</span>
              </div>
              <div
                className="font-mono"
                style={{
                  marginTop: 6,
                  fontSize: activeSerial ? 14 : 12,
                  fontWeight: 700,
                  color: activeSerial ? '#FFFFFF' : PALETTE.textMuted,
                  wordBreak: 'break-all',
                }}
              >
                {activeSerial || 'Waiting for barcode scan...'}
              </div>
            </div>

            {/* 2. Live Machine Inspection State */}
            <div
              style={{
                padding: '12px 14px',
                borderRadius: 8,
                background: isInspecting
                  ? PALETTE.redSurface
                  : isWaitingForPart
                  ? 'rgba(212, 163, 115, 0.08)'
                  : 'rgba(255,255,255,0.025)',
                border: `1px solid ${
                  isInspecting ? PALETTE.red : isWaitingForPart ? PALETTE.sand : PALETTE.hairline
                }`,
                borderLeft: `4px solid ${
                  isInspecting ? PALETTE.red : isWaitingForPart ? PALETTE.sand : '#3F3D39'
                }`,
              }}
            >
              <div
                className="font-mono"
                style={{
                  fontSize: 10,
                  letterSpacing: '0.1em',
                  color: PALETTE.textMuted,
                }}
              >
                STATION STATUS
              </div>
              <div
                className="font-mono"
                style={{
                  marginTop: 5,
                  fontSize: 13,
                  fontWeight: 700,
                  color: isInspecting
                    ? PALETTE.redText
                    : isWaitingForPart
                    ? PALETTE.sand
                    : PALETTE.textPrimary,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: '50%',
                    background: isInspecting ? PALETTE.red : isWaitingForPart ? PALETTE.sand : '#52524E',
                    animation: isInspecting ? 'aqsLivePulse 0.9s infinite' : 'none',
                    flexShrink: 0,
                  }}
                />
                <span>
                  {isInspecting
                    ? `INSPECTING (${activeStepIndex + 1} / 4)`
                    : isWaitingForPart
                    ? restSecsLeft > 0
                      ? `SEAT PART · ${restSecsLeft}s`
                      : 'PLACE PART IN FIXTURE'
                    : 'IDLE · NOT INSPECTING'}
                </span>
              </div>
            </div>

            {/* 3. Sequential 4-Camera Audit Checklist (CAM-1 -> CAM-4) */}
            <div>
              <div
                className="font-mono"
                style={{
                  fontSize: 10,
                  letterSpacing: '0.1em',
                  color: PALETTE.textMuted,
                  marginBottom: 8,
                }}
              >
                4-POINT SEQUENCE
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {SABRE_CHECKPOINTS.map((cp, idx) => {
                  const r = checkpointResults[cp.id];
                  const cam = slots[cp.cameraSlot];
                  const isCur = isInspecting && idx === activeStepIndex;
                  const isPass = r?.status === 'PASS';
                  const isFail = r?.status === 'FAIL';
                  return (
                    <div
                      key={cp.id}
                      style={{
                        padding: '9px 11px',
                        borderRadius: 7,
                        background: isCur
                          ? PALETTE.redSoft
                          : isPass
                          ? 'rgba(16, 185, 129, 0.08)'
                          : isFail
                          ? 'rgba(225, 29, 72, 0.12)'
                          : 'rgba(255,255,255,0.02)',
                        border: `1px solid ${
                          isCur
                            ? PALETTE.red
                            : isPass
                            ? 'rgba(16, 185, 129, 0.4)'
                            : isFail
                            ? 'rgba(225, 29, 72, 0.45)'
                            : PALETTE.hairline
                        }`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: PALETTE.textPrimary, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {cp.shortName}
                        </div>
                        <div className="font-mono" style={{ fontSize: 10, color: PALETTE.textMuted, marginTop: 1 }}>
                          {cp.cameraSlot} · {cam?.camera?.connected ? CLASS_TEXT[cam.class_name] || cam.class_name : 'Offline'}
                        </div>
                      </div>
                      <span
                        className="font-mono"
                        style={{
                          fontSize: 10.5,
                          fontWeight: 700,
                          color: isPass
                            ? PALETTE.greenText
                            : isFail || isCur
                            ? PALETTE.redText
                            : PALETTE.textMuted,
                          flexShrink: 0,
                        }}
                      >
                        {isPass
                          ? `PASS`
                          : isFail
                          ? `FAIL`
                          : isCur
                          ? `${Math.round(stepProgress * 100)}%`
                          : `0${idx + 1}`}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 4. Shift KPI & Operator Footer */}
          <div style={{ borderTop: `1px solid ${PALETTE.hairline}`, paddingTop: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
              <div style={{ padding: '8px 6px', borderRadius: 6, background: 'rgba(255,255,255,0.025)', textAlign: 'center' }}>
                <div className="font-mono" style={{ fontSize: 9, color: PALETTE.textMuted }}>PASS</div>
                <div className="font-mono" style={{ fontSize: 15, fontWeight: 700, color: PALETTE.greenText, marginTop: 2 }}>
                  {summary?.passedCount ?? 0}
                </div>
              </div>
              <div style={{ padding: '8px 6px', borderRadius: 6, background: 'rgba(255,255,255,0.025)', textAlign: 'center' }}>
                <div className="font-mono" style={{ fontSize: 9, color: PALETTE.textMuted }}>NC</div>
                <div className="font-mono" style={{ fontSize: 15, fontWeight: 700, color: PALETTE.redText, marginTop: 2 }}>
                  {summary?.failedCount ?? 0}
                </div>
              </div>
              <div style={{ padding: '8px 6px', borderRadius: 6, background: 'rgba(255,255,255,0.025)', textAlign: 'center' }}>
                <div className="font-mono" style={{ fontSize: 9, color: PALETTE.textMuted }}>FPY</div>
                <div className="font-mono" style={{ fontSize: 15, fontWeight: 700, color: PALETTE.textPrimary, marginTop: 2 }}>
                  {summary ? `${summary.firstPassYieldPct.toFixed(0)}%` : '--'}
                </div>
              </div>
            </div>
            <div className="font-mono" style={{ fontSize: 10.5, color: PALETTE.textMuted, display: 'flex', justifyContent: 'space-between' }}>
              <span>{summary?.activeSession?.operatorName || currentUser?.fullName || 'Operator'}</span>
              <span>{summary?.activeSession?.shiftName || summary?.currentShift || 'Shift'}</span>
            </div>
          </div>
        </aside>
      </div>

      {/* SLEEK FROSTED 2D MATRIX SCAN CONFIRMATION OVERLAY (1.6s — Unmistakable, Refined) */}
      {scanDoneToast && !activeLock && (
        <div
          style={{
            position: 'fixed',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 75,
            background: 'rgba(7, 30, 23, 0.94)',
            backdropFilter: 'blur(14px)',
            border: `2px solid ${PALETTE.green}`,
            borderRadius: 12,
            padding: '20px 32px',
            boxShadow: '0 24px 64px rgba(0, 0, 0, 0.72)',
            display: 'flex',
            alignItems: 'center',
            gap: 16,
            pointerEvents: 'none',
          }}
        >
          <CheckCircle2 size={32} color={PALETTE.green} strokeWidth={2} />
          <div>
            <div style={{ fontSize: 12, fontWeight: 700, color: PALETTE.greenText, letterSpacing: '0.12em' }}>
              2D DATA MATRIX SCANNED
            </div>
            <div className="font-mono" style={{ fontSize: 22, fontWeight: 700, color: '#FFFFFF', marginTop: 3 }}>
              {scanDoneToast}
            </div>
          </div>
        </div>
      )}

      {/* MINIMALIST FULL-SCREEN PASS / BLOCKED VERDICT */}
      {verdictScreen && !activeLock && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: verdictScreen.type === 'DENIED' ? PALETTE.redSurface : PALETTE.greenSurface,
            border: `6px solid ${verdictScreen.type === 'DENIED' ? PALETTE.red : PALETTE.green}`,
            color: PALETTE.textPrimary,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
            zIndex: 80,
          }}
        >
          <div
            style={{
              fontSize: 76,
              fontWeight: 700,
              letterSpacing: '-0.03em',
              lineHeight: 1,
              color: verdictScreen.type === 'DENIED' ? PALETTE.redText : PALETTE.greenText,
            }}
          >
            {verdictScreen.type === 'PASS'
              ? 'PASS'
              : verdictScreen.type === 'CLEARED'
              ? 'ALREADY CLEARED'
              : 'DENIED'}
          </div>
          <div className="font-mono" style={{ fontSize: 20, color: '#FFFFFF' }}>
            {verdictScreen.serial}
          </div>
          <div className="font-mono" style={{ fontSize: 12, letterSpacing: '0.14em', color: PALETTE.textMuted }}>
            {verdictScreen.detail}
          </div>
        </div>
      )}

      {/* MINIMALIST FULL-SCREEN NC LOCKDOWN (Shows ALL Failed Checkpoints Cleanly) */}
      {activeLock && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: PALETTE.redSurface,
            border: `6px solid ${PALETTE.red}`,
            color: PALETTE.textPrimary,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 32,
            gap: 16,
            zIndex: 90,
            overflowY: 'auto',
          }}
        >
          <Lock size={34} strokeWidth={1.6} color={PALETTE.red} />
          <div style={{ fontSize: 54, fontWeight: 700, letterSpacing: '-0.03em', lineHeight: 1 }}>
            LINE STOP · NC
          </div>
          <div className="font-mono" style={{ fontSize: 12, color: PALETTE.redText, letterSpacing: '0.1em' }}>
            {lockDefectList.length} DEFECT{lockDefectList.length === 1 ? '' : 'S'} FOUND · {activeLock.ncCode} · {activeLock.dataMatrix}
          </div>

          <div
            style={{
              width: '100%',
              maxWidth: 680,
              display: 'grid',
              gridTemplateColumns: lockDefectList.length > 1 ? 'repeat(auto-fit, minmax(260px, 1fr))' : '1fr',
              gap: 10,
              marginTop: 4,
            }}
          >
            {lockDefectList.map((defectName, i) => (
              <div
                key={`${defectName}-${i}`}
                style={{
                  background: 'rgba(10, 10, 10, 0.58)',
                  border: `1px solid rgba(225, 29, 72, 0.45)`,
                  borderLeft: `4px solid ${PALETTE.red}`,
                  borderRadius: 8,
                  padding: '12px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <span className="font-mono" style={{ fontSize: 12, fontWeight: 700, color: PALETTE.redText }}>
                  0{i + 1}
                </span>
                <div style={{ fontSize: 14, fontWeight: 600, color: '#FFFFFF' }}>
                  {defectName}
                </div>
              </div>
            ))}
          </div>

          {lastSubmittedCheckpoints.length > 0 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              {lastSubmittedCheckpoints.map((item) => (
                <span
                  key={item.slot}
                  className="font-mono"
                  style={{
                    padding: '4px 9px',
                    borderRadius: 5,
                    fontSize: 11,
                    fontWeight: 600,
                    background: item.status === 'PASS' ? PALETTE.greenSoft : PALETTE.redSoft,
                    border: `1px solid ${item.status === 'PASS' ? PALETTE.green : PALETTE.red}`,
                    color: item.status === 'PASS' ? PALETTE.greenText : PALETTE.redText,
                  }}
                >
                  {item.slot} · {item.status} ({Math.round(item.conf * 100)}%)
                </span>
              ))}
            </div>
          )}

          <form
            onSubmit={handleUnlock}
            className="quad-unlock-form"
            style={{
              marginTop: 8,
              width: '100%',
              maxWidth: 680,
              background: 'rgba(10, 10, 10, 0.55)',
              border: `1px solid ${PALETTE.hairline}`,
              borderRadius: 10,
              padding: 16,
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
              style={{ minHeight: 38, background: '#FFFFFF', color: PALETTE.redSurface, fontWeight: 700, gap: 6 }}
            >
              <Unlock size={14} /> {clearing ? '...' : 'CLEAR'}
            </button>
          </form>
          {clearErr && <div className="font-mono" style={{ fontSize: 12, color: PALETTE.redText }}>{clearErr}</div>}
        </div>
      )}

      {/* Manual 2D Data Matrix Entry Modal */}
      {showManualScan && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.78)',
            backdropFilter: 'blur(6px)',
            zIndex: 85,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
          onClick={() => setShowManualScan(false)}
        >
          <div
            style={{
              width: '100%',
              maxWidth: 400,
              background: PALETTE.surface,
              border: `1px solid ${PALETTE.hairline}`,
              borderRadius: 12,
              padding: 22,
              color: PALETTE.textPrimary,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ScanBarcode size={16} color={PALETTE.green} />
                <span style={{ fontSize: 14, fontWeight: 600 }}>Enter 2D Data Matrix</span>
              </div>
              <button
                type="button"
                onClick={() => setShowManualScan(false)}
                style={{ background: 'none', border: 'none', color: PALETTE.textMuted, cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (manualScanVal.trim()) startSerial(manualScanVal);
              }}
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <input
                type="text"
                autoFocus
                className="input input-mono"
                placeholder="CIE-6443124-261219-001"
                value={manualScanVal}
                onChange={(e) => setManualScanVal(e.target.value)}
                style={{ minHeight: 40, background: PALETTE.bg, color: PALETTE.textPrimary, border: `1px solid ${PALETTE.hairline}` }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => setShowManualScan(false)}
                  style={{
                    background: 'transparent',
                    color: PALETTE.textMuted,
                    border: `1px solid ${PALETTE.hairline}`,
                    borderRadius: 6,
                    padding: '8px 14px',
                    fontSize: 12,
                    cursor: 'pointer',
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!manualScanVal.trim()}
                  style={{
                    background: PALETTE.green,
                    color: '#042218',
                    border: 'none',
                    borderRadius: 6,
                    padding: '8px 16px',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: manualScanVal.trim() ? 'pointer' : 'not-allowed',
                    opacity: manualScanVal.trim() ? 1 : 0.45,
                  }}
                >
                  Start Inspection
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* End Shift / RFID Tap-Out Modal */}
      {showTapOutModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0, 0, 0, 0.78)',
            backdropFilter: 'blur(6px)',
            zIndex: 85,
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
              maxWidth: 400,
              background: PALETTE.surface,
              border: `1px solid ${PALETTE.hairline}`,
              borderRadius: 12,
              padding: 22,
              color: PALETTE.textPrimary,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Nfc size={16} color={PALETTE.sand} />
                <span style={{ fontSize: 14, fontWeight: 600 }}>End Shift / RFID Tap-Out</span>
              </div>
              <button
                type="button"
                onClick={() => setShowTapOutModal(false)}
                style={{ background: 'none', border: 'none', color: PALETTE.textMuted, cursor: 'pointer' }}
              >
                <X size={16} />
              </button>
            </div>
            <p style={{ fontSize: 12, color: PALETTE.textMuted, margin: '0 0 14px', lineHeight: 1.5 }}>
              Tap your RFID card to sign out of <strong style={{ color: PALETTE.textPrimary }}>{summary?.activeSession?.shiftName || 'your shift'}</strong>,
              or tap the next operator&apos;s badge to hand over immediately.
            </p>
            <form onSubmit={handleEndShiftLogout} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                type="text"
                autoFocus
                className="input input-mono"
                placeholder="Tap RFID / NFC badge..."
                value={tapOutBadge}
                onChange={(e) => setTapOutBadge(e.target.value)}
                style={{ minHeight: 40, background: PALETTE.bg, color: PALETTE.textPrimary, border: `1px solid ${PALETTE.hairline}` }}
              />
              {tapOutErr && <div style={{ fontSize: 12, color: PALETTE.redText }}>{tapOutErr}</div>}
              <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  disabled={tapOutBusy}
                  onClick={() => handleEndShiftLogout()}
                  style={{
                    background: PALETTE.red,
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: 6,
                    padding: '8px 14px',
                    fontSize: 12,
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  {tapOutBusy ? 'Signing Out...' : 'Sign Out'}
                </button>
                <button
                  type="submit"
                  disabled={tapOutBusy || !tapOutBadge.trim()}
                  style={{
                    background: PALETTE.textPrimary,
                    color: PALETTE.bg,
                    border: 'none',
                    borderRadius: 6,
                    padding: '8px 16px',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: tapOutBusy || !tapOutBadge.trim() ? 'not-allowed' : 'pointer',
                    opacity: tapOutBusy || !tapOutBadge.trim() ? 0.45 : 1,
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
