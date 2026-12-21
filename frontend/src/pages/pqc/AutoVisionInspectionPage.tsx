import React, { useEffect, useState, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Lock,
  Unlock,
  ScanBarcode,
  Nfc,
  ShieldAlert,
  RotateCcw,
  ArrowRight,
  UserCheck,
  LogOut,
  Check,
  X,
  Zap,
  Hand,
} from 'lucide-react';
import { useUiStore } from '@/store/uiStore';
import { useAuthStore } from '@/store/authStore';
import OpticalViewfinder from '@/components/vision/OpticalViewfinder';
import {
  SABRE_CHECKPOINTS,
  getCameraEngineUrl,
  setCameraEngineUrl,
  fetchOpticalLive,
  fetchQuadCamerasLive,
  updateSlotCameraConfig,
  detectOpticalCameras,
  autoAttachOpticalCameras,
  getActiveNcLock,
  getActiveNfcSession,
  tapInWorkerNfc,
  signOutNfcSession,
  getPartHistory,
  submitVisionResult,
  clearVisionNc,
} from '@/api/vision.api';
import type {
  SabreCheckpointSpec,
  OpticalLiveState,
  DetectedCameraDevice,
  VisionNcEscalation,
  VisionNfcShiftSession,
  PartHistoryResponse,
} from '@/api/vision.api';

interface EvaluatedCheckpoint {
  spec: SabreCheckpointSpec;
  status: 'PENDING' | 'PASSED' | 'FAILED';
  aiClass?: string;
  aiConfidence?: number;
  defectType?: string | null;
}

const STATION_NAME = 'STATION-1';
const PASS_CONF_THRESHOLD = 0.72;
const FAIL_CONF_THRESHOLD = 0.80;
const REST_SEC_KEY = 'aqs_vision_step_rest_sec';
const PASS_HOLD_KEY = 'aqs_vision_pass_hold_ms';
const FAIL_HOLD_KEY = 'aqs_vision_fail_hold_ms';

function readStoredNumber(key: string, fallback: number): number {
  const raw = localStorage.getItem(key);
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

function playTone(type: 'start' | 'pass' | 'complete' | 'fail') {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const beep = (freq: number, start: number, dur: number, gainVal = 0.08) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type === 'fail' ? 'sawtooth' : 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime + start);
      gain.gain.setValueAtTime(gainVal, ctx.currentTime + start);
      gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(ctx.currentTime + start);
      osc.stop(ctx.currentTime + start + dur);
    };
    if (type === 'start') beep(660, 0, 0.12);
    else if (type === 'pass') beep(880, 0, 0.14);
    else if (type === 'complete') {
      beep(784, 0, 0.12);
      beep(1046, 0.14, 0.22);
    } else if (type === 'fail') {
      beep(280, 0, 0.22, 0.12);
      beep(210, 0.26, 0.35, 0.12);
    }
  } catch {
    // Audio optional
  }
}

export default function AutoVisionInspectionPage() {
  const setPageTitle = useUiStore((s: any) => s.setPageTitle);
  const currentUser = useAuthStore((s) => s.user);

  // Autonomous Zero-Click Mode (Default ON) + Configurable Resting Period for 1-Camera Positioning
  const [autonomous, setAutonomous] = useState(true);
  const [stepRestSec, setStepRestSec] = useState<number>(() => readStoredNumber(REST_SEC_KEY, 5));
  const [passHoldMs, setPassHoldMs] = useState<number>(() => readStoredNumber(PASS_HOLD_KEY, 2000));
  const [failHoldMs, setFailHoldMs] = useState<number>(() => readStoredNumber(FAIL_HOLD_KEY, 3000));
  const [restRemainingSec, setRestRemainingSec] = useState<number>(0);
  const [fixtureSeated, setFixtureSeated] = useState(false);
  const [barcodeMode, setBarcodeMode] = useState<'both' | 'scanner' | 'camera'>('both');
  const [selectedCamera, setSelectedCamera] = useState<string>('CAM-1');
  const [lockProgress, setLockProgress] = useState(0);
  const [lockTone, setLockTone] = useState<'pass' | 'fail' | 'idle'>('idle');
  const [lockHint, setLockHint] = useState<string>('SCAN 2D BARCODE TO START');
  const [autoResetCountdown, setAutoResetCountdown] = useState<number | null>(null);

  const updateStepRestSec = (sec: number) => {
    const clean = Math.max(0, Math.min(20, Math.round(sec)));
    setStepRestSec(clean);
    localStorage.setItem(REST_SEC_KEY, String(clean));
  };

  const updateHoldDurations = (passMs: number, failMs: number) => {
    setPassHoldMs(passMs);
    setFailHoldMs(failMs);
    localStorage.setItem(PASS_HOLD_KEY, String(passMs));
    localStorage.setItem(FAIL_HOLD_KEY, String(failMs));
  };

  const [engineUrl, setEngineUrl] = useState(getCameraEngineUrl());
  const [engineInput, setEngineInput] = useState(getCameraEngineUrl());
  const [engineOnline, setEngineOnline] = useState(false);
  const [live, setLive] = useState<OpticalLiveState | null>(null);
  const [quadSlots, setQuadSlots] = useState<Record<string, OpticalLiveState>>({});

  // Camera Settings Drawer
  const [showCameraSettings, setShowCameraSettings] = useState(false);
  const [camSource, setCamSource] = useState('bluefox:auto');
  const [detectedCameras, setDetectedCameras] = useState<DetectedCameraDevice[]>([]);
  const [detectingCams, setDetectingCams] = useState(false);
  const [detectMsg, setDetectMsg] = useState<string | null>(null);
  const [autoExp, setAutoExp] = useState(true);
  const [exposureUs, setExposureUs] = useState(95000);
  const [autoWb, setAutoWb] = useState(true);
  const [cropSize, setCropSize] = useState(0); // 0 = Full Frame 100%
  const [savingCam, setSavingCam] = useState(false);

  // NFC Worker Shift Session (PostgreSQL)
  const [shiftSession, setShiftSession] = useState<VisionNfcShiftSession | null>(null);
  const [currentShift, setCurrentShift] = useState('Shift A');
  const [showNfcModal, setShowNfcModal] = useState(false);
  const [nfcInput, setNfcInput] = useState('');
  const [nfcError, setNfcError] = useState<string | null>(null);
  const [nfcLoading, setNfcLoading] = useState(false);

  // Hard NC Line-Stop Interlock (PostgreSQL)
  const [activeLock, setActiveLock] = useState<VisionNcEscalation | null>(null);
  const [clearNfcUid, setClearNfcUid] = useState('');
  const [clearPin, setClearPin] = useState('');
  const [clearDisposition, setClearDisposition] = useState('QUARANTINED');
  const [clearRemarks, setClearRemarks] = useState('');
  const [clearError, setClearError] = useState<string | null>(null);
  const [clearingLock, setClearingLock] = useState(false);

  // Inspection Flow State
  const [dataMatrix, setDataMatrix] = useState('');
  const [activeSerial, setActiveSerial] = useState<string | null>(null);
  const [partHistory, setPartHistory] = useState<PartHistoryResponse | null>(null);
  const [checkpoints, setCheckpoints] = useState<EvaluatedCheckpoint[]>(() =>
    SABRE_CHECKPOINTS.map((spec) => ({ spec, status: 'PENDING' }))
  );
  const [activeIndex, setActiveIndex] = useState(0);
  const [isCapturing, setIsCapturing] = useState(false);
  const [stageMessage, setStageMessage] = useState<{ type: 'pass' | 'warn' | 'error'; text: string } | null>(null);
  const [blockedScanNotice, setBlockedScanNotice] = useState<{
    serial: string;
    decision: 'BLOCK_ALREADY_PASSED' | 'BLOCK_NOT_REWORK';
    title: string;
    message: string;
  } | null>(null);
  const [completedSummary, setCompletedSummary] = useState<{
    serial: string;
    result: 'PASS' | 'FAIL';
    scanAttempt: number;
    isRepeatNc: boolean;
    priorNcCode?: string | null;
  } | null>(null);

  const dmInputRef = useRef<HTMLInputElement>(null);
  const passDwellRef = useRef<{ startedAt: number | null }>({ startedAt: null });
  const failDwellRef = useRef<{ startedAt: number | null }>({ startedAt: null });
  const fixtureStableSinceRef = useRef<number | null>(null);
  const fixtureGraceUntilRef = useRef<number>(0);
  const stepCooldownUntilRef = useRef<number>(0);
  const lastCompletedSerialRef = useRef<{ serial: string; at: number }>({ serial: '', at: 0 });
  const isCapturingRef = useRef(false);

  useEffect(() => {
    isCapturingRef.current = isCapturing;
  }, [isCapturing]);

  useEffect(() => {
    setPageTitle('Auto-Vision Inspection');
  }, [setPageTitle]);

  // Poll Java Spring Boot PostgreSQL for active NC Line-Stop Lock & NFC Shift Session
  const refreshMesState = useCallback(async () => {
    try {
      const [lockRes, nfcRes] = await Promise.all([
        getActiveNcLock(STATION_NAME),
        getActiveNfcSession(STATION_NAME),
      ]);
      setActiveLock(lockRes.activeLock || null);
      setCurrentShift(nfcRes.currentShift || 'Shift A');
      setShiftSession(
        nfcRes.hasActiveSession ? (nfcRes.activeSession as VisionNfcShiftSession) : null
      );
    } catch {
      // Keep previous state on transient network glitch
    }
  }, []);

  useEffect(() => {
    refreshMesState();
    const t = setInterval(refreshMesState, 4000);
    return () => clearInterval(t);
  }, [refreshMesState]);

  const handleResetPart = useCallback(() => {
    passDwellRef.current.startedAt = null;
    failDwellRef.current.startedAt = null;
    fixtureStableSinceRef.current = null;
    setFixtureSeated(false);
    setLockProgress(0);
    setLockTone('idle');
    setLockHint('SCAN 2D BARCODE TO START');
    setAutoResetCountdown(null);
    setActiveSerial(null);
    setDataMatrix('');
    setPartHistory(null);
    setBlockedScanNotice(null);
    setCompletedSummary(null);
    setStageMessage(null);
    setCheckpoints(SABRE_CHECKPOINTS.map((spec) => ({ spec, status: 'PENDING' })));
    setActiveIndex(0);
  }, []);

  const handleStartPart = useCallback(async (serialOverride?: string) => {
    const clean = (serialOverride ?? dataMatrix).trim().toUpperCase();
    if (!clean) {
      setStageMessage({ type: 'warn', text: 'Present the 2D Data Matrix to the camera or enter a serial number.' });
      dmInputRef.current?.focus();
      return;
    }

    setBlockedScanNotice(null);
    setStageMessage(null);

    try {
      const hist = await getPartHistory(clean);
      setPartHistory(hist);

      // Enforce strict shop-floor re-scan gatekeeping:
      // - Already ALL GREEN (PASS) -> tell operator "Already Cleared (All Green)" & block
      // - Prior NC NOT closed as REWORK -> say NO & refuse entry
      if (!hist.allowed) {
        lastCompletedSerialRef.current = { serial: clean, at: Date.now() };
        setActiveSerial(null);
        setDataMatrix('');
        setCompletedSummary(null);
        setBlockedScanNotice({
          serial: clean,
          decision: hist.scanDecision === 'BLOCK_ALREADY_PASSED' ? 'BLOCK_ALREADY_PASSED' : 'BLOCK_NOT_REWORK',
          title: hist.decisionTitle,
          message: hist.decisionMessage,
        });
        playTone(hist.scanDecision === 'BLOCK_ALREADY_PASSED' ? 'pass' : 'fail');
        setAutoResetCountdown(4);
        return;
      }

      if (hist.scanDecision === 'ALLOW_REWORK_RESCAN') {
        setStageMessage({
          type: 'warn',
          text: hist.decisionMessage,
        });
      }
    } catch {
      setPartHistory(null);
    }

    passDwellRef.current.startedAt = null;
    failDwellRef.current.startedAt = null;
    fixtureStableSinceRef.current = null;
    // Use user-configured resting period so operator has full time to position the part under 1 camera
    const restMs = stepRestSec * 1000;
    fixtureGraceUntilRef.current = Date.now() + restMs;
    stepCooldownUntilRef.current = Date.now() + restMs;
    setRestRemainingSec(stepRestSec);
    setFixtureSeated(false);
    setLockProgress(0);
    setLockTone('idle');
    setLockHint(stepRestSec > 0 ? `RESTING ${stepRestSec}s — SET PART & CAMERA` : 'PLACE PART IN FIXTURE');
    setAutoResetCountdown(null);
    setActiveSerial(clean);
    setDataMatrix(clean);
    setCompletedSummary(null);
    setCheckpoints(SABRE_CHECKPOINTS.map((spec) => ({ spec, status: 'PENDING' })));
    setActiveIndex(0);
    setSelectedCamera(SABRE_CHECKPOINTS[0].cameraSlot);
    playTone('start');
  }, [dataMatrix, stepRestSec]);

  // Global Zero-Click USB HID 2D Barcode Scanner Listener (works anywhere without focusing an input!)
  useEffect(() => {
    let buffer = '';
    let lastKeyTime = 0;

    const onKeyDown = (e: KeyboardEvent) => {
      if (showNfcModal || activeLock) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      const now = Date.now();
      if (now - lastKeyTime > 80) {
        buffer = '';
      }
      lastKeyTime = now;

      if (e.key === 'Enter') {
        const scanned = buffer.trim();
        buffer = '';
        if (scanned.length >= 6 && !activeSerial) {
          e.preventDefault();
          handleStartPart(scanned);
        }
      } else if (e.key.length === 1) {
        buffer += e.key;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showNfcModal, activeLock, activeSerial, handleStartPart]);

  const buildPayloadCheckpoints = (list: EvaluatedCheckpoint[]) => {
    const rows: {
      id: string;
      name: string;
      balloon: string;
      expectedClass: string;
      aiClass: string;
      aiConfidence: number;
      result: 'PASS' | 'FAIL';
      defectType: string | null;
    }[] = [];

    for (const item of list) {
      if (item.status === 'PENDING') continue;
      rows.push({
        id: item.spec.id,
        name: item.spec.name,
        balloon: item.spec.balloon,
        expectedClass: item.spec.expectedClass,
        aiClass: item.aiClass || 'unknown',
        aiConfidence: item.aiConfidence ?? 0,
        result: item.status === 'PASSED' ? 'PASS' : 'FAIL',
        defectType: item.defectType || null,
      });

      if (item.spec.infersCheckpoints && item.status === 'PASSED') {
        for (const inferred of item.spec.infersCheckpoints) {
          rows.push({
            id: inferred.id,
            name: inferred.name,
            balloon: inferred.balloon,
            expectedClass: item.spec.expectedClass,
            aiClass: 'inferred_from_M6_3',
            aiConfidence: item.aiConfidence ?? 1,
            result: 'PASS',
            defectType: null,
          });
        }
      }
    }
    return rows;
  };

  const handleVerifyCheckpoint = useCallback(async (forceManualFail = false) => {
    if (activeLock || !activeSerial || isCapturingRef.current || activeIndex >= checkpoints.length) return;

    const currentSpec = checkpoints[activeIndex].spec;
    setIsCapturing(true);
    isCapturingRef.current = true;
    passDwellRef.current.startedAt = null;
    failDwellRef.current.startedAt = null;
    setLockProgress(0);
    setStageMessage(null);

    try {
      if (!engineOnline || !live?.camera.connected) {
        throw new Error('Optical camera is not connected. Start vision_engine.py with mvBlueFOX.');
      }

      // 3-Layer Anti-Spoof Part Verification Gate (no image capture/storage)
      const wrongPartClass = live.is_wrong_part || live.class_name === 'wrong_part';
      const fingerprintFail = live.part_identity?.enabled && !live.part_identity?.is_verified;
      if (!forceManualFail && (wrongPartClass || fingerprintFail)) {
        setStageMessage({
          type: 'error',
          text: `Anti-Spoof Block: Detected "${live.class_name}" (Part similarity ${Math.round(
            (live.part_identity?.similarity ?? 0) * 100
          )}%). Present genuine Sabre Turbine Housing.`,
        });
        return;
      }

      const aiClass: string = forceManualFail ? currentSpec.missingClass : live.class_name;
      const aiConf: number = forceManualFail ? 0.99 : live.confidence;
      const passed =
        !forceManualFail &&
        (aiClass === currentSpec.expectedClass ||
          (currentSpec.expectedClass === 'thread_present' && aiClass === 'threaded') ||
          (currentSpec.expectedClass === 'hole_present' && aiClass === 'plain'));

      const defectType = passed
        ? null
        : currentSpec.expectedClass === 'thread_present'
        ? 'MISSING_INTERNAL_THREAD'
        : 'MISSING_HOLSET_HOLE';

      const updated = checkpoints.map((item, idx) =>
        idx === activeIndex
          ? {
              ...item,
              status: passed ? ('PASSED' as const) : ('FAILED' as const),
              aiClass,
              aiConfidence: aiConf,
              defectType,
            }
          : item
      );
      setCheckpoints(updated);

      // Always complete ALL 4 checkpoints one-by-one before raising final PASS or consolidated NC!
      if (activeIndex < checkpoints.length - 1) {
        playTone(passed ? 'pass' : 'fail');
        const nextIdx = activeIndex + 1;
        const nextSpec = checkpoints[nextIdx].spec;
        const nextSlotConnected = Boolean(quadSlots[nextSpec.cameraSlot]?.camera?.connected);
        if (nextSlotConnected) {
          setSelectedCamera(nextSpec.cameraSlot);
        }
        const restSecEffective = nextSlotConnected ? Math.min(1, stepRestSec) : stepRestSec;
        stepCooldownUntilRef.current = Date.now() + restSecEffective * 1000;
        setRestRemainingSec(restSecEffective);
        setActiveIndex(nextIdx);
        setStageMessage({
          type: passed ? 'pass' : 'error',
          text: passed
            ? `Verified ${currentSpec.shortName} (${Math.round(aiConf * 100)}%). Checking ${nextSpec.cameraSlot} · ${nextSpec.shortName} next.`
            : `Defect logged on ${currentSpec.shortName} (${Math.round(aiConf * 100)}%). Continuing to ${nextSpec.cameraSlot} · ${nextSpec.shortName} so ALL 4 checks are included in NC.`,
        });
      } else {
        const failedItems = updated.filter((c) => c.status === 'FAILED');
        const overallPass = failedItems.length === 0;
        playTone(overallPass ? 'complete' : 'fail');

        const res = await submitVisionResult({
          partId: 'SABRE-TURBINE-HOUSING',
          dataMatrix: activeSerial,
          overallResult: overallPass ? 'PASS' : 'FAIL',
          inspectionMethod: autonomous ? 'AI_AUTONOMOUS_MVBLUEFOX' : 'AI_OPTICAL_MVBLUEFOX',
          inspectedAt: new Date().toISOString(),
          defectsFound: failedItems.length,
          operatorId: shiftSession?.userId || currentUser?.id,
          operatorName: shiftSession?.operatorName || currentUser?.fullName,
          operatorNfcUid: shiftSession?.nfcUid,
          shiftName: shiftSession?.shiftName || currentShift,
          cameraStation: STATION_NAME,
          partSimilarity: live.part_identity?.similarity,
          checkpoints: buildPayloadCheckpoints(updated),
        });

        if (!overallPass) {
          setActiveLock(res.escalation || null);
          setCompletedSummary({
            serial: activeSerial,
            result: 'FAIL',
            scanAttempt: res.scanAttempt || 1,
            isRepeatNc: Boolean(res.isRepeatNc),
            priorNcCode: res.priorNcCode,
          });
          setStageMessage({
            type: 'error',
            text: `All 4 checkpoints audited: ${failedItems.length} defect(s) found (${failedItems.map((f) => f.spec.shortName).join(' + ')}). Consolidated NC raised.`,
          });
        } else {
          lastCompletedSerialRef.current = { serial: activeSerial, at: Date.now() };
          setCompletedSummary({
            serial: activeSerial,
            result: 'PASS',
            scanAttempt: res.scanAttempt || 1,
            isRepeatNc: Boolean(res.isRepeatNc),
            priorNcCode: res.priorNcCode,
          });
          setStageMessage({
            type: 'pass',
            text: `Sabre Turbine Housing ${activeSerial} passed all 4 camera checkpoints and saved to PostgreSQL.`,
          });
          if (autonomous) {
            setAutoResetCountdown(3);
          }
        }
        await refreshMesState();
      }
    } catch (err: any) {
      const msg = err?.response?.data?.error || err?.message || 'Inspection capture failed.';
      setStageMessage({ type: 'error', text: msg });
      await refreshMesState();
    } finally {
      setIsCapturing(false);
      isCapturingRef.current = false;
    }
  }, [activeLock, activeSerial, activeIndex, checkpoints, engineOnline, live, quadSlots, autonomous, stepRestSec, shiftSession, currentUser, currentShift, refreshMesState]);

  // Auto-reset 3s countdown after PASS in Autonomous Mode so the next part starts hands-free!
  useEffect(() => {
    if (autoResetCountdown === null) return;
    if (autoResetCountdown <= 0) {
      handleResetPart();
      return;
    }
    const t = setTimeout(() => setAutoResetCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => clearTimeout(t);
  }, [autoResetCountdown, handleResetPart]);

  // Continuous Optical Poll + Autonomous Zero-Click AI Decision Loop
  useEffect(() => {
    let active = true;
    const poll = async () => {
      try {
        let data: OpticalLiveState;
        try {
          const quad = await fetchQuadCamerasLive(engineUrl);
          if (!active) return;
          const slotMap = quad.slots || {};
          setQuadSlots(slotMap);
          data = slotMap[selectedCamera] || slotMap['CAM-1'] || (await fetchOpticalLive(engineUrl));
        } catch {
          data = await fetchOpticalLive(engineUrl);
        }
        if (!active) return;
        setLive(data);
        setEngineOnline(true);
        setCamSource((prev) => (showCameraSettings ? prev : data.camera.source));
        setAutoExp((prev) => (showCameraSettings ? prev : data.camera.auto_exposure));
        setExposureUs((prev) => (showCameraSettings ? prev : data.camera.exposure_us));
        setAutoWb((prev) => (showCameraSettings ? prev : data.camera.auto_wb));
        setCropSize((prev) => (showCameraSettings ? prev : data.camera.crop_box_size));

        // 1. ZERO-CLICK AUTO-START FROM 2D DATA MATRIX / QR CODE
        if (autonomous && !activeSerial && !activeLock && !completedSummary) {
          const detectedDm = data.data_matrix?.trim().toUpperCase();
          if (detectedDm) {
            const recentlyDone =
              lastCompletedSerialRef.current.serial === detectedDm &&
              Date.now() - lastCompletedSerialRef.current.at < 6000;
            if (!recentlyDone) {
              handleStartPart(detectedDm);
              return;
            }
          }
          setLockProgress(0);
          setLockTone('idle');
          setLockHint(barcodeMode === 'scanner' ? 'SCAN 2D BARCODE WITH SCANNER' : 'PRESENT 2D DATA MATRIX TO CAMERA');
          return;
        }

        // 2. SMART FIXTURE PLACEMENT WAIT GATE (Zero False Alerts While Loading Part!)
        if (autonomous && activeSerial && !activeLock && !completedSummary && !isCapturingRef.current) {
          const cp = checkpoints[activeIndex]?.spec;
          if (!cp) return;

          const now = Date.now();
          if (!fixtureSeated) {
            const partInView = Boolean(data.part_present);
            const motionSteady = data.is_stable !== false;
            if (now < fixtureGraceUntilRef.current) {
              const secsLeft = Math.ceil((fixtureGraceUntilRef.current - now) / 1000);
              setRestRemainingSec(secsLeft);
              fixtureStableSinceRef.current = null;
              setLockProgress(0);
              setLockTone('idle');
              setLockHint(`RESTING ${secsLeft}s — POSITION PART & CAMERA`);
              return;
            }
            setRestRemainingSec(0);
            if (!partInView || !motionSteady) {
              fixtureStableSinceRef.current = null;
              setLockProgress(0);
              setLockTone('idle');
              setLockHint(
                !partInView
                  ? 'PLACE PART IN FIXTURE — WAITING FOR HOUSING'
                  : 'PART MOVING — HOLD STEADY IN FIXTURE'
              );
              return;
            }
            if (!fixtureStableSinceRef.current) fixtureStableSinceRef.current = now;
            if (now - fixtureStableSinceRef.current < 1000) {
              setLockHint('PART DETECTED — STABILIZING...');
              return;
            }
            setFixtureSeated(true);
            return;
          }

          if (now < stepCooldownUntilRef.current) {
            const secsLeft = Math.ceil((stepCooldownUntilRef.current - now) / 1000);
            setRestRemainingSec(secsLeft);
            passDwellRef.current.startedAt = null;
            failDwellRef.current.startedAt = null;
            setLockProgress(0);
            setLockTone('idle');
            setLockHint(`RESTING ${secsLeft}s — ALIGN ${cp.shortName.toUpperCase()}`);
            return;
          }
          setRestRemainingSec(0);

          // Never trigger NC fail while the camera is seeing motion blur
          if (data.is_stable === false) {
            passDwellRef.current.startedAt = null;
            failDwellRef.current.startedAt = null;
            setLockProgress(0);
            setLockTone('idle');
            setLockHint('MOVEMENT DETECTED — HOLD STEADY');
            return;
          }

          const wrongPart =
            data.is_wrong_part ||
            data.class_name === 'wrong_part' ||
            (data.part_identity?.enabled && !data.part_identity?.is_verified);

          if (wrongPart) {
            passDwellRef.current.startedAt = null;
            failDwellRef.current.startedAt = null;
            setLockProgress(0);
            setLockTone('fail');
            setLockHint('WRONG PART BLOCKED — HOLD SABRE HOUSING');
            return;
          }

          const missingProb = data.all_probs?.[cp.missingClass] ?? 0;
          const matchesPass =
            (data.class_name === cp.expectedClass ||
              (cp.expectedClass === 'thread_present' && data.class_name === 'threaded') ||
              (cp.expectedClass === 'hole_present' && data.class_name === 'plain')) &&
            data.confidence >= PASS_CONF_THRESHOLD &&
            missingProb < 0.2;

          const matchesFail =
            data.class_name === cp.missingClass && data.confidence >= Math.min(FAIL_CONF_THRESHOLD, 0.7);

          if (matchesPass) {
            failDwellRef.current.startedAt = null;
            if (!passDwellRef.current.startedAt) passDwellRef.current.startedAt = now;
            const elapsed = now - passDwellRef.current.startedAt;
            const prog = Math.min(1, elapsed / passHoldMs);
            setLockTone('pass');
            setLockProgress(prog);
            setLockHint(`CONFIRMING PASS · ${Math.round(prog * 100)}%`);
            if (prog >= 1) {
              handleVerifyCheckpoint(false);
            }
          } else if (matchesFail) {
            passDwellRef.current.startedAt = null;
            if (!failDwellRef.current.startedAt) failDwellRef.current.startedAt = now;
            const elapsed = now - failDwellRef.current.startedAt;
            const prog = Math.min(1, elapsed / failHoldMs);
            setLockTone('fail');
            setLockProgress(prog);
            setLockHint(`CONFIRMING MISSING DEFECT · ${Math.round(prog * 100)}%`);
            if (prog >= 1) {
              handleVerifyCheckpoint(false);
            }
          } else {
            passDwellRef.current.startedAt = null;
            failDwellRef.current.startedAt = null;
            setLockTone('idle');
            setLockProgress(0);
            setLockHint(`SCANNING · HOLD ${cp.shortName.toUpperCase()} STEADY`);
          }
        }
      } catch {
        if (active) setEngineOnline(false);
      }
    };
    poll();
    const t = setInterval(poll, 220);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [
    engineUrl,
    selectedCamera,
    showCameraSettings,
    autonomous,
    activeSerial,
    activeLock,
    completedSummary,
    fixtureSeated,
    barcodeMode,
    passHoldMs,
    failHoldMs,
    checkpoints,
    activeIndex,
    handleStartPart,
    handleVerifyCheckpoint,
  ]);

  const handleNfcTapSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!nfcInput.trim()) return;
    setNfcLoading(true);
    setNfcError(null);
    try {
      const session = await tapInWorkerNfc({
        nfcUid: nfcInput.trim(),
        shiftName: currentShift,
        stationName: STATION_NAME,
      });
      setShiftSession(session?.isActive ? session : null);
      setNfcInput('');
      setShowNfcModal(false);
    } catch (err: any) {
      setNfcError(err?.response?.data?.error || 'Could not authenticate NFC badge.');
    } finally {
      setNfcLoading(false);
    }
  };

  const handleSignOutShift = async () => {
    await signOutNfcSession(STATION_NAME);
    setShiftSession(null);
  };

  const handleClearLock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLock) return;
    setClearingLock(true);
    setClearError(null);
    try {
      await clearVisionNc(activeLock.id, {
        nfcUid: clearNfcUid.trim() || undefined,
        authorityPin: clearPin.trim() || undefined,
        disposition: clearDisposition,
        remarks: clearRemarks.trim() || 'Cleared via Higher-Authority RFID/NFC Badge',
      });
      setActiveLock(null);
      setClearNfcUid('');
      setClearPin('');
      setClearRemarks('');
      handleResetPart();
      await refreshMesState();
    } catch (err: any) {
      setClearError(err?.response?.data?.error || 'Authorization rejected. Requires Supervisor or Admin clearance.');
    } finally {
      setClearingLock(false);
    }
  };

  const handleApplyCameraConfig = async () => {
    setSavingCam(true);
    try {
      const cleanUrl = setCameraEngineUrl(engineInput);
      setEngineUrl(cleanUrl);
      await updateSlotCameraConfig(
        selectedCamera,
        {
          source: camSource,
          auto_exposure: autoExp,
          exposure_us: exposureUs,
          auto_wb: autoWb,
          crop_box_size: cropSize,
          barcode_mode: barcodeMode,
        },
        cleanUrl
      );
      setShowCameraSettings(false);
    } catch {
      // Engine may be offline while updating URL
    } finally {
      setSavingCam(false);
    }
  };

  const handleScanCameras = useCallback(async (attach = false) => {
    setDetectingCams(true);
    setDetectMsg(null);
    try {
      const cleanUrl = setCameraEngineUrl(engineInput);
      setEngineUrl(cleanUrl);
      const res = attach
        ? await autoAttachOpticalCameras(cleanUrl)
        : await detectOpticalCameras(true, cleanUrl);
      setDetectedCameras(res.cameras || []);
      const firstBf = (res.cameras || []).find((c) => c.driver === 'mvBlueFOX');
      if (attach && firstBf?.source) {
        setCamSource(firstBf.source);
      }
      if (res.message) {
        setDetectMsg(res.message);
      } else if ((res.cameras || []).length > 0) {
        const bf = (res.cameras || []).filter((c) => c.driver === 'mvBlueFOX');
        setDetectMsg(
          bf.length > 0
            ? `Detected ${bf.length} mvBlueFOX camera(s): ${bf.map((c) => c.label).join(', ')}`
            : `Detected ${res.cameras.length} USB camera(s)`
        );
      } else {
        setDetectMsg('No connected mvBlueFOX or USB cameras detected.');
      }
    } catch {
      setDetectMsg('Optical engine offline — start vision_engine.py on port 8050.');
    } finally {
      setDetectingCams(false);
    }
  }, [engineInput]);

  useEffect(() => {
    if (showCameraSettings && engineOnline) {
      handleScanCameras(false);
    }
  }, [showCameraSettings, engineOnline, handleScanCameras]);

  const activeCheckpoint = checkpoints[activeIndex];
  const isLoggedInAuthority = currentUser?.role === 'ADMIN' || currentUser?.role === 'SUPERVISOR';

  return (
    <div style={{ maxWidth: 1380, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
      {/* Top Minimalist Instrument Header */}
      <div
        className="card"
        style={{
          padding: '16px 22px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 16,
          border: '1px solid var(--silk)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: 10,
              background: 'linear-gradient(135deg, var(--copper-bronze), var(--copper-dark))',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'white',
            }}
          >
            <ScanBarcode size={20} strokeWidth={1.75} />
          </div>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <h2 style={{ fontSize: 18, fontWeight: 600, color: 'var(--charcoal)', letterSpacing: '-0.02em', margin: 0 }}>
                Sabre Optical Inspection
              </h2>
              {/* Autonomous vs Manual Pill Switcher */}
              <div
                style={{
                  display: 'inline-flex',
                  background: 'var(--linen)',
                  padding: 3,
                  borderRadius: 999,
                  border: '1px solid var(--silk)',
                  gap: 2,
                }}
              >
                <button
                  onClick={() => setAutonomous(true)}
                  style={{
                    padding: '3px 10px',
                    borderRadius: 999,
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: 11,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    background: autonomous ? 'var(--status-completed)' : 'transparent',
                    color: autonomous ? 'white' : 'var(--slate)',
                  }}
                >
                  <Zap size={11} /> Autonomous
                </button>
                <button
                  onClick={() => {
                    setAutonomous(false);
                    setLockProgress(0);
                    setLockTone('idle');
                  }}
                  style={{
                    padding: '3px 10px',
                    borderRadius: 999,
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: 11,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    background: !autonomous ? 'var(--charcoal)' : 'transparent',
                    color: !autonomous ? 'white' : 'var(--slate)',
                  }}
                >
                  <Hand size={11} /> Manual
                </button>
              </div>
            </div>
            <p style={{ fontSize: 12, color: 'var(--ash)', margin: '2px 0 0' }}>
              {autonomous
                ? 'Zero-Click Hands-Free AI · Auto-Starts on 2D Data Matrix · Auto-Verifies All Checkpoints'
                : 'Manual Step Mode · mvBlueFOX Precision Metrology'}
            </p>
          </div>
        </div>

        {/* Right Controls: Active Operator Chip Only (Minimalist) */}
        {shiftSession && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              padding: '6px 12px',
              borderRadius: 10,
              background: 'var(--bone-white)',
              border: '1px solid var(--stone)',
            }}
          >
            <UserCheck size={15} color="var(--status-completed)" />
            <div style={{ lineHeight: 1.25 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--charcoal)' }}>
                {shiftSession.operatorName}
              </div>
              <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>
                {shiftSession.shiftName}
              </div>
            </div>
            <button
              onClick={handleSignOutShift}
              title="End Shift Session"
              style={{ background: 'none', border: 'none', color: 'var(--ash)', cursor: 'pointer', padding: 2 }}
            >
              <LogOut size={13} />
            </button>
          </div>
        )}
      </div>

      {/* Collapsible Camera & Optical Engine Calibration Drawer */}
      {showCameraSettings && (
        <div className="card" style={{ padding: 20, border: '1px solid var(--stone)', background: 'var(--bone-white)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14, flexWrap: 'wrap', gap: 10 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--charcoal)' }}>
              Optical Engine &amp; mvBlueFOX Calibration · {selectedCamera}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => handleScanCameras(true)}
                disabled={detectingCams}
                style={{ minHeight: 30, fontSize: 11, padding: '0 12px', gap: 6 }}
              >
                <RotateCcw size={12} />
                {detectingCams ? 'Scanning...' : 'Detect & Auto-Attach Cameras'}
              </button>
              <button onClick={() => setShowCameraSettings(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ash)' }}>
                <X size={16} />
              </button>
            </div>
          </div>
          {(detectMsg || live?.camera?.last_error) && (
            <div
              className="font-mono"
              style={{
                marginBottom: 12,
                padding: '8px 12px',
                borderRadius: 8,
                fontSize: 11,
                background: 'var(--warm-white)',
                border: '1px solid var(--stone)',
                color: live?.camera?.last_error ? 'var(--status-rejected)' : 'var(--charcoal)',
              }}
            >
              {detectMsg || live?.camera?.last_error}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 14, alignItems: 'end' }}>
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--ash)', marginBottom: 4 }}>Python Vision Engine URL</label>
              <input className="input input-mono" value={engineInput} onChange={(e) => setEngineInput(e.target.value)} style={{ minHeight: 36 }} />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--ash)', marginBottom: 4 }}>Camera Source</label>
              <select className="input input-mono" value={camSource} onChange={(e) => setCamSource(e.target.value)} style={{ minHeight: 36 }}>
                <option value="bluefox:auto">mvBlueFOX Auto-Detect (Recommended)</option>
                {detectedCameras.map((cam) => (
                  <option key={cam.source} value={cam.source}>
                    {cam.label}{cam.assigned_slot ? ` · ${cam.assigned_slot}` : ''}{cam.locked_by_other_app ? ' [Locked by wxPropView]' : ''}
                  </option>
                ))}
                {!detectedCameras.some((c) => c.source === camSource) && camSource !== 'bluefox:auto' && !['bluefox:0', 'bluefox:1', 'bluefox:2', 'bluefox:3', '0', '1'].includes(camSource) && (
                  <option value={camSource}>{live?.camera?.label || camSource}</option>
                )}
                <option value="bluefox:0">mvBlueFOX #0 (Index 0)</option>
                <option value="bluefox:1">mvBlueFOX #1 (Index 1)</option>
                <option value="bluefox:2">mvBlueFOX #2 (Index 2)</option>
                <option value="bluefox:3">mvBlueFOX #3 (Index 3)</option>
                <option value="0">USB Camera #0</option>
                <option value="1">USB Camera #1</option>
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 11, color: 'var(--ash)', marginBottom: 4 }}>2D Barcode Input Mode</label>
              <select className="input" value={barcodeMode} onChange={(e) => setBarcodeMode(e.target.value as 'both' | 'scanner' | 'camera')} style={{ minHeight: 36 }}>
                <option value="both">Both (2D Scanner + Camera)</option>
                <option value="scanner">Hardware 2D Barcode Scanner Only</option>
                <option value="camera">Camera Software 2D Decoder Only</option>
              </select>
            </div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <label style={{ fontSize: 11, color: 'var(--ash)' }}>
                  ROI Inspection Frame ({cropSize <= 0 ? 'Full Frame 100%' : `${cropSize}px`})
                </label>
                {cropSize > 0 && (
                  <button
                    type="button"
                    onClick={() => setCropSize(0)}
                    className="font-mono"
                    style={{
                      fontSize: 10,
                      padding: '1px 6px',
                      borderRadius: 4,
                      border: '1px solid var(--copper-bronze)',
                      background: 'transparent',
                      color: 'var(--copper-bronze)',
                      cursor: 'pointer',
                    }}
                  >
                    Full Frame
                  </button>
                )}
              </div>
              <input
                type="range"
                min={0}
                max={1200}
                step={40}
                value={cropSize}
                onChange={(e) => {
                  const raw = Number(e.target.value);
                  setCropSize(raw <= 120 ? 0 : Math.max(240, raw));
                }}
                style={{ width: '100%', accentColor: 'var(--copper-bronze)' }}
              />
            </div>
            <div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--charcoal)', cursor: 'pointer', marginBottom: 6 }}>
                <input type="checkbox" checked={autoExp} onChange={(e) => setAutoExp(e.target.checked)} />
                Auto Exposure
              </label>
              {!autoExp && (
                <input
                  type="range"
                  min={5000}
                  max={250000}
                  step={5000}
                  value={exposureUs}
                  onChange={(e) => setExposureUs(Number(e.target.value))}
                  style={{ width: '100%', accentColor: 'var(--copper-bronze)' }}
                />
              )}
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--charcoal)', cursor: 'pointer' }}>
                <input type="checkbox" checked={autoWb} onChange={(e) => setAutoWb(e.target.checked)} />
                True-Color White Balance
              </label>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button className="btn btn-primary" onClick={handleApplyCameraConfig} disabled={savingCam} style={{ minHeight: 36, width: '100%' }}>
                {savingCam ? 'Applying...' : 'Apply Settings'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* HARD NC LINE-STOP CONTAINMENT INTERLOCK (Persisted in PostgreSQL — Blocks All Inspection) */}
      {activeLock && (
        <div
          className="card"
          style={{
            padding: 24,
            background: '#FDF7F7',
            border: '1.5px solid var(--status-rejected)',
            boxShadow: '0 12px 32px rgba(139, 58, 58, 0.14)',
          }}
        >
          <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 24, alignItems: 'start' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <span
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    background: 'var(--status-rejected)',
                    color: 'white',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Lock size={16} />
                </span>
                <div>
                  <div className="font-mono" style={{ fontSize: 11, fontWeight: 700, color: 'var(--status-rejected)', letterSpacing: '0.08em' }}>
                    INSPECTION HALTED · HIGHER AUTHORITY CLEARANCE REQUIRED
                  </div>
                  <h3 style={{ fontSize: 18, fontWeight: 700, color: 'var(--charcoal)', margin: 0 }}>
                    {activeLock.ncCode} — {activeLock.missingOperationName}
                  </h3>
                </div>
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                  gap: 10,
                  padding: 12,
                  borderRadius: 8,
                  background: 'white',
                  border: '1px solid rgba(139, 58, 58, 0.2)',
                  marginBottom: 16,
                  fontSize: 12,
                }}
              >
                <div>
                  <span style={{ color: 'var(--ash)', display: 'block', fontSize: 10, textTransform: 'uppercase' }}>Data Matrix</span>
                  <strong className="font-mono" style={{ color: 'var(--charcoal)' }}>{activeLock.dataMatrix}</strong>
                </div>
                <div>
                  <span style={{ color: 'var(--ash)', display: 'block', fontSize: 10, textTransform: 'uppercase' }}>Defect / AI</span>
                  <strong className="font-mono" style={{ color: 'var(--status-rejected)' }}>
                    {activeLock.aiClass || activeLock.defectType} ({Math.round((activeLock.aiConfidence || 0) * 100)}%)
                  </strong>
                </div>
                <div>
                  <span style={{ color: 'var(--ash)', display: 'block', fontSize: 10, textTransform: 'uppercase' }}>Operator & Shift</span>
                  <strong style={{ color: 'var(--charcoal)' }}>
                    {activeLock.operatorName || 'Unassigned'} · {activeLock.shiftName || '-'}
                  </strong>
                </div>
                <div>
                  <span style={{ color: 'var(--ash)', display: 'block', fontSize: 10, textTransform: 'uppercase' }}>Escalated At</span>
                  <strong className="font-mono" style={{ color: 'var(--charcoal)' }}>
                    {new Date(activeLock.escalatedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                  </strong>
                </div>
              </div>

              <form onSubmit={handleClearLock} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 500, color: 'var(--slate)', marginBottom: 4 }}>
                      Supervisor / Admin RFID Badge Tap
                    </label>
                    <input
                      autoFocus
                      className="input input-mono"
                      placeholder="Tap Admin / Supervisor RFID..."
                      value={clearNfcUid}
                      onChange={(e) => setClearNfcUid(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.preventDefault();
                      }}
                      style={{ minHeight: 38 }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 500, color: 'var(--slate)', marginBottom: 4 }}>
                      Master Key or Authority PIN
                    </label>
                    <input
                      type="password"
                      className="input input-mono"
                      placeholder="Enter Master Key or PIN..."
                      value={clearPin}
                      onChange={(e) => setClearPin(e.target.value)}
                      style={{ minHeight: 38 }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: 11, fontWeight: 500, color: 'var(--slate)', marginBottom: 4 }}>
                      Part Disposition
                    </label>
                    <select className="input" value={clearDisposition} onChange={(e) => setClearDisposition(e.target.value)} style={{ minHeight: 38 }}>
                      <option value="QUARANTINED">Quarantined (Red Bin)</option>
                      <option value="REWORK">Sent for Rework / Re-Tapping</option>
                      <option value="SCRAP">Scrapped</option>
                      <option value="FALSE_ALARM_OVERRIDE">Verified OK (False Alarm Override)</option>
                    </select>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    className="input"
                    placeholder="Reason / corrective action remarks (required for audit trail)..."
                    value={clearRemarks}
                    onChange={(e) => setClearRemarks(e.target.value)}
                    required
                    style={{ flex: 1, minHeight: 38, minWidth: 240 }}
                  />
                  <button
                    type="submit"
                    className="btn"
                    disabled={clearingLock}
                    style={{
                      minHeight: 38,
                      background: 'var(--status-rejected)',
                      color: 'white',
                      gap: 8,
                      padding: '0 18px',
                    }}
                  >
                    <Unlock size={15} />
                    {clearingLock ? 'Authorizing...' : 'Clear Lock & Resume Line'}
                  </button>
                </div>

                {clearError && (
                  <div style={{ fontSize: 12, color: 'var(--status-rejected)', fontWeight: 500 }}>{clearError}</div>
                )}
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Main Precision 2-Column Workspace */}
      <div
        className="grid-2-cols-tablet"
        style={{
          display: 'grid',
          gridTemplateColumns: '1.45fr 1fr',
          gap: 20,
          alignItems: 'start',
          opacity: activeLock ? 0.52 : 1,
          pointerEvents: activeLock ? 'none' : 'auto',
          transition: 'opacity 0.2s ease',
        }}
      >
        {/* LEFT: Leica-Style Optical Viewport with Autonomous Lock-On Ring */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <OpticalViewfinder
            engineUrl={engineUrl}
            live={live}
            engineOnline={engineOnline}
            selectedCamera={selectedCamera}
            onSelectCamera={setSelectedCamera}
            cameraOptions={[
              {
                id: 'CAM-1',
                label: `CAM-1 · M6 Thread${quadSlots['CAM-1']?.camera?.serial ? ` (${quadSlots['CAM-1'].camera.serial})` : ''}${quadSlots['CAM-1']?.camera?.connected ? ' ●' : ''}`,
              },
              {
                id: 'CAM-2',
                label: `CAM-2 · Flange Bore${quadSlots['CAM-2']?.camera?.serial ? ` (${quadSlots['CAM-2'].camera.serial})` : ''}${quadSlots['CAM-2']?.camera?.connected ? ' ●' : ''}`,
              },
              {
                id: 'CAM-3',
                label: `CAM-3 · Holset Hole #1${quadSlots['CAM-3']?.camera?.serial ? ` (${quadSlots['CAM-3'].camera.serial})` : ''}${quadSlots['CAM-3']?.camera?.connected ? ' ●' : ''}`,
              },
              {
                id: 'CAM-4',
                label: `CAM-4 · Holset Hole #2${quadSlots['CAM-4']?.camera?.serial ? ` (${quadSlots['CAM-4'].camera.serial})` : ''}${quadSlots['CAM-4']?.camera?.connected ? ' ●' : ''}`,
              },
            ]}
            expectedClass={activeSerial && !completedSummary ? activeCheckpoint?.spec.expectedClass : undefined}
            checkpointLabel={
              activeSerial && !completedSummary
                ? `STEP ${activeIndex + 1}/${checkpoints.length} · ${activeCheckpoint?.spec.shortName}`
                : 'AUTO-SCAN · 2D DATA MATRIX'
            }
            lockProgress={autonomous ? lockProgress : 0}
            lockTone={autonomous ? lockTone : 'idle'}
            lockHint={autonomous ? lockHint : undefined}
            showControlsToggle
            onToggleControls={() => setShowCameraSettings((v) => !v)}
            minHeight={500}
          />

          {stageMessage && (
            <div
              style={{
                padding: '12px 16px',
                borderRadius: 10,
                fontSize: 13,
                fontWeight: 500,
                display: 'flex',
                alignItems: 'center',
                gap: 10,
                background:
                  stageMessage.type === 'pass'
                    ? 'var(--status-completed-bg)'
                    : stageMessage.type === 'warn'
                    ? 'var(--status-in-progress-bg)'
                    : 'var(--status-rejected-bg)',
                color:
                  stageMessage.type === 'pass'
                    ? 'var(--status-completed)'
                    : stageMessage.type === 'warn'
                    ? 'var(--copper-dark)'
                    : 'var(--status-rejected)',
                border: '1px solid currentColor',
              }}
            >
              {stageMessage.type === 'pass' ? (
                <CheckCircle2 size={16} />
              ) : stageMessage.type === 'warn' ? (
                <AlertTriangle size={16} />
              ) : (
                <ShieldAlert size={16} />
              )}
              <span>{stageMessage.text}</span>
            </div>
          )}
        </div>

        {/* RIGHT: Auto-Detected Part Serial & Autonomous 4-Step Pipeline */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Part Data Matrix Card */}
          <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <span className="font-mono" style={{ fontSize: 11, fontWeight: 600, color: 'var(--ash)', letterSpacing: '0.07em' }}>
                01 · 2D DATA MATRIX AUTO-TRIGGER
              </span>
              {activeSerial && (
                <button
                  onClick={handleResetPart}
                  style={{
                    background: 'none',
                    border: 'none',
                    fontSize: 12,
                    color: 'var(--copper-bronze)',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    fontWeight: 500,
                  }}
                >
                  <RotateCcw size={13} /> Reset
                </button>
              )}
            </div>

            {activeSerial ? (
              <div
                style={{
                  padding: '12px 14px',
                  borderRadius: 10,
                  background: 'white',
                  border: '1px solid var(--copper-bronze)',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                }}
              >
                <div>
                  <div className="font-mono" style={{ fontSize: 10, color: 'var(--status-completed)', fontWeight: 700 }}>
                    ✓ 2D DATA MATRIX SCANNED
                  </div>
                  <div className="font-mono" style={{ fontSize: 16, fontWeight: 700, color: 'var(--charcoal)' }}>
                    {activeSerial}
                  </div>
                </div>
                <span
                  className="badge"
                  style={{
                    background: completedSummary
                      ? completedSummary.result === 'PASS'
                        ? 'var(--status-completed)'
                        : 'var(--status-rejected)'
                      : fixtureSeated
                      ? '#DC2626'
                      : '#D97706',
                    color: 'white',
                    fontWeight: 700,
                  }}
                >
                  {completedSummary
                    ? completedSummary.result
                    : fixtureSeated
                    ? `● INSPECTING (${activeIndex + 1}/${checkpoints.length})`
                    : 'SEAT PART'}
                </span>
              </div>
            ) : (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleStartPart();
                }}
                style={{ display: 'flex', gap: 8 }}
              >
                <input
                  ref={dmInputRef}
                  className="input input-mono"
                  placeholder={autonomous ? 'Show 2D Data Matrix to camera (or scan/type)...' : 'Scan or type Data Matrix serial...'}
                  value={dataMatrix}
                  onChange={(e) => setDataMatrix(e.target.value)}
                  style={{ minHeight: 40 }}
                />
                <button type="submit" className="btn btn-secondary" style={{ minHeight: 40, padding: '0 14px', flexShrink: 0, gap: 6 }}>
                  Start <ArrowRight size={14} />
                </button>
              </form>
            )}

            {/* Blocked Re-Scan Notice: Already Cleared (All Green) OR Denied (Not Rework) */}
            {blockedScanNotice && (
              <div
                style={{
                  marginTop: 12,
                  padding: '14px 16px',
                  borderRadius: 10,
                  background:
                    blockedScanNotice.decision === 'BLOCK_ALREADY_PASSED'
                      ? 'var(--status-completed-bg)'
                      : '#FBF1F1',
                  border: `1.5px solid ${
                    blockedScanNotice.decision === 'BLOCK_ALREADY_PASSED'
                      ? 'var(--status-completed)'
                      : 'var(--status-rejected)'
                  }`,
                  display: 'flex',
                  gap: 10,
                  alignItems: 'flex-start',
                }}
              >
                {blockedScanNotice.decision === 'BLOCK_ALREADY_PASSED' ? (
                  <CheckCircle2 size={18} color="var(--status-completed)" style={{ flexShrink: 0, marginTop: 1 }} />
                ) : (
                  <XCircle size={18} color="var(--status-rejected)" style={{ flexShrink: 0, marginTop: 1 }} />
                )}
                <div style={{ fontSize: 12, lineHeight: 1.45 }}>
                  <div
                    style={{
                      fontWeight: 700,
                      color:
                        blockedScanNotice.decision === 'BLOCK_ALREADY_PASSED'
                          ? 'var(--status-completed)'
                          : 'var(--status-rejected)',
                    }}
                  >
                    {blockedScanNotice.title} — <span className="font-mono">{blockedScanNotice.serial}</span>
                  </div>
                  <div style={{ color: 'var(--slate)', marginTop: 2 }}>{blockedScanNotice.message}</div>
                  {autoResetCountdown !== null && (
                    <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', marginTop: 4 }}>
                      Ready for next part in {autoResetCountdown}s...
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Authorized Rework Re-Inspection Banner */}
            {partHistory?.scanDecision === 'ALLOW_REWORK_RESCAN' && activeSerial && (
              <div
                style={{
                  marginTop: 12,
                  padding: '12px 14px',
                  borderRadius: 10,
                  background: 'var(--status-in-progress-bg)',
                  border: '1px solid rgba(198, 139, 47, 0.45)',
                  display: 'flex',
                  gap: 10,
                  alignItems: 'flex-start',
                }}
              >
                <AlertTriangle size={17} color="var(--copper-bronze)" style={{ flexShrink: 0, marginTop: 1 }} />
                <div style={{ fontSize: 12, lineHeight: 1.45 }}>
                  <div style={{ fontWeight: 700, color: 'var(--copper-dark)' }}>
                    REWORK RE-INSPECTION AUTHORIZED ({partHistory.priorNcCount} prior NC)
                  </div>
                  <div style={{ color: 'var(--slate)', marginTop: 2 }}>
                    Prior NC <span className="font-mono">{partHistory.latestNc?.ncCode}</span> ({partHistory.latestNc?.missingOperationName}) was closed as <strong>REWORK</strong>. This re-scan will be logged in Repeat-NC reports.
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Autonomous 4-Checkpoint Sequence Card */}
          <div className="card" style={{ padding: 20, border: '1px solid var(--silk)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <span className="font-mono" style={{ fontSize: 11, fontWeight: 600, color: 'var(--ash)', letterSpacing: '0.07em' }}>
                02 · AUTONOMOUS CHECKPOINT SEQUENCE
              </span>
              <span className="font-mono" style={{ fontSize: 11, color: 'var(--copper-bronze)', fontWeight: 600 }}>
                {checkpoints.filter((c) => c.status === 'PASSED').length} / {checkpoints.length} VERIFIED
              </span>
            </div>

            {/* Configurable Camera Repositioning Resting Period (for 1-Camera Setup) */}
            {autonomous && (
              <div
                style={{
                  marginBottom: 14,
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'var(--bone-white)',
                  border: '1px solid var(--silk)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span className="font-mono" style={{ fontSize: 10, color: 'var(--slate)', fontWeight: 600 }}>
                    REST PERIOD BETWEEN CHECKS: {stepRestSec}s · HOLD: {(passHoldMs / 1000).toFixed(1)}s
                  </span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {[0, 3, 5, 8, 12].map((sec) => (
                      <button
                        key={sec}
                        type="button"
                        onClick={() => updateStepRestSec(sec)}
                        className="font-mono"
                        style={{
                          padding: '2px 7px',
                          borderRadius: 6,
                          fontSize: 10,
                          fontWeight: 600,
                          cursor: 'pointer',
                          border: stepRestSec === sec ? '1px solid var(--copper-bronze)' : '1px solid var(--silk)',
                          background: stepRestSec === sec ? 'var(--copper-bronze)' : 'white',
                          color: stepRestSec === sec ? 'white' : 'var(--slate)',
                        }}
                      >
                        {sec}s
                      </button>
                    ))}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <span style={{ fontSize: 11, color: 'var(--ash)' }}>AI Patience:</span>
                  <div style={{ display: 'flex', gap: 4 }}>
                    {[
                      { label: 'Normal (1.5s)', p: 1500, f: 2400 },
                      { label: 'Patient (2.0s)', p: 2000, f: 3000 },
                      { label: 'Extra Patient (3.0s)', p: 3000, f: 4200 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => updateHoldDurations(preset.p, preset.f)}
                        style={{
                          padding: '2px 8px',
                          borderRadius: 6,
                          fontSize: 10,
                          fontWeight: 500,
                          cursor: 'pointer',
                          border: passHoldMs === preset.p ? '1px solid var(--charcoal)' : '1px solid var(--silk)',
                          background: passHoldMs === preset.p ? 'var(--charcoal)' : 'white',
                          color: passHoldMs === preset.p ? 'white' : 'var(--slate)',
                        }}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
                {restRemainingSec > 0 && activeSerial && !completedSummary && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: 4, borderTop: '1px solid var(--silk)' }}>
                    <span className="font-mono" style={{ fontSize: 11, color: 'var(--copper-dark)', fontWeight: 600 }}>
                      PAUSED FOR POSITIONING ({restRemainingSec}s)...
                    </span>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        fixtureGraceUntilRef.current = 0;
                        stepCooldownUntilRef.current = 0;
                        setRestRemainingSec(0);
                      }}
                      style={{ minHeight: 26, padding: '0 10px', fontSize: 11 }}
                    >
                      Ready Now
                    </button>
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {checkpoints.map((item, idx) => {
                const isCurrent = Boolean(activeSerial && !completedSummary && idx === activeIndex);
                const isPass = item.status === 'PASSED';
                const isFail = item.status === 'FAILED';

                return (
                  <div
                    key={item.spec.id}
                    style={{
                      padding: '13px 14px',
                      borderRadius: 10,
                      background: isCurrent ? 'white' : isPass ? 'var(--status-completed-bg)' : isFail ? 'var(--status-rejected-bg)' : 'var(--bone-white)',
                      border: isCurrent
                        ? '1.5px solid var(--copper-bronze)'
                        : isPass
                        ? '1px solid rgba(58, 107, 74, 0.25)'
                        : isFail
                        ? '1px solid rgba(139, 58, 58, 0.35)'
                        : '1px solid var(--silk)',
                      transition: 'all 0.18s ease',
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div
                          style={{
                            width: 24,
                            height: 24,
                            borderRadius: '50%',
                            background: isPass
                              ? 'var(--status-completed)'
                              : isFail
                              ? 'var(--status-rejected)'
                              : isCurrent
                              ? 'var(--copper-bronze)'
                              : 'var(--silk)',
                            color: isPass || isFail || isCurrent ? 'white' : 'var(--slate)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: 11,
                            fontWeight: 600,
                            flexShrink: 0,
                          }}
                        >
                          {isPass ? <Check size={13} /> : isFail ? <X size={13} /> : idx + 1}
                        </div>
                        <div>
                          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--charcoal)' }}>
                            {item.spec.name}
                          </div>
                          <div className="font-mono" style={{ fontSize: 10, color: 'var(--ash)', marginTop: 2 }}>
                            {item.spec.cameraSlot} · {item.spec.balloon}
                          </div>
                        </div>
                      </div>

                      {item.aiConfidence !== undefined ? (
                        <span
                          className="font-mono"
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            color: isPass ? 'var(--status-completed)' : 'var(--status-rejected)',
                          }}
                        >
                          {Math.round(item.aiConfidence * 100)}%
                        </span>
                      ) : isCurrent && autonomous ? (
                        <span className="font-mono" style={{ fontSize: 10, color: 'var(--copper-bronze)', fontWeight: 600 }}>
                          {lockProgress > 0.05 ? `${Math.round(lockProgress * 100)}%` : 'TRACKING'}
                        </span>
                      ) : null}
                    </div>

                    {isCurrent && (
                      <div style={{ marginTop: 8, paddingLeft: 34 }}>
                        <div style={{ fontSize: 11, color: 'var(--slate)', lineHeight: 1.45 }}>
                          {item.spec.guidance}
                        </div>
                        {autonomous && (
                          <div style={{ marginTop: 8, height: 4, borderRadius: 2, background: 'var(--linen)', overflow: 'hidden' }}>
                            <div
                              style={{
                                width: `${Math.round(lockProgress * 100)}%`,
                                height: '100%',
                                background: lockTone === 'fail' ? 'var(--status-rejected)' : 'var(--status-completed)',
                                transition: 'width 0.14s linear',
                              }}
                            />
                          </div>
                        )}
                      </div>
                    )}

                    {item.spec.infersCheckpoints && isPass && (
                      <div
                        className="font-mono"
                        style={{
                          marginTop: 8,
                          marginLeft: 34,
                          fontSize: 10,
                          color: 'var(--status-completed)',
                          padding: '4px 8px',
                          borderRadius: 6,
                          background: 'rgba(58, 107, 74, 0.08)',
                          display: 'inline-block',
                        }}
                      >
                        M6 #1 & M6 #2 PASSED BY OPERATION INFERENCE
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Bottom Status: Completely Hands-Free in Autonomous Mode; Manual buttons only in Manual Mode */}
            <div style={{ marginTop: 18 }}>
              {completedSummary ? (
                <div
                  style={{
                    padding: 16,
                    borderRadius: 10,
                    background: completedSummary.result === 'PASS' ? 'var(--status-completed-bg)' : 'var(--status-rejected-bg)',
                    border: `1px solid ${completedSummary.result === 'PASS' ? 'var(--status-completed)' : 'var(--status-rejected)'}`,
                    textAlign: 'center',
                  }}
                >
                  <div style={{ fontSize: 15, fontWeight: 700, color: completedSummary.result === 'PASS' ? 'var(--status-completed)' : 'var(--status-rejected)' }}>
                    {completedSummary.result === 'PASS' ? 'PART VERIFIED & RELEASED' : 'PART FAILED — NC ESCALATED'}
                  </div>
                  <div className="font-mono" style={{ fontSize: 11, color: 'var(--slate)', marginTop: 4 }}>
                    {completedSummary.serial} · Scan #{completedSummary.scanAttempt}
                    {completedSummary.isRepeatNc ? ` · REPEAT-NC (${completedSummary.priorNcCode})` : ''}
                  </div>
                  {autoResetCountdown !== null ? (
                    <div className="font-mono" style={{ fontSize: 11, color: 'var(--status-completed)', marginTop: 8 }}>
                      Ready for next 2D Data Matrix in {autoResetCountdown}s...
                    </div>
                  ) : (
                    <button
                      className="btn btn-primary"
                      onClick={handleResetPart}
                      style={{ marginTop: 12, width: '100%', minHeight: 38 }}
                    >
                      Ready for Next Housing
                    </button>
                  )}
                </div>
              ) : autonomous ? (
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 10,
                    background: 'var(--bone-white)',
                    border: '1px solid var(--silk)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 12,
                    color: 'var(--slate)',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <Zap size={14} color="var(--status-completed)" />
                    {activeSerial
                      ? 'Hands-Free AI Active — hold feature steady in reticle to auto-verify'
                      : 'Hands-Free Standby — show 2D Data Matrix to camera to begin'}
                  </span>
                  <span className="font-mono" style={{ fontSize: 10, color: 'var(--ash)' }}>NO CLICKS</span>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <button
                    className="btn btn-primary"
                    disabled={!activeSerial || isCapturing || !engineOnline}
                    onClick={() => handleVerifyCheckpoint(false)}
                    style={{ width: '100%', minHeight: 44, fontSize: 14, fontWeight: 600, gap: 8 }}
                  >
                    <CheckCircle2 size={16} />
                    {isCapturing
                      ? 'Evaluating Frame...'
                      : activeSerial
                      ? `Verify ${activeCheckpoint?.spec.shortName}`
                      : 'Load Serial to Begin'}
                  </button>
                  {activeSerial && (
                    <button
                      className="btn btn-danger"
                      disabled={isCapturing || !engineOnline}
                      onClick={() => handleVerifyCheckpoint(true)}
                      style={{ width: '100%', minHeight: 34, fontSize: 12, gap: 6 }}
                    >
                      <XCircle size={14} /> Flag Missing Operation & Trigger NC Lock
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* NFC Worker Shift Tap-In Modal */}
      {showNfcModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(28, 26, 24, 0.48)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
          onClick={() => setShowNfcModal(false)}
        >
          <div
            className="card"
            style={{ width: 440, maxWidth: '92vw', padding: 28, background: 'var(--bone-white)', border: '1px solid var(--stone)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: 9,
                    background: 'rgba(105, 64, 60, 0.1)',
                    color: 'var(--copper-bronze)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Nfc size={18} />
                </div>
                <div>
                  <h3 style={{ fontSize: 16, fontWeight: 600, color: 'var(--charcoal)', margin: 0 }}>
                    Worker NFC Shift Tap-In
                  </h3>
                  <div className="font-mono" style={{ fontSize: 11, color: 'var(--ash)' }}>
                    {currentShift} · {STATION_NAME}
                  </div>
                </div>
              </div>
              <button onClick={() => setShowNfcModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ash)' }}>
                <X size={18} />
              </button>
            </div>

            <p style={{ fontSize: 13, color: 'var(--slate)', marginBottom: 16, lineHeight: 1.5 }}>
              Tap the worker&apos;s NFC badge on the USB reader (or type Employee Code). All parts inspected during this shift will be logged to this operator in PostgreSQL.
            </p>

            <form onSubmit={handleNfcTapSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                autoFocus
                className="input input-mono"
                placeholder="Tap NFC card now or enter Employee Code..."
                value={nfcInput}
                onChange={(e) => setNfcInput(e.target.value)}
              />
              {nfcError && (
                <div style={{ fontSize: 12, color: 'var(--status-rejected)' }}>{nfcError}</div>
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4 }}>
                <Link to="/pqc/vision-results" style={{ fontSize: 12, color: 'var(--copper-bronze)', textDecoration: 'none' }}>
                  Manage NFC Badges →
                </Link>
                <button type="submit" className="btn btn-primary" disabled={nfcLoading} style={{ minHeight: 40 }}>
                  {nfcLoading ? 'Verifying...' : 'Confirm Tap-In'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
