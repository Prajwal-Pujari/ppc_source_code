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
  AlertTriangle,
  Radio,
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
const STEP_SWITCH_BEAT_MS = 450; // Crisp visual pause between CAM-1 -> CAM-2 -> CAM-3 -> CAM-4

const CLASS_TEXT: Record<string, string> = {
  thread_present: 'THREAD OK',
  thread_missing: 'THREAD MISSING',
  hole_present: 'HOLE OK',
  hole_missing: 'HOLE MISSING',
  wrong_part: 'WRONG PART',
  background: 'NO FEATURE',
  standby: 'STANDBY',
  threaded: 'THREAD OK',
  plain: 'HOLE OK',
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

function playShopFloorTone(type: 'scan' | 'pass' | 'fail' | 'complete' | 'alarm') {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const beep = (freq: number, start: number, dur: number, vol = 0.09, wave: OscillatorType = 'sine') => {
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
      beep(880, 0, 0.09, 0.09);
      beep(1174, 0.1, 0.13, 0.09);
    } else if (type === 'pass') {
      beep(920, 0, 0.12, 0.08);
    } else if (type === 'fail') {
      beep(320, 0, 0.18, 0.11, 'sawtooth');
    } else if (type === 'complete') {
      beep(784, 0, 0.11, 0.09);
      beep(988, 0.12, 0.11, 0.09);
      beep(1318, 0.24, 0.22, 0.1);
    } else if (type === 'alarm') {
      beep(280, 0, 0.22, 0.14, 'sawtooth');
      beep(210, 0.26, 0.34, 0.14, 'sawtooth');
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

  // Shift Tap-Out Modal
  const [showTapOutModal, setShowTapOutModal] = useState(false);
  const [tapOutBadge, setTapOutBadge] = useState('');
  const [tapOutBusy, setTapOutBusy] = useState(false);
  const [tapOutErr, setTapOutErr] = useState<string | null>(null);

  // Manual 2D Scan Modal (backup if testing without USB scanner)
  const [showManualScan, setShowManualScan] = useState(false);
  const [manualScanVal, setManualScanVal] = useState('');

  // Live Engine & MES State
  const [engineOnline, setEngineOnline] = useState(false);
  const [slots, setSlots] = useState<Record<string, OpticalLiveState>>({});
  const [summary, setSummary] = useState<VisionSummaryResponse | null>(null);
  const [activeLock, setActiveLock] = useState<VisionNcEscalation | null>(null);

  // Sequential 4-Camera Inspection Cycle State (CAM-1 -> CAM-2 -> CAM-3 -> CAM-4)
  const [activeSerial, setActiveSerial] = useState<string | null>(null);
  const [scanDoneFlash, setScanDoneFlash] = useState<string | null>(null);
  const [fixtureSeated, setFixtureSeated] = useState(false);
  const [restSecsLeft, setRestSecsLeft] = useState(0);
  const [activeStepIndex, setActiveStepIndex] = useState(0);
  const [stepProgress, setStepProgress] = useState(0); // 0..1 on currently active camera
  const [stepProgressTone, setStepProgressTone] = useState<'idle' | 'pass' | 'fail'>('idle');
  const [stepHint, setStepHint] = useState<string>('READY · SCAN 2D DATA MATRIX');
  const [checkpointResults, setCheckpointResults] = useState<Record<string, CheckpointResultEntry>>({});
  const [lastSubmittedCheckpoints, setLastSubmittedCheckpoints] = useState<
    Array<{ slot: string; name: string; status: 'PASS' | 'FAIL'; aiClass: string; conf: number }>
  >([]);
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
  const stepCooldownUntilRef = useRef<number>(0);
  const stableSinceRef = useRef<number | null>(null);
  const dwellRef = useRef<{ passStart: number | null; failStart: number | null }>({ passStart: null, failStart: null });
  const submittingRef = useRef(false);
  const lastSerialRef = useRef<{ serial: string; at: number }>({ serial: '', at: 0 });
  const scanFlashTimerRef = useRef<number | null>(null);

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
    setRestSecsLeft(0);
    setActiveStepIndex(0);
    setStepProgress(0);
    setStepProgressTone('idle');
    setStepHint('READY · SCAN 2D DATA MATRIX');
    setCheckpointResults({});
    dwellRef.current = { passStart: null, failStart: null };
    stableSinceRef.current = null;
    stepCooldownUntilRef.current = 0;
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
            playShopFloorTone('pass');
            flashVerdict({ type: 'CLEARED', serial, detail: 'ALREADY CLEARED (ALL GREEN)' }, 3000);
          } else {
            playShopFloorTone('alarm');
            flashVerdict({ type: 'DENIED', serial, detail: hist.decisionTitle.toUpperCase() }, 3500);
          }
          return;
        }
      } catch {
        // Proceed if lookup transient fails; backend submit enforces gate too
      }

      playShopFloorTone('scan');
      if (scanFlashTimerRef.current) window.clearTimeout(scanFlashTimerRef.current);
      setScanDoneFlash(serial);
      scanFlashTimerRef.current = window.setTimeout(() => setScanDoneFlash(null), 1800);

      const savedRest = Number(localStorage.getItem('aqs_vision_step_rest_sec') || '3');
      const restSec = Number.isFinite(savedRest) ? Math.max(0, Math.min(12, savedRest)) : 3;
      const restMs = restSec * 1000;
      graceUntilRef.current = Date.now() + restMs;
      stepCooldownUntilRef.current = 0;
      stableSinceRef.current = null;
      dwellRef.current = { passStart: null, failStart: null };
      setFixtureSeated(false);
      setRestSecsLeft(restSec);
      setActiveStepIndex(0);
      setStepProgress(0);
      setStepProgressTone('idle');
      setStepHint(restSec > 0 ? `2D SCANNED — PLACE PART IN FIXTURE (${restSec}s)` : '2D SCANNED — SEAT PART IN FIXTURE');
      setCheckpointResults({});
      setLastSubmittedCheckpoints([]);
      setActiveSerial(serial);
      setShowManualScan(false);
      setManualScanVal('');
    },
    [activeLock, resetCycle, flashVerdict]
  );

  // Global 24/7 Zero-Click USB 2D Barcode Scanner Listener
  useEffect(() => {
    let buf = '';
    let lastTs = 0;
    const onKey = (e: KeyboardEvent) => {
      if (activeLock || showTapOutModal || showManualScan) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const now = Date.now();
      if (now - lastTs > 85) buf = '';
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

  // 24/7 Live Quad Camera Polling + Strict Sequential 1-by-1 4-Camera Inspection Engine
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

        // Phase A: Part Seating & Stabilization Wait
        if (!fixtureSeated) {
          const secsLeft = Math.max(0, Math.ceil((graceUntilRef.current - now) / 1000));
          setRestSecsLeft(secsLeft);
          const anyPresent = multiCamMode
            ? connectedSlots.some((cp) => data.slots?.[cp.cameraSlot]?.part_present)
            : Boolean(primary?.part_present);
          const allStable = multiCamMode
            ? connectedSlots.every((cp) => data.slots?.[cp.cameraSlot]?.is_stable !== false)
            : primary?.is_stable !== false;

          if (now < graceUntilRef.current) {
            stableSinceRef.current = null;
            setStepHint(`2D SCANNED — POSITION PART IN FIXTURE (${secsLeft}s)`);
            return;
          }
          if (!anyPresent) {
            stableSinceRef.current = null;
            setStepHint('2D SCANNED — PLACE SABRE PART INTO FIXTURE');
            return;
          }
          if (!allStable) {
            stableSinceRef.current = null;
            setStepHint('MOVEMENT DETECTED — HOLD PART STEADY');
            return;
          }
          if (!stableSinceRef.current) stableSinceRef.current = now;
          if (now - stableSinceRef.current < 700) {
            setStepHint('PART SEATED — LOCKING OPTICAL FOCUS...');
            return;
          }
          setFixtureSeated(true);
          setRestSecsLeft(0);
          setActiveStepIndex(0);
          dwellRef.current = { passStart: null, failStart: null };
          setStepHint(`INSPECTING STEP 1/${SABRE_CHECKPOINTS.length} · ${SABRE_CHECKPOINTS[0].cameraSlot} (${SABRE_CHECKPOINTS[0].shortName.toUpperCase()})`);
          return;
        }

        // Phase B: Sequential 1-by-1 Evaluation (CAM-1 -> CAM-2 -> CAM-3 -> CAM-4)
        // NEVER aborts on first defect — evaluates ALL 4 cameras before raising consolidated NC!
        const currentCp = SABRE_CHECKPOINTS[activeStepIndex];
        if (!currentCp) return;

        // Inter-step transition cooldown
        if (now < stepCooldownUntilRef.current) {
          const waitSec = Math.max(0, Math.ceil((stepCooldownUntilRef.current - now) / 1000));
          setStepProgress(0);
          setStepProgressTone('idle');
          setStepHint(
            multiCamMode
              ? `ADVANCING TO ${currentCp.cameraSlot} · ${currentCp.shortName.toUpperCase()}...`
              : `NEXT CHECKPOINT (${waitSec}s) — POSITION ${currentCp.shortName.toUpperCase()}`
          );
          return;
        }

        const cam = multiCamMode ? data.slots?.[currentCp.cameraSlot] : primary;
        if (!cam || !cam.camera?.connected) {
          dwellRef.current = { passStart: null, failStart: null };
          setStepProgress(0);
          setStepProgressTone('idle');
          setStepHint(`${currentCp.cameraSlot} DISCONNECTED — WAITING FOR CAMERA`);
          return;
        }

        if (cam.is_stable === false) {
          dwellRef.current = { passStart: null, failStart: null };
          setStepProgress(0);
          setStepProgressTone('idle');
          setStepHint(`${currentCp.cameraSlot} MOTION DETECTED — HOLD STEADY`);
          return;
        }

        if (cam.is_wrong_part || cam.class_name === 'wrong_part' || (cam.part_identity?.enabled && !cam.part_identity?.is_verified)) {
          dwellRef.current = { passStart: null, failStart: null };
          setStepProgress(0);
          setStepProgressTone('fail');
          setStepHint(`WRONG PART ON ${currentCp.cameraSlot} — PRESENT SABRE HOUSING`);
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
          setStepHint(
            `INSPECTING ${currentCp.cameraSlot} (${activeStepIndex + 1}/${SABRE_CHECKPOINTS.length}) · VERIFYING OK ${Math.round(prog * 100)}%`
          );
          if (prog >= 1) finalizedStatus = 'PASS';
        } else if (isFail) {
          dwellRef.current.passStart = null;
          if (!dwellRef.current.failStart) dwellRef.current.failStart = now;
          const prog = Math.min(1, (now - dwellRef.current.failStart) / FAIL_HOLD_MS);
          setStepProgress(prog);
          setStepProgressTone('fail');
          setStepHint(
            `INSPECTING ${currentCp.cameraSlot} (${activeStepIndex + 1}/${SABRE_CHECKPOINTS.length}) · DEFECT DETECTED ${Math.round(prog * 100)}%`
          );
          if (prog >= 1) finalizedStatus = 'FAIL';
        } else {
          dwellRef.current = { passStart: null, failStart: null };
          setStepProgress(0);
          setStepProgressTone('idle');
          setStepHint(
            `INSPECTING ${currentCp.cameraSlot} (${activeStepIndex + 1}/${SABRE_CHECKPOINTS.length}) · ANALYZING ${currentCp.shortName.toUpperCase()}...`
          );
        }

        if (!finalizedStatus) return;

        // Lock this camera's verdict (PASS or FAIL)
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

        // Still more cameras left? Advance to next camera even if this one FAILED!
        if (activeStepIndex < SABRE_CHECKPOINTS.length - 1) {
          playShopFloorTone(finalizedStatus === 'PASS' ? 'pass' : 'fail');
          const nextIdx = activeStepIndex + 1;
          setActiveStepIndex(nextIdx);
          if (multiCamMode) {
            stepCooldownUntilRef.current = now + STEP_SWITCH_BEAT_MS;
          } else {
            const savedRest = Number(localStorage.getItem('aqs_vision_step_rest_sec') || '4');
            const restMs = (Number.isFinite(savedRest) ? Math.max(1, savedRest) : 4) * 1000;
            stepCooldownUntilRef.current = now + restMs;
          }
          return;
        }

        // Phase C: ALL 4 CAMERAS COMPLETE -> Build Consolidated Result & Raise NC (with ALL defects) if any failed!
        submittingRef.current = true;
        setStepHint('ALL 4 CAMERAS COMPLETE · SAVING AUDIT TO MES...');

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
            playShopFloorTone('alarm');
            setActiveLock(res.escalation || null);
          } else {
            playShopFloorTone('complete');
            flashVerdict({ type: 'PASS', serial: activeSerial, detail: '4 / 4 CAMERAS VERIFIED · ALL OK' }, 2800);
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

  // Machine Status Derivation for Unmistakable Shop-Floor Industrial Visuals
  const isActivelyInspecting = Boolean(activeSerial && fixtureSeated && !activeLock && !verdictScreen);
  const isWaitingForPart = Boolean(activeSerial && !fixtureSeated && !activeLock && !verdictScreen);
  const completedCount = Object.keys(checkpointResults).length;
  const failedSoFar = Object.values(checkpointResults).filter((r) => r.status === 'FAIL').length;

  const outerFrameColor = activeLock
    ? '#DC2626'
    : isActivelyInspecting
    ? '#DC2626' // BOLD SHOP-FLOOR RED BORDER WHILE INSPECTING!
    : isWaitingForPart
    ? '#F59E0B'
    : '#262421';

  const lockDefectList = (activeLock?.missingOperationName || '')
    .split(' + ')
    .map((s) => s.trim())
    .filter(Boolean);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        background: '#0D0C0B',
        color: '#F5F2ED',
        display: 'flex',
        flexDirection: 'column',
        zIndex: 50,
        fontFamily: 'Inter, -apple-system, sans-serif',
        border: `6px solid ${outerFrameColor}`,
        boxShadow: isActivelyInspecting
          ? 'inset 0 0 38px rgba(220, 38, 38, 0.42)'
          : isWaitingForPart
          ? 'inset 0 0 24px rgba(245, 158, 11, 0.25)'
          : 'none',
        boxSizing: 'border-box',
        transition: 'border-color 0.2s ease, box-shadow 0.25s ease',
      }}
    >
      {/* Inline Keyframes for Shop-Floor Active Red Pulse */}
      <style>{`
        @keyframes aqsRedPulse {
          0%, 100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.72), inset 0 0 24px rgba(220, 38, 38, 0.28); }
          50% { box-shadow: 0 0 24px 3px rgba(239, 68, 68, 0.42), inset 0 0 34px rgba(220, 38, 38, 0.48); }
        }
        @keyframes aqsDotBlink {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.35; transform: scale(0.82); }
        }
      `}</style>

      {/* Top Industrial HMI Header Bar */}
      <div
        className="quad-header"
        style={{
          minHeight: 48,
          padding: '6px 14px',
          background: '#161513',
          borderBottom: '1px solid rgba(255,255,255,0.09)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <Link
            to="/pqc/auto-vision-inspection"
            style={{ color: '#A39C92', display: 'inline-flex', alignItems: 'center', gap: 6, textDecoration: 'none', fontSize: 12 }}
          >
            <ArrowLeft size={14} /> AQS-Vision
          </Link>
          <span style={{ opacity: 0.2 }}>|</span>
          <span style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.07em', color: '#FAF8F5' }}>
            AQS-VISION · 4-CAM OPTICAL CELL
          </span>
          <span
            className="font-mono"
            style={{
              fontSize: 10,
              padding: '2px 8px',
              borderRadius: 4,
              background: engineOnline ? 'rgba(34, 197, 94, 0.16)' : 'rgba(239, 68, 68, 0.2)',
              color: engineOnline ? '#86EFAC' : '#FCA5A5',
              border: `1px solid ${engineOnline ? 'rgba(34, 197, 94, 0.35)' : 'rgba(239, 68, 68, 0.4)'}`,
            }}
          >
            {engineOnline ? '4-CAM ENGINE ONLINE' : 'ENGINE OFFLINE'}
          </span>
        </div>

        <div className="font-mono" style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 11, flexWrap: 'wrap' }}>
          <span style={{ color: '#C49590' }}>
            {summary?.activeSession?.operatorName || currentUser?.fullName || 'NO BADGE'}
            {summary?.activeSession?.shiftName ? ` · ${summary.activeSession.shiftName}` : ''}
          </span>
          <span style={{ color: '#4ADE80', fontWeight: 700 }}>PASS {summary?.passedCount ?? 0}</span>
          <span style={{ color: '#F87171', fontWeight: 700 }}>NC {summary?.failedCount ?? 0}</span>
          <span style={{ color: '#D6CFC5' }}>{summary ? `${summary.firstPassYieldPct.toFixed(1)}%` : '--'}</span>

          {!activeSerial && !activeLock && (
            <button
              type="button"
              onClick={() => setShowManualScan(true)}
              style={{
                background: 'rgba(255,255,255,0.07)',
                border: '1px solid rgba(255,255,255,0.16)',
                color: '#F5F2ED',
                borderRadius: 6,
                padding: '4px 9px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
              title="Enter 2D Data Matrix manually if testing without scanner"
            >
              <ScanBarcode size={12} /> Manual 2D
            </button>
          )}

          {activeSerial && !activeLock && (
            <button
              type="button"
              onClick={resetCycle}
              style={{
                background: 'rgba(245, 158, 11, 0.16)',
                border: '1px solid rgba(245, 158, 11, 0.45)',
                color: '#FDE68A',
                borderRadius: 6,
                padding: '4px 9px',
                fontSize: 11,
                fontWeight: 600,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
              title="Cancel current part cycle and return to 2D Scan Ready"
            >
              <RotateCcw size={12} /> Cancel Part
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

      {/* SHOP-FLOOR LIVE MACHINE STATE & 2D SCAN STATUS STRIP (Readable from 15 ft away!) */}
      <div
        style={{
          padding: '8px 14px',
          background: isActivelyInspecting
            ? 'linear-gradient(90deg, rgba(153, 27, 27, 0.92), rgba(185, 28, 28, 0.88), rgba(127, 29, 29, 0.92))'
            : isWaitingForPart
            ? 'linear-gradient(90deg, rgba(120, 53, 15, 0.85), rgba(146, 64, 14, 0.82))'
            : '#1B1917',
          borderBottom: isActivelyInspecting
            ? '2px solid #EF4444'
            : isWaitingForPart
            ? '2px solid #F59E0B'
            : '1px solid rgba(255,255,255,0.08)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        {/* Left: 2D Data Matrix Scan Status */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <div
            className="font-mono"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 12px',
              borderRadius: 7,
              background: activeSerial ? '#14532D' : 'rgba(255,255,255,0.07)',
              border: activeSerial ? '1.5px solid #4ADE80' : '1.5px solid rgba(255,255,255,0.16)',
              color: activeSerial ? '#DCFCE7' : '#D6CFC5',
              fontSize: 12,
              fontWeight: 700,
              letterSpacing: '0.04em',
            }}
          >
            {activeSerial ? <CheckCircle2 size={15} color="#4ADE80" /> : <ScanBarcode size={15} color="#F59E0B" />}
            {activeSerial ? `2D SCAN DONE · ${activeSerial}` : '2D MATRIX: WAITING FOR SCAN'}
          </div>

          {/* Center: Clear INSPECTING vs NOT INSPECTING Lamp */}
          <div
            className="font-mono"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 13px',
              borderRadius: 7,
              background: isActivelyInspecting
                ? '#7F1D1D'
                : isWaitingForPart
                ? 'rgba(245, 158, 11, 0.22)'
                : 'rgba(255,255,255,0.05)',
              border: isActivelyInspecting
                ? '1.5px solid #FCA5A5'
                : isWaitingForPart
                ? '1.5px solid #FBBF24'
                : '1px solid rgba(255,255,255,0.12)',
              color: '#FFFFFF',
              fontSize: 12,
              fontWeight: 800,
              letterSpacing: '0.06em',
            }}
          >
            <span
              style={{
                width: 9,
                height: 9,
                borderRadius: '50%',
                background: isActivelyInspecting ? '#FF3B30' : isWaitingForPart ? '#FBBF24' : '#78716C',
                boxShadow: isActivelyInspecting ? '0 0 10px #FF3B30' : 'none',
                animation: isActivelyInspecting || isWaitingForPart ? 'aqsDotBlink 0.9s infinite' : 'none',
              }}
            />
            {isActivelyInspecting
              ? `INSPECTING LIVE · STEP ${activeStepIndex + 1}/4 (${SABRE_CHECKPOINTS[activeStepIndex]?.cameraSlot})`
              : isWaitingForPart
              ? restSecsLeft > 0
                ? `NOT INSPECTING YET · PLACE PART (${restSecsLeft}s)`
                : 'NOT INSPECTING YET · SEAT PART IN FIXTURE'
              : 'IDLE · NOT INSPECTING'}
          </div>
        </div>

        {/* Right: 4-Camera Sequential Step Tracker (1 -> 2 -> 3 -> 4) */}
        <div className="font-mono" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
          {SABRE_CHECKPOINTS.map((cp, idx) => {
            const r = checkpointResults[cp.id];
            const isCurrent = isActivelyInspecting && idx === activeStepIndex;
            const bg = r?.status === 'PASS'
              ? '#166534'
              : r?.status === 'FAIL'
              ? '#991B1B'
              : isCurrent
              ? '#DC2626'
              : 'rgba(0,0,0,0.35)';
            const bdr = r?.status === 'PASS'
              ? '#4ADE80'
              : r?.status === 'FAIL'
              ? '#FCA5A5'
              : isCurrent
              ? '#FFFFFF'
              : 'rgba(255,255,255,0.16)';
            return (
              <div
                key={cp.id}
                style={{
                  padding: '4px 9px',
                  borderRadius: 6,
                  background: bg,
                  border: `1.5px solid ${bdr}`,
                  color: '#FFFFFF',
                  fontSize: 10.5,
                  fontWeight: 700,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                  opacity: !activeSerial || (!r && !isCurrent) ? 0.65 : 1,
                }}
              >
                {r?.status === 'PASS' ? (
                  <Check size={11} color="#86EFAC" />
                ) : r?.status === 'FAIL' ? (
                  <X size={11} color="#FECACA" />
                ) : isCurrent ? (
                  <Radio size={11} color="#FFF" />
                ) : (
                  <span>{idx + 1}.</span>
                )}
                <span>{cp.cameraSlot}</span>
              </div>
            );
          })}
          {activeSerial && (
            <span
              style={{
                marginLeft: 4,
                padding: '4px 8px',
                borderRadius: 6,
                background: failedSoFar > 0 ? '#7F1D1D' : 'rgba(0,0,0,0.35)',
                border: `1px solid ${failedSoFar > 0 ? '#F87171' : 'rgba(255,255,255,0.15)'}`,
                color: failedSoFar > 0 ? '#FECACA' : '#E7E5E4',
                fontSize: 10.5,
                fontWeight: 700,
              }}
            >
              {completedCount}/4 · {failedSoFar} NG
            </span>
          )}
        </div>
      </div>

      {/* Operator Live Guidance Line */}
      <div
        className="font-mono"
        style={{
          padding: '5px 14px',
          background: '#121110',
          borderBottom: '1px solid rgba(255,255,255,0.07)',
          fontSize: 11,
          color: isActivelyInspecting ? '#FECACA' : isWaitingForPart ? '#FDE68A' : '#A8A29E',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <span>{stepHint}</span>
        <span style={{ opacity: 0.72 }}>
          ALL 4 CAMERAS CHECKED ONE-BY-ONE BEFORE FINAL PASS / NC
        </span>
      </div>

      {/* 2x2 Industrial Shop-Floor Quad Camera Grid */}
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
        {SABRE_CHECKPOINTS.map((cp, idx) => {
          const cam = slots[cp.cameraSlot];
          const res = checkpointResults[cp.id];
          const connected = Boolean(engineOnline && cam?.camera?.connected);
          const isPass = res?.status === 'PASS';
          const isFail = res?.status === 'FAIL';
          const isActiveCam = isActivelyInspecting && idx === activeStepIndex;
          const isQueued = Boolean(activeSerial && !res && !isActiveCam);

          const borderColor = isActiveCam
            ? '#EF4444' // BOLD RED ACTIVE INSPECTING TILE
            : isFail
            ? '#DC2626'
            : isPass
            ? '#22C55E'
            : 'rgba(255,255,255,0.12)';

          const borderWidth = isActiveCam ? 4 : isPass || isFail ? 3 : 1.5;

          return (
            <div
              key={cp.id}
              style={{
                position: 'relative',
                background: '#151412',
                borderRadius: 10,
                overflow: 'hidden',
                border: `${borderWidth}px solid ${borderColor}`,
                boxShadow: isActiveCam
                  ? '0 0 22px rgba(239, 68, 68, 0.45), inset 0 0 24px rgba(220, 38, 38, 0.25)'
                  : isFail
                  ? 'inset 0 0 26px rgba(220, 38, 38, 0.3)'
                  : isPass
                  ? 'inset 0 0 20px rgba(34, 197, 94, 0.22)'
                  : 'none',
                animation: isActiveCam ? 'aqsRedPulse 1.3s ease-in-out infinite' : 'none',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transition: 'border-color 0.2s ease, box-shadow 0.2s ease',
              }}
            >
              {engineOnline ? (
                <img
                  src={`${engineUrl}/api/cameras/${cp.cameraSlot}/stream?quality=76`}
                  alt={cp.cameraSlot}
                  style={{
                    width: '100%',
                    height: '100%',
                    objectFit: 'contain',
                    display: 'block',
                    opacity: isQueued && isActivelyInspecting ? 0.58 : 1,
                    transition: 'opacity 0.2s ease',
                  }}
                />
              ) : (
                <div className="font-mono" style={{ fontSize: 12, color: '#706A61' }}>
                  {cp.cameraSlot} · ENGINE OFFLINE
                </div>
              )}

              {/* Industrial Laser Corner Brackets on Currently Inspecting Camera */}
              {isActiveCam && (
                <div style={{ position: 'absolute', inset: 10, pointerEvents: 'none' }}>
                  <span style={{ position: 'absolute', top: 0, left: 0, width: 26, height: 26, borderTop: '4px solid #EF4444', borderLeft: '4px solid #EF4444' }} />
                  <span style={{ position: 'absolute', top: 0, right: 0, width: 26, height: 26, borderTop: '4px solid #EF4444', borderRight: '4px solid #EF4444' }} />
                  <span style={{ position: 'absolute', bottom: 0, left: 0, width: 26, height: 26, borderBottom: '4px solid #EF4444', borderLeft: '4px solid #EF4444' }} />
                  <span style={{ position: 'absolute', bottom: 0, right: 0, width: 26, height: 26, borderBottom: '4px solid #EF4444', borderRight: '4px solid #EF4444' }} />
                </div>
              )}

              {/* Top-Left Camera Slot & Checkpoint Label */}
              <div
                className="font-mono"
                style={{
                  position: 'absolute',
                  top: 12,
                  left: 12,
                  padding: '5px 10px',
                  borderRadius: 6,
                  background: isActiveCam ? '#B91C1C' : 'rgba(15, 14, 13, 0.86)',
                  border: `1px solid ${isActiveCam ? '#FCA5A5' : 'rgba(255,255,255,0.14)'}`,
                  color: '#FFFFFF',
                  fontSize: 11,
                  fontWeight: 700,
                  letterSpacing: '0.05em',
                }}
              >
                STEP {idx + 1} · {cp.cameraSlot} · {cp.shortName.toUpperCase()}
              </div>

              {/* Top-Right Status Stamp */}
              <div
                className="font-mono"
                style={{
                  position: 'absolute',
                  top: 12,
                  right: 12,
                  padding: '5px 11px',
                  borderRadius: 6,
                  background: isPass
                    ? '#16A34A'
                    : isFail
                    ? '#DC2626'
                    : isActiveCam
                    ? '#DC2626'
                    : 'rgba(15, 14, 13, 0.84)',
                  border: `1px solid ${
                    isPass ? '#86EFAC' : isFail || isActiveCam ? '#FECACA' : 'rgba(255,255,255,0.14)'
                  }`,
                  color: '#FFFFFF',
                  fontSize: 11,
                  fontWeight: 800,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  letterSpacing: '0.06em',
                }}
              >
                {isPass && <Check size={13} />}
                {isFail && <X size={13} />}
                {isActiveCam && (
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      background: '#FFF',
                      animation: 'aqsDotBlink 0.7s infinite',
                    }}
                  />
                )}
                {isPass
                  ? `PASS · ${Math.round((res.conf || 0) * 100)}%`
                  : isFail
                  ? `FAIL · DEFECT`
                  : isActiveCam
                  ? 'INSPECTING NOW'
                  : isQueued
                  ? `QUEUED (#${idx + 1})`
                  : connected
                  ? `${cam?.camera.fps || 0} FPS`
                  : 'OFFLINE'}
              </div>

              {/* Persistent Center-Top Defect Banner on Failed Tiles while other cameras finish */}
              {isFail && (
                <div
                  className="font-mono"
                  style={{
                    position: 'absolute',
                    top: 50,
                    left: '50%',
                    transform: 'translateX(-50%)',
                    padding: '6px 14px',
                    borderRadius: 6,
                    background: 'rgba(185, 28, 28, 0.94)',
                    border: '1.5px solid #FCA5A5',
                    color: '#FFFFFF',
                    fontSize: 11.5,
                    fontWeight: 800,
                    letterSpacing: '0.06em',
                    whiteSpace: 'nowrap',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <AlertTriangle size={13} />
                  {CLASS_TEXT[res.aiClass] || res.aiClass.toUpperCase()} ({Math.round((res.conf || 0) * 100)}%)
                </div>
              )}

              {/* Bottom Telemetry & Live Dwell Progress Bar */}
              <div
                style={{
                  position: 'absolute',
                  bottom: 10,
                  left: 10,
                  right: 10,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 5,
                }}
              >
                {isActiveCam && (
                  <div
                    style={{
                      height: 6,
                      width: '100%',
                      borderRadius: 4,
                      background: 'rgba(0,0,0,0.72)',
                      border: '1px solid rgba(255,255,255,0.18)',
                      overflow: 'hidden',
                    }}
                  >
                    <div
                      style={{
                        height: '100%',
                        width: `${Math.max(4, Math.round(stepProgress * 100))}%`,
                        background:
                          stepProgressTone === 'pass'
                            ? '#22C55E'
                            : stepProgressTone === 'fail'
                            ? '#EF4444'
                            : '#F59E0B',
                        transition: 'width 0.14s linear',
                      }}
                    />
                  </div>
                )}

                <div
                  className="font-mono"
                  style={{
                    padding: '7px 12px',
                    borderRadius: 7,
                    background: 'rgba(15, 14, 13, 0.86)',
                    border: `1px solid ${
                      isActiveCam
                        ? 'rgba(239, 68, 68, 0.55)'
                        : isPass
                        ? 'rgba(34, 197, 94, 0.45)'
                        : isFail
                        ? 'rgba(239, 68, 68, 0.55)'
                        : 'rgba(255,255,255,0.1)'
                    }`,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    fontSize: 11,
                  }}
                >
                  <span
                    style={{
                      color: isFail
                        ? '#FCA5A5'
                        : isPass
                        ? '#86EFAC'
                        : connected && (cam?.class_name === 'thread_missing' || cam?.class_name === 'hole_missing')
                        ? '#FCA5A5'
                        : '#F5F2ED',
                      fontWeight: 700,
                    }}
                  >
                    {connected ? CLASS_TEXT[cam?.class_name || 'standby'] || cam?.class_name : 'STANDBY'}
                  </span>
                  <span style={{ color: '#C49590', fontWeight: 700 }}>
                    {connected ? `${Math.round((cam?.confidence || 0) * 100)}% · ${cam?.camera.fps || 0} FPS` : '--'}
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* CLEAR 2D MATRIX SCAN DONE CONFIRMATION TOAST (Unmistakable Visual Feedback!) */}
      {scanDoneFlash && !activeLock && (
        <div
          style={{
            position: 'fixed',
            top: 96,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 75,
            background: '#14532D',
            border: '2.5px solid #4ADE80',
            borderRadius: 12,
            padding: '14px 28px',
            boxShadow: '0 18px 46px rgba(0,0,0,0.65)',
            display: 'flex',
            alignItems: 'center',
            gap: 14,
            pointerEvents: 'none',
          }}
        >
          <CheckCircle2 size={30} color="#4ADE80" />
          <div>
            <div style={{ fontSize: 17, fontWeight: 800, color: '#FFFFFF', letterSpacing: '0.04em' }}>
              2D DATA MATRIX SCANNED — DONE
            </div>
            <div className="font-mono" style={{ fontSize: 14, color: '#BBF7D0', marginTop: 2, fontWeight: 700 }}>
              {scanDoneFlash} · STARTING 4-CAMERA CHECK
            </div>
          </div>
        </div>
      )}

      {/* FULL-SCREEN GREEN / RED VERDICT SCREEN */}
      {verdictScreen && !activeLock && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: verdictScreen.type === 'DENIED' ? '#7F1D1D' : '#14532D',
            color: '#FAF8F5',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 14,
            zIndex: 80,
          }}
        >
          <div style={{ fontSize: 84, fontWeight: 800, letterSpacing: '-0.03em', lineHeight: 1 }}>
            {verdictScreen.type === 'PASS'
              ? 'PASS'
              : verdictScreen.type === 'CLEARED'
              ? 'ALREADY CLEARED'
              : 'DENIED'}
          </div>
          <div className="font-mono" style={{ fontSize: 22, opacity: 0.94 }}>
            {verdictScreen.serial}
          </div>
          <div className="font-mono" style={{ fontSize: 15, letterSpacing: '0.12em', opacity: 0.85 }}>
            {verdictScreen.detail}
          </div>
        </div>
      )}

      {/* FULL-SCREEN RED HARD NC LINE-STOP LOCKDOWN SCREEN (Lists ALL Failed Defects!) */}
      {activeLock && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: '#7F1D1D',
            border: '8px solid #EF4444',
            color: '#FAF8F5',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 28,
            gap: 14,
            zIndex: 90,
            overflowY: 'auto',
          }}
        >
          <Lock size={44} strokeWidth={1.8} />
          <div style={{ fontSize: 64, fontWeight: 800, letterSpacing: '-0.03em', lineHeight: 1 }}>
            STOP · NC RAISED
          </div>
          <div
            className="font-mono"
            style={{
              fontSize: 13,
              fontWeight: 700,
              padding: '4px 12px',
              borderRadius: 999,
              background: 'rgba(0,0,0,0.35)',
              border: '1px solid rgba(255,255,255,0.28)',
              letterSpacing: '0.08em',
            }}
          >
            {lockDefectList.length} DEFECT{lockDefectList.length === 1 ? '' : 'S'} FOUND ACROSS 4-CAMERA AUDIT · {activeLock.ncCode}
          </div>

          {/* All Failed Defects Listed Clearly */}
          <div
            style={{
              width: '100%',
              maxWidth: 740,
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
                  background: 'rgba(18, 17, 15, 0.52)',
                  border: '2px solid #FCA5A5',
                  borderRadius: 10,
                  padding: '12px 16px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <span
                  className="font-mono"
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: '50%',
                    background: '#EF4444',
                    color: '#FFF',
                    fontWeight: 800,
                    fontSize: 12,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  {i + 1}
                </span>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 800, color: '#FFFFFF', letterSpacing: '0.02em' }}>
                    {defectName.toUpperCase()}
                  </div>
                  <div className="font-mono" style={{ fontSize: 11, color: '#FECACA', marginTop: 2 }}>
                    MISSING OPERATION · CONTAIN PART
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Per-Camera Summary Strip (shows all 4 cameras PASS/FAIL from this cycle) */}
          {lastSubmittedCheckpoints.length > 0 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center', maxWidth: 740 }}>
              {lastSubmittedCheckpoints.map((item) => (
                <span
                  key={item.slot}
                  className="font-mono"
                  style={{
                    padding: '4px 10px',
                    borderRadius: 6,
                    fontSize: 11,
                    fontWeight: 700,
                    background: item.status === 'PASS' ? 'rgba(22, 163, 74, 0.35)' : 'rgba(239, 68, 68, 0.45)',
                    border: `1px solid ${item.status === 'PASS' ? '#86EFAC' : '#FCA5A5'}`,
                    color: '#FFFFFF',
                  }}
                >
                  {item.slot}: {item.status} ({Math.round(item.conf * 100)}%)
                </span>
              ))}
            </div>
          )}

          <div className="font-mono" style={{ fontSize: 13, opacity: 0.9 }}>
            PART: {activeLock.dataMatrix} · OPERATOR: {activeLock.operatorName || 'UNASSIGNED'} · {activeLock.shiftName || ''}
          </div>

          <form
            onSubmit={handleUnlock}
            className="quad-unlock-form"
            style={{
              marginTop: 8,
              width: '100%',
              maxWidth: 720,
              background: 'rgba(18, 17, 15, 0.5)',
              border: '1px solid rgba(255,255,255,0.22)',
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
              style={{ minHeight: 38, background: '#FAF8F5', color: '#7F1D1D', fontWeight: 800, gap: 6 }}
            >
              <Unlock size={14} /> {clearing ? '...' : 'CLEAR'}
            </button>
          </form>
          {clearErr && <div className="font-mono" style={{ fontSize: 12, color: '#FFD6D6' }}>{clearErr}</div>}
        </div>
      )}

      {/* Manual 2D Data Matrix Entry Modal */}
      {showManualScan && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(10, 9, 8, 0.82)',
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
              maxWidth: 420,
              background: '#1C1A18',
              border: '1px solid rgba(255,255,255,0.14)',
              borderRadius: 14,
              padding: 22,
              color: '#F5F2ED',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ScanBarcode size={18} color="#4ADE80" />
                <span style={{ fontSize: 15, fontWeight: 700 }}>Scan / Enter 2D Data Matrix</span>
              </div>
              <button
                type="button"
                onClick={() => setShowManualScan(false)}
                style={{ background: 'none', border: 'none', color: '#A39C92', cursor: 'pointer' }}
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
                placeholder="e.g. CIE-6443124-261219-001"
                value={manualScanVal}
                onChange={(e) => setManualScanVal(e.target.value)}
                style={{ minHeight: 42, background: '#11100F', color: '#F5F2ED', border: '1px solid rgba(255,255,255,0.18)' }}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  onClick={() => setShowManualScan(false)}
                  style={{
                    background: 'rgba(255,255,255,0.08)',
                    color: '#E7E5E4',
                    border: 'none',
                    borderRadius: 8,
                    padding: '9px 14px',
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
                    background: '#16A34A',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: 8,
                    padding: '9px 16px',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: manualScanVal.trim() ? 'pointer' : 'not-allowed',
                    opacity: manualScanVal.trim() ? 1 : 0.5,
                  }}
                >
                  Start 4-Camera Inspection
                </button>
              </div>
            </form>
          </div>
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
