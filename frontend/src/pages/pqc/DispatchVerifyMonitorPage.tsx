import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  Maximize2,
  Minimize2,
  ScanBarcode,
  Volume2,
  VolumeX,
  RotateCcw,
  Check,
  X,
  Minus,
  Loader2,
  ArrowUpRight,
} from 'lucide-react';
import {
  SABRE_CHECKPOINTS,
  verifyPartForDispatch,
  getDispatchGateSummary,
  type DispatchVerifyResponse,
  type DispatchGateSummaryResponse,
  type DispatchScanLogRecord,
  type VisionCheckpointRecord,
} from '@/api/vision.api';
import { useAuthStore } from '@/store/authStore';
import { canAccessSidebarPath } from '@/lib/sidebarPermissions';

// Austere Industrial Metrology Palette — Matte Obsidian + Honest Signal Colors
const P = {
  bg: '#090909',
  rail: '#0E0E0D',
  hairline: 'rgba(255, 255, 255, 0.08)',
  hairlineStrong: 'rgba(255, 255, 255, 0.14)',
  ink: '#F2EFEA',
  inkSoft: '#A39E95',
  inkDim: '#6B6760',
  green: '#10B981',
  greenTint: 'rgba(16, 185, 129, 0.08)',
  red: '#E11D48',
  redTint: 'rgba(225, 29, 72, 0.09)',
  amber: '#F59E0B',
  amberTint: 'rgba(245, 158, 11, 0.08)',
};

const CLASS_LABEL: Record<string, string> = {
  thread_present: 'Thread verified',
  thread_missing: 'Missing thread',
  missing_thread: 'Missing thread',
  hole_present: 'Hole verified',
  hole_missing: 'Missing hole',
  missing_hole: 'Missing hole',
  wrong_part: 'Wrong part',
  threaded: 'Thread verified',
  plain: 'Hole verified',
};

function formatIst(ts?: string | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return ts;
  }
}

function formatIstTime(ts?: string | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleTimeString('en-IN', {
      timeZone: 'Asia/Kolkata',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return ts;
  }
}

function playDispatchTone(tone: 'GREEN' | 'RED' | 'AMBER') {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const beep = (freq: number, start: number, dur: number, vol = 0.075, wave: OscillatorType = 'sine') => {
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

    if (tone === 'GREEN') {
      beep(880, 0, 0.09, 0.07);
      beep(1174.66, 0.1, 0.16, 0.08);
    } else if (tone === 'RED') {
      beep(245, 0, 0.2, 0.11, 'sawtooth');
      beep(185, 0.23, 0.28, 0.11, 'sawtooth');
    } else {
      beep(580, 0, 0.1, 0.07, 'triangle');
      beep(460, 0.13, 0.14, 0.07, 'triangle');
    }
  } catch {
    // optional
  }
}

interface SectionRow {
  key: string;
  indexLabel: string;
  slot: string;
  name: string;
  balloon: string;
  status: 'PASS' | 'FAIL' | 'UNSCANNED';
  detail: string;
  confidence?: number | null;
}

export default function DispatchVerifyMonitorPage() {
  const currentUser = useAuthStore((s) => s.user);
  const canOpenResults = canAccessSidebarPath(currentUser, '/pqc/vision-results');

  const [manualInput, setManualInput] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [result, setResult] = useState<DispatchVerifyResponse | null>(null);
  const [summary, setSummary] = useState<DispatchGateSummaryResponse | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const hidBufRef = useRef('');
  const hidLastKeyRef = useRef(0);
  const lastProcessedScanRef = useRef<{ serial: string; at: number }>({ serial: '', at: 0 });
  const soundEnabledRef = useRef(soundEnabled);
  const verifyingRef = useRef(false);

  useEffect(() => {
    soundEnabledRef.current = soundEnabled;
  }, [soundEnabled]);

  const loadSummary = useCallback(async () => {
    try {
      const data = await getDispatchGateSummary();
      setSummary(data);
    } catch {
      // silent background sync
    }
  }, []);

  useEffect(() => {
    void loadSummary();
    const timer = setInterval(() => void loadSummary(), 8000);
    return () => clearInterval(timer);
  }, [loadSummary]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignore
    }
  };

  const runVerification = useCallback(
    async (rawSerial: string, recordScan = true) => {
      const clean = rawSerial.replace(/[\r\n\t]+/g, '').trim();
      if (!clean || verifyingRef.current) return;

      // Prevent continuous-beam USB barcode scanners from spam-firing the exact same part repeatedly
      const now = Date.now();
      if (
        recordScan &&
        lastProcessedScanRef.current.serial.toLowerCase() === clean.toLowerCase() &&
        now - lastProcessedScanRef.current.at < 5000
      ) {
        setManualInput('');
        return;
      }

      verifyingRef.current = true;
      setVerifying(true);
      setScanError(null);

      try {
        const res = await verifyPartForDispatch(clean, {
          stationName: 'DISPATCH-1',
          recordScan,
        });
        lastProcessedScanRef.current = { serial: clean, at: Date.now() };
        setResult(res);
        setManualInput('');

        if (recordScan && !res.duplicateScan && soundEnabledRef.current) {
          playDispatchTone(res.tone);
        }
        if (recordScan) {
          void loadSummary();
        }
      } catch (err: any) {
        setScanError(err?.response?.data?.error || 'Verification failed. Check network connection.');
      } finally {
        verifyingRef.current = false;
        setVerifying(false);
      }
    },
    [loadSummary]
  );

  // Global always-on USB HID 2D Data Matrix scanner capture
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setResult(null);
        setScanError(null);
        lastProcessedScanRef.current = { serial: '', at: 0 };
        return;
      }

      // Ignore pure modifier keypresses (Shift/CapsLock for uppercase CIE-... codes) without breaking timing
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta' || e.key === 'CapsLock') {
        return;
      }

      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') {
        return;
      }

      const now = Date.now();
      const gap = now - hidLastKeyRef.current;

      if (e.key === 'Enter' || e.key === 'Tab') {
        const captured = hidBufRef.current.trim();
        hidBufRef.current = '';
        if (captured.length >= 4 && gap < 350) {
          e.preventDefault();
          e.stopPropagation();
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
          void runVerification(captured, true);
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (gap > 220) {
          hidBufRef.current = e.key;
        } else {
          hidBufRef.current += e.key;
        }
        hidLastKeyRef.current = now;
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [runVerification]);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (manualInput.trim()) {
      void runVerification(manualInput, true);
    }
  };

  // Normalize 4 optical inspection sections cleanly against DB checkpoints
  const sectionRows: SectionRow[] = useMemo(() => {
    if (!result) return [];
    const dbCps: VisionCheckpointRecord[] = result.checkpoints || [];
    const matchedIds = new Set<string>();

    const rows: SectionRow[] = SABRE_CHECKPOINTS.map((spec, idx) => {
      const found = dbCps.find((cp) => {
        const cpId = (cp.checkpointId || '').toLowerCase();
        const cpName = (cp.checkpointName || cp.name || '').toLowerCase();
        return (
          (cpId && cpId === spec.id.toLowerCase()) ||
          (cpName && (cpName.includes(spec.shortName.toLowerCase()) || cpName === spec.name.toLowerCase()))
        );
      });

      if (found) {
        if (found.id) matchedIds.add(found.id);
        else if (found.checkpointId) matchedIds.add(found.checkpointId);

        const rawStatus = (found.resultStatus || found.result || '').toUpperCase();
        const isPass = rawStatus === 'PASS';
        const detail =
          (!isPass && found.defectType ? found.defectType.replace(/_/g, ' ').toLowerCase() : null) ||
          (found.aiClass ? CLASS_LABEL[found.aiClass.toLowerCase()] || found.aiClass : null) ||
          (isPass ? 'Verified' : 'Defect detected');

        return {
          key: spec.id,
          indexLabel: `0${idx + 1}`,
          slot: spec.cameraSlot,
          name: found.checkpointName || found.name || spec.name,
          balloon: found.balloon || spec.balloon,
          status: isPass ? 'PASS' : 'FAIL',
          detail: detail.charAt(0).toUpperCase() + detail.slice(1),
          confidence: found.aiConfidence ?? null,
        };
      }

      return {
        key: spec.id,
        indexLabel: `0${idx + 1}`,
        slot: spec.cameraSlot,
        name: spec.name,
        balloon: spec.balloon,
        status: 'UNSCANNED',
        detail: result.verdict === 'NOT_INSPECTED' ? 'Not yet inspected' : 'No record',
        confidence: null,
      };
    });

    dbCps.forEach((cp, i) => {
      const idKey = cp.id || cp.checkpointId || `extra-${i}`;
      if (matchedIds.has(idKey)) return;
      const alreadyByName = rows.some(
        (r) => r.name.toLowerCase() === (cp.checkpointName || cp.name || '').toLowerCase()
      );
      if (alreadyByName) return;

      const rawStatus = (cp.resultStatus || cp.result || '').toUpperCase();
      const isPass = rawStatus === 'PASS';
      rows.push({
        key: idKey,
        indexLabel: `0${rows.length + 1}`,
        slot: cp.checkpointId || `CP-${rows.length + 1}`,
        name: cp.checkpointName || cp.name || 'Inspection Checkpoint',
        balloon: cp.balloon || '—',
        status: isPass ? 'PASS' : 'FAIL',
        detail:
          (!isPass && cp.defectType ? cp.defectType.replace(/_/g, ' ') : null) ||
          (cp.aiClass ? CLASS_LABEL[cp.aiClass.toLowerCase()] || cp.aiClass : isPass ? 'Verified' : 'Failed'),
        confidence: cp.aiConfidence ?? null,
      });
    });

    return rows;
  }, [result]);

  const signalColor = !result
    ? P.hairlineStrong
    : result.tone === 'GREEN'
    ? P.green
    : result.tone === 'RED'
    ? P.red
    : P.amber;

  const signalTint = !result
    ? 'transparent'
    : result.tone === 'GREEN'
    ? P.greenTint
    : result.tone === 'RED'
    ? P.redTint
    : P.amberTint;

  const verdictWord = useMemo(() => {
    if (!result) return '';
    switch (result.verdict) {
      case 'APPROVED':
        return 'CLEARED FOR DISPATCH';
      case 'REJECTED_NC_LOCKED':
        return 'DO NOT DISPATCH — NC LOCKED';
      case 'REWORK_PENDING_REINSPECTION':
        return 'HOLD — REWORK NOT RE-INSPECTED';
      case 'REJECTED_DISPOSITION':
        return result.latestNc?.disposition
          ? `REJECTED · ${result.latestNc.disposition}`
          : 'REJECTED — DO NOT DISPATCH';
      case 'NOT_INSPECTED':
        return 'NOT YET INSPECTED';
    }
  }, [result]);

  const dotColorForVerdict = (v: string) =>
    v === 'APPROVED' ? P.green : v === 'NOT_INSPECTED' ? P.amber : P.red;

  const clearedCount = sectionRows.filter((r) => r.status === 'PASS').length;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 200,
        background: P.bg,
        color: P.ink,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif',
      }}
    >
      {/* Top Bar — Quiet, Single-Row Instrument Strip */}
      <header
        style={{
          height: 46,
          minHeight: 46,
          padding: '0 16px',
          background: P.rail,
          borderBottom: `1px solid ${P.hairline}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0 }}>
          <Link
            to={canOpenResults ? '/pqc/vision-results' : '/pqc/vision-floor'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              color: P.inkSoft,
              fontSize: 12,
              textDecoration: 'none',
              flexShrink: 0,
            }}
          >
            <ArrowLeft size={14} />
            <span>Back</span>
          </Link>

          <span style={{ width: 1, height: 14, background: P.hairline }} />

          <span
            className="font-mono"
            style={{
              fontSize: 11.5,
              fontWeight: 600,
              letterSpacing: '0.12em',
              color: P.ink,
              whiteSpace: 'nowrap',
            }}
          >
            DISPATCH VERIFY
          </span>

          <span
            className="font-mono"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 10.5,
              color: P.inkDim,
              whiteSpace: 'nowrap',
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: P.green,
                display: 'inline-block',
              }}
            />
            Scanner ready
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <form onSubmit={handleManualSubmit} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <ScanBarcode
                size={13}
                color={P.inkDim}
                style={{ position: 'absolute', left: 9, pointerEvents: 'none' }}
              />
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="Scan or enter 2D serial"
                className="font-mono"
                style={{
                  height: 30,
                  width: 210,
                  padding: '0 10px 0 28px',
                  borderRadius: 4,
                  background: P.bg,
                  border: `1px solid ${P.hairline}`,
                  color: P.ink,
                  fontSize: 11.5,
                  outline: 'none',
                }}
              />
            </div>
            {manualInput.trim() && (
              <button
                type="submit"
                disabled={verifying}
                className="font-mono"
                style={{
                  height: 30,
                  padding: '0 11px',
                  borderRadius: 4,
                  border: `1px solid ${P.hairlineStrong}`,
                  background: P.ink,
                  color: P.bg,
                  fontSize: 11,
                  fontWeight: 700,
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 5,
                }}
              >
                {verifying ? <Loader2 size={12} className="animate-spin" /> : 'Verify'}
              </button>
            )}
          </form>

          {result && (
            <button
              type="button"
              onClick={(e) => {
                e.currentTarget.blur();
                setResult(null);
                setScanError(null);
                lastProcessedScanRef.current = { serial: '', at: 0 };
              }}
              style={{
                height: 30,
                width: 30,
                borderRadius: 4,
                background: 'transparent',
                border: `1px solid ${P.hairline}`,
                color: P.inkSoft,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
              title="Reset (Esc)"
            >
              <RotateCcw size={13} />
            </button>
          )}

          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            style={{
              height: 30,
              width: 30,
              borderRadius: 4,
              background: 'transparent',
              border: `1px solid ${P.hairline}`,
              color: soundEnabled ? P.ink : P.inkDim,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
            title={soundEnabled ? 'Mute tone' : 'Unmute tone'}
          >
            {soundEnabled ? <Volume2 size={13} /> : <VolumeX size={13} />}
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            style={{
              height: 30,
              width: 30,
              borderRadius: 4,
              background: 'transparent',
              border: `1px solid ${P.hairline}`,
              color: P.inkSoft,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
            title="Toggle fullscreen"
          >
            {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        </div>
      </header>

      {/* Main Split: Primary Verification Stage + Quiet History Rail */}
      <div
        className="dispatch-main-layout"
        style={{
          flex: 1,
          display: 'flex',
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        {/* Primary Stage */}
        <main
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            padding: '28px 36px',
            display: 'flex',
            flexDirection: 'column',
            overflowY: 'auto',
          }}
        >
          {scanError && (
            <div
              style={{
                marginBottom: 20,
                padding: '10px 14px',
                borderLeft: `3px solid ${P.red}`,
                background: P.redTint,
                color: P.ink,
                fontSize: 13,
              }}
            >
              {scanError}
            </div>
          )}

          {!result ? (
            /* STANDBY — Serene, Honest, Zero Noise */
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                gap: 20,
                paddingBottom: 28,
              }}
            >
              {/* Minimal optical reticle corners */}
              <div
                style={{
                  position: 'relative',
                  width: 72,
                  height: 72,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <span style={{ position: 'absolute', top: 0, left: 0, width: 12, height: 12, borderTop: `1.5px solid ${P.inkDim}`, borderLeft: `1.5px solid ${P.inkDim}` }} />
                <span style={{ position: 'absolute', top: 0, right: 0, width: 12, height: 12, borderTop: `1.5px solid ${P.inkDim}`, borderRight: `1.5px solid ${P.inkDim}` }} />
                <span style={{ position: 'absolute', bottom: 0, left: 0, width: 12, height: 12, borderBottom: `1.5px solid ${P.inkDim}`, borderLeft: `1.5px solid ${P.inkDim}` }} />
                <span style={{ position: 'absolute', bottom: 0, right: 0, width: 12, height: 12, borderBottom: `1.5px solid ${P.inkDim}`, borderRight: `1.5px solid ${P.inkDim}` }} />
                <ScanBarcode size={28} color={P.inkSoft} strokeWidth={1.6} />
              </div>

              <div>
                <h1
                  style={{
                    fontSize: 26,
                    fontWeight: 600,
                    letterSpacing: '-0.02em',
                    color: P.ink,
                    margin: 0,
                  }}
                >
                  Ready to Verify
                </h1>
                <p
                  style={{
                    fontSize: 13.5,
                    color: P.inkDim,
                    margin: '8px 0 0',
                  }}
                >
                  Scan the part&apos;s 2D Data Matrix before dispatch
                </p>
              </div>
            </div>
          ) : (
            /* SCANNED PART — Bold Authoritative Signal + Clean 4-Section Ledger */
            <div
              style={{
                width: '100%',
                maxWidth: 980,
                margin: '0 auto',
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              {/* 1. Primary Verdict Block — Single Bold 5px Vertical Signal Bar */}
              <section
                style={{
                  borderLeft: `5px solid ${signalColor}`,
                  background: signalTint,
                  padding: '24px 28px',
                  display: 'flex',
                  alignItems: 'flex-end',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 20,
                }}
              >
                <div style={{ minWidth: 0, flex: '1 1 380px' }}>
                  <div
                    className="font-mono"
                    style={{
                      fontSize: 11,
                      letterSpacing: '0.14em',
                      color: P.inkSoft,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      flexWrap: 'wrap',
                    }}
                  >
                    <span>PRE-DISPATCH VERDICT</span>
                    <span>·</span>
                    <span>{formatIstTime(result.verifiedAt)} IST</span>
                    {result.duplicateScan && (
                      <>
                        <span>·</span>
                        <span style={{ color: P.inkDim }}>ALREADY LOGGED TODAY</span>
                      </>
                    )}
                    {result.wasReworkedAndPassed && (
                      <>
                        <span>·</span>
                        <span style={{ color: P.green, fontWeight: 700 }}>REWORKED &amp; RE-PASSED</span>
                      </>
                    )}
                  </div>

                  <div
                    style={{
                      fontSize: 'clamp(30px, 4vw, 46px)',
                      fontWeight: 800,
                      letterSpacing: '-0.03em',
                      lineHeight: 1.08,
                      color: signalColor,
                      marginTop: 8,
                    }}
                  >
                    {verdictWord}
                  </div>

                  <p
                    style={{
                      fontSize: 14.5,
                      color: P.ink,
                      margin: '10px 0 0',
                      lineHeight: 1.45,
                      fontWeight: 400,
                    }}
                  >
                    {result.subheadline}
                  </p>
                </div>

                <div style={{ textAlign: 'right', flexShrink: 0 }}>
                  <div className="font-mono" style={{ fontSize: 10, letterSpacing: '0.12em', color: P.inkDim }}>
                    PART SERIAL
                  </div>
                  <div
                    className="font-mono"
                    style={{
                      fontSize: 20,
                      fontWeight: 700,
                      color: '#FFFFFF',
                      marginTop: 4,
                      letterSpacing: '0.02em',
                    }}
                  >
                    {result.dataMatrix}
                  </div>
                  {result.clearedForDispatch && result.previouslyDispatchedAt && (
                    <div className="font-mono" style={{ fontSize: 11, color: P.green, marginTop: 4 }}>
                      Previously checked OK · {formatIstTime(result.previouslyDispatchedAt)}
                    </div>
                  )}
                </div>
              </section>

              {/* 2. Section-by-Section Optical Inspection Ledger */}
              <section style={{ marginTop: 28 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'baseline',
                    justifyContent: 'space-between',
                    paddingBottom: 10,
                    borderBottom: `1px solid ${P.hairlineStrong}`,
                  }}
                >
                  <span
                    className="font-mono"
                    style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.12em', color: P.inkSoft }}
                  >
                    INSPECTION SECTIONS
                  </span>
                  <span
                    className="font-mono"
                    style={{
                      fontSize: 11.5,
                      fontWeight: 700,
                      color:
                        clearedCount === sectionRows.length && sectionRows.length > 0
                          ? P.green
                          : result.tone === 'RED'
                          ? P.red
                          : P.amber,
                    }}
                  >
                    {clearedCount} / {sectionRows.length} CLEAR
                  </span>
                </div>

                <div>
                  {sectionRows.map((row) => {
                    const rowColor =
                      row.status === 'PASS' ? P.green : row.status === 'FAIL' ? P.red : P.amber;
                    const rowBg = row.status === 'FAIL' ? P.redTint : 'transparent';

                    return (
                      <div
                        key={row.key}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 16,
                          padding: '15px 14px 15px 16px',
                          borderBottom: `1px solid ${P.hairline}`,
                          borderLeft: `3px solid ${rowColor}`,
                          background: rowBg,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 16, minWidth: 0, flex: 1 }}>
                          <span className="font-mono" style={{ fontSize: 11.5, color: P.inkDim, width: 22, flexShrink: 0 }}>
                            {row.indexLabel}
                          </span>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 15, fontWeight: 600, color: P.ink, lineHeight: 1.3 }}>
                              {row.name}
                            </div>
                            <div className="font-mono" style={{ fontSize: 11, color: P.inkDim, marginTop: 2 }}>
                              {row.slot} · {row.balloon}
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexShrink: 0 }}>
                          <span
                            className="font-mono"
                            style={{
                              fontSize: 12,
                              color: row.status === 'FAIL' ? P.red : P.inkSoft,
                              textAlign: 'right',
                            }}
                          >
                            {row.detail}
                            {row.confidence != null ? ` · ${(row.confidence * 100).toFixed(0)}%` : ''}
                          </span>

                          <span
                            className="font-mono"
                            style={{
                              minWidth: 88,
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'flex-end',
                              gap: 6,
                              fontSize: 12.5,
                              fontWeight: 800,
                              letterSpacing: '0.08em',
                              color: rowColor,
                            }}
                          >
                            {row.status === 'PASS' ? (
                              <>
                                <Check size={15} strokeWidth={3} />
                                CLEAR
                              </>
                            ) : row.status === 'FAIL' ? (
                              <>
                                <X size={15} strokeWidth={3} />
                                REJECTED
                              </>
                            ) : (
                              <>
                                <Minus size={14} strokeWidth={2.5} />
                                PENDING
                              </>
                            )}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* 3. NC / Rejection Record (Calm, Direct Facts — Only when NC exists) */}
              {result.latestNc && (
                <section
                  style={{
                    marginTop: 22,
                    padding: '14px 18px',
                    borderLeft: `3px solid ${result.clearedForDispatch ? P.inkDim : P.red}`,
                    background: result.clearedForDispatch ? 'rgba(255,255,255,0.02)' : P.redTint,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 14,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: 1 }}>
                    <div className="font-mono" style={{ fontSize: 11.5, fontWeight: 700, color: result.clearedForDispatch ? P.inkSoft : P.red }}>
                      {result.latestNc.ncCode} · {result.latestNc.status}
                      {result.latestNc.disposition ? ` · ${result.latestNc.disposition}` : ''}
                    </div>
                    <div style={{ fontSize: 13.5, color: P.ink, fontWeight: 500 }}>
                      {result.latestNc.missingOperationName}
                      {result.latestNc.clearedByName
                        ? ` — Cleared by ${result.latestNc.clearedByName}`
                        : ' — Awaiting Supervisor clearance'}
                    </div>
                    {result.latestNc.clearanceRemarks && (
                      <div style={{ fontSize: 12, color: P.inkSoft }}>
                        Remarks: {result.latestNc.clearanceRemarks}
                      </div>
                    )}
                  </div>

                  {canOpenResults && (
                    <Link
                      to="/pqc/vision-results"
                      className="font-mono"
                      style={{
                        fontSize: 11.5,
                        color: P.ink,
                        textDecoration: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 4,
                        borderBottom: `1px solid ${P.hairlineStrong}`,
                        paddingBottom: 2,
                      }}
                    >
                      NC Record <ArrowUpRight size={13} />
                    </Link>
                  )}
                </section>
              )}

              {/* 4. Quiet Inspection Provenance Footer */}
              <footer
                className="font-mono"
                style={{
                  marginTop: 'auto',
                  paddingTop: 20,
                  borderTop: `1px solid ${P.hairline}`,
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  gap: 16,
                  fontSize: 11.5,
                  color: P.inkDim,
                }}
              >
                {result.latestResult ? (
                  <>
                    <span>Inspected {formatIst(result.latestResult.inspectedAt)} IST</span>
                    <span>Operator · {result.latestResult.operatorName || 'Unassigned'}</span>
                    <span>{result.latestResult.shiftName || '—'}</span>
                    <span>{result.latestResult.cameraStation || 'STATION-1'} · Attempt #{result.latestResult.scanAttempt}</span>
                  </>
                ) : (
                  <span>{result.actionGuidance}</span>
                )}
              </footer>
            </div>
          )}
        </main>

        {/* Quiet Right Rail (260px) — Pure Numbers & Recent Scan Ledger */}
        <aside
          className="dispatch-sidebar"
          style={{
            width: 260,
            minWidth: 260,
            background: P.rail,
            borderLeft: `1px solid ${P.hairline}`,
            padding: '18px 16px 14px',
            display: 'flex',
            flexDirection: 'column',
            gap: 20,
            overflow: 'hidden',
          }}
        >
          {/* Today's Counters — Clean Typography Only */}
          <div>
            <div className="font-mono" style={{ fontSize: 10, letterSpacing: '0.12em', color: P.inkDim, marginBottom: 12 }}>
              TODAY
            </div>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '1fr 1fr 1fr',
                borderTop: `1px solid ${P.hairline}`,
                borderBottom: `1px solid ${P.hairline}`,
                padding: '12px 0',
              }}
            >
              <div>
                <div className="font-mono" style={{ fontSize: 22, fontWeight: 700, color: P.green, lineHeight: 1 }}>
                  {summary?.clearedToday ?? 0}
                </div>
                <div className="font-mono" style={{ fontSize: 9.5, color: P.inkDim, marginTop: 5 }}>
                  CLEARED
                </div>
              </div>
              <div style={{ borderLeft: `1px solid ${P.hairline}`, paddingLeft: 10 }}>
                <div className="font-mono" style={{ fontSize: 22, fontWeight: 700, color: P.red, lineHeight: 1 }}>
                  {summary?.blockedToday ?? 0}
                </div>
                <div className="font-mono" style={{ fontSize: 9.5, color: P.inkDim, marginTop: 5 }}>
                  BLOCKED
                </div>
              </div>
              <div style={{ borderLeft: `1px solid ${P.hairline}`, paddingLeft: 10 }}>
                <div className="font-mono" style={{ fontSize: 22, fontWeight: 700, color: P.amber, lineHeight: 1 }}>
                  {summary?.unscannedToday ?? 0}
                </div>
                <div className="font-mono" style={{ fontSize: 9.5, color: P.inkDim, marginTop: 5 }}>
                  UNSCANNED
                </div>
              </div>
            </div>
          </div>

          {/* Recent Scans Ledger */}
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <div className="font-mono" style={{ fontSize: 10, letterSpacing: '0.12em', color: P.inkDim, marginBottom: 8 }}>
              RECENT SCANS
            </div>
            <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
              {!summary?.recentScans || summary.recentScans.length === 0 ? (
                <div style={{ padding: '18px 0', fontSize: 12, color: P.inkDim }}>
                  No scans yet today.
                </div>
              ) : (
                summary.recentScans.map((item: DispatchScanLogRecord) => {
                  const dot = dotColorForVerdict(item.verdict);
                  const isActive = result?.dataMatrix.toLowerCase() === item.dataMatrix.toLowerCase();
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={(e) => {
                        e.currentTarget.blur();
                        void runVerification(item.dataMatrix, false);
                      }}
                      style={{
                        textAlign: 'left',
                        padding: '10px 6px',
                        border: 'none',
                        borderBottom: `1px solid ${P.hairline}`,
                        background: isActive ? 'rgba(255,255,255,0.04)' : 'transparent',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
                        <span
                          style={{
                            width: 7,
                            height: 7,
                            borderRadius: '50%',
                            background: dot,
                            flexShrink: 0,
                          }}
                        />
                        <span
                          className="font-mono"
                          style={{
                            fontSize: 11.5,
                            fontWeight: isActive ? 700 : 500,
                            color: isActive ? '#FFFFFF' : P.ink,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.dataMatrix}
                        </span>
                      </div>
                      <span className="font-mono" style={{ fontSize: 10, color: P.inkDim, flexShrink: 0 }}>
                        {formatIstTime(item.scannedAt).slice(0, 5)}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Quiet Operator Footer */}
          <div
            className="font-mono"
            style={{
              borderTop: `1px solid ${P.hairline}`,
              paddingTop: 10,
              fontSize: 10.5,
              color: P.inkDim,
              display: 'flex',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {currentUser?.fullName || 'Dispatch'}
            </span>
            <span style={{ flexShrink: 0 }}>{summary?.currentShift?.split('(')[0]?.trim() || 'Shift'}</span>
          </div>
        </aside>
      </div>
    </div>
  );
}
