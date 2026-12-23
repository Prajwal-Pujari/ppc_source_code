import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  Maximize2,
  Minimize2,
  ScanBarcode,
  CheckCircle2,
  XOctagon,
  AlertTriangle,
  Volume2,
  VolumeX,
  RotateCcw,
  ShieldCheck,
  Check,
  X,
  Clock,
  ExternalLink,
  Loader2,
  PackageCheck,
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

// Exact Matte-Obsidian Shop-Floor Palette (Twin of 24/7 Quad Monitor)
const PALETTE = {
  bg: '#0A0A0A',
  stageBg: '#080808',
  surface: '#121211',
  card: '#161614',
  hairline: 'rgba(255, 255, 255, 0.09)',
  textPrimary: '#F4F2EE',
  textMuted: '#8F8A82',
  // Bold Emerald Green (Cleared for Dispatch)
  green: '#10B981',
  greenBright: '#34D399',
  greenSoft: 'rgba(16, 185, 129, 0.16)',
  greenSurface: '#062017',
  greenText: '#6EE7B7',
  // Bold Signal Crimson (Rejected / Active NC / Rework Pending)
  red: '#E11D48',
  redBright: '#FB7185',
  redSoft: 'rgba(225, 29, 72, 0.16)',
  redSurface: '#21090F',
  redText: '#FDA4AF',
  // Bold Industrial Amber (Not Yet Inspected)
  amber: '#F59E0B',
  amberBright: '#FBBF24',
  amberSoft: 'rgba(245, 158, 11, 0.15)',
  amberSurface: '#211706',
  amberText: '#FDE68A',
};

const CLASS_LABEL: Record<string, string> = {
  thread_present: 'Thread OK',
  thread_missing: 'Missing Thread',
  missing_thread: 'Missing Thread',
  hole_present: 'Hole OK',
  hole_missing: 'Missing Hole',
  missing_hole: 'Missing Hole',
  wrong_part: 'Wrong Part',
  threaded: 'Thread OK',
  plain: 'Hole OK',
};

function formatIst(ts?: string | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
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

    if (tone === 'GREEN') {
      beep(880, 0, 0.1, 0.09);
      beep(1174.66, 0.11, 0.2, 0.1);
    } else if (tone === 'RED') {
      beep(260, 0, 0.22, 0.13, 'sawtooth');
      beep(195, 0.25, 0.32, 0.13, 'sawtooth');
    } else {
      beep(620, 0, 0.11, 0.09, 'triangle');
      beep(520, 0.14, 0.11, 0.09, 'triangle');
      beep(440, 0.28, 0.16, 0.09, 'triangle');
    }
  } catch {
    // WebAudio optional
  }
}

interface NormalizedSectionCard {
  key: string;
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
  const [flashTone, setFlashTone] = useState<'GREEN' | 'RED' | 'AMBER' | null>(null);

  const hidBufRef = useRef('');
  const hidLastKeyRef = useRef(0);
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
      const clean = rawSerial.trim();
      if (!clean || verifyingRef.current) return;
      verifyingRef.current = true;
      setVerifying(true);
      setScanError(null);

      try {
        const res = await verifyPartForDispatch(clean, {
          stationName: 'DISPATCH-1',
          recordScan,
        });
        setResult(res);
        setManualInput('');
        setFlashTone(res.tone);
        setTimeout(() => setFlashTone(null), 550);

        if (recordScan && soundEnabledRef.current) {
          playDispatchTone(res.tone);
        }
        if (recordScan) {
          void loadSummary();
        }
      } catch (err: any) {
        setScanError(err?.response?.data?.error || 'Could not verify part. Check server connection.');
      } finally {
        verifyingRef.current = false;
        setVerifying(false);
      }
    },
    [loadSummary]
  );

  // Global Always-On USB HID 2D Data Matrix Barcode Scanner Listener (Zero Click Required)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setResult(null);
        setScanError(null);
        return;
      }

      const activeTag = (document.activeElement?.tagName || '').toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') {
        return;
      }

      const now = Date.now();
      const gap = now - hidLastKeyRef.current;

      if (e.key === 'Enter') {
        const captured = hidBufRef.current.trim();
        hidBufRef.current = '';
        if (captured.length >= 4 && gap < 150) {
          e.preventDefault();
          e.stopPropagation();
          void runVerification(captured, true);
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (gap > 110) {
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

  // Merge DB checkpoints with the 4 standard Sabre sections so all 4 sections always display clearly
  const sectionCards: NormalizedSectionCard[] = useMemo(() => {
    if (!result) return [];
    const dbCps: VisionCheckpointRecord[] = result.checkpoints || [];
    const matchedIds = new Set<string>();

    const cards: NormalizedSectionCard[] = SABRE_CHECKPOINTS.map((spec) => {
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
        const aiLabel =
          (found.defectType && !isPass ? found.defectType.replace(/_/g, ' ') : null) ||
          (found.aiClass ? CLASS_LABEL[found.aiClass.toLowerCase()] || found.aiClass : null) ||
          (isPass ? 'Verified OK' : 'Defect Detected');

        return {
          key: spec.id,
          slot: spec.cameraSlot,
          name: found.checkpointName || found.name || spec.name,
          balloon: found.balloon || spec.balloon,
          status: isPass ? 'PASS' : 'FAIL',
          detail: aiLabel,
          confidence: found.aiConfidence ?? null,
        };
      }

      return {
        key: spec.id,
        slot: spec.cameraSlot,
        name: spec.name,
        balloon: spec.balloon,
        status: 'UNSCANNED',
        detail: result.verdict === 'NOT_INSPECTED' ? 'Not Yet Inspected' : 'Not Recorded',
        confidence: null,
      };
    });

    // Include any extra custom checkpoint recorded in DB that wasn't part of the 4 standard Sabre specs
    dbCps.forEach((cp, i) => {
      const idKey = cp.id || cp.checkpointId || `extra-${i}`;
      if (matchedIds.has(idKey)) return;
      const alreadyByName = cards.some(
        (c) => c.name.toLowerCase() === (cp.checkpointName || cp.name || '').toLowerCase()
      );
      if (alreadyByName) return;

      const rawStatus = (cp.resultStatus || cp.result || '').toUpperCase();
      const isPass = rawStatus === 'PASS';
      cards.push({
        key: idKey,
        slot: cp.checkpointId || `CP-${i + 1}`,
        name: cp.checkpointName || cp.name || 'Inspection Checkpoint',
        balloon: cp.balloon || 'Custom Check',
        status: isPass ? 'PASS' : 'FAIL',
        detail:
          (cp.defectType && !isPass ? cp.defectType.replace(/_/g, ' ') : null) ||
          (cp.aiClass ? CLASS_LABEL[cp.aiClass.toLowerCase()] || cp.aiClass : isPass ? 'Verified OK' : 'Failed'),
        confidence: cp.aiConfidence ?? null,
      });
    });

    return cards;
  }, [result]);

  const toneTheme = useMemo(() => {
    if (!result) {
      return {
        border: 'rgba(255, 255, 255, 0.14)',
        surface: PALETTE.surface,
        soft: 'rgba(255, 255, 255, 0.04)',
        accent: PALETTE.textMuted,
        text: PALETTE.textPrimary,
      };
    }
    if (result.tone === 'GREEN') {
      return {
        border: PALETTE.green,
        surface: PALETTE.greenSurface,
        soft: PALETTE.greenSoft,
        accent: PALETTE.green,
        text: PALETTE.greenText,
      };
    }
    if (result.tone === 'RED') {
      return {
        border: PALETTE.red,
        surface: PALETTE.redSurface,
        soft: PALETTE.redSoft,
        accent: PALETTE.red,
        text: PALETTE.redText,
      };
    }
    return {
      border: PALETTE.amber,
      surface: PALETTE.amberSurface,
      soft: PALETTE.amberSoft,
      accent: PALETTE.amber,
      text: PALETTE.amberText,
    };
  }, [result]);

  const getBadgeStyleForVerdict = (verdict: string) => {
    if (verdict === 'APPROVED') {
      return { bg: PALETTE.greenSoft, color: PALETTE.greenText, border: 'rgba(16,185,129,0.45)', label: 'CLEARED' };
    }
    if (verdict === 'NOT_INSPECTED') {
      return { bg: PALETTE.amberSoft, color: PALETTE.amberText, border: 'rgba(245,158,11,0.45)', label: 'UNSCANNED' };
    }
    return { bg: PALETTE.redSoft, color: PALETTE.redText, border: 'rgba(225,29,72,0.45)', label: 'BLOCKED' };
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 200,
        background: PALETTE.bg,
        color: PALETTE.textPrimary,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, sans-serif',
      }}
    >
      {/* Top Minimalist Shop-Floor Instrument Strip (Twin of Quad Monitor) */}
      <div
        style={{
          height: 48,
          minHeight: 48,
          padding: '0 14px',
          background: PALETTE.surface,
          borderBottom: `1px solid ${PALETTE.hairline}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
        }}
      >
        {/* Left: Back + Title + Armed Pill */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <Link
            to={canOpenResults ? '/pqc/vision-results' : '/pqc/vision-floor'}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              padding: '5px 9px',
              borderRadius: 5,
              border: `1px solid ${PALETTE.hairline}`,
              color: PALETTE.textMuted,
              fontSize: 11,
              textDecoration: 'none',
              flexShrink: 0,
            }}
          >
            <ArrowLeft size={12} /> Back
          </Link>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <ShieldCheck size={16} color={PALETTE.green} style={{ flexShrink: 0 }} />
            <span
              className="font-mono"
              style={{
                fontSize: 12,
                fontWeight: 700,
                letterSpacing: '0.08em',
                color: PALETTE.textPrimary,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              AQS-VISION · PRE-DISPATCH GATE
            </span>
          </div>

          <span
            className="font-mono"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '3px 8px',
              borderRadius: 999,
              background: PALETTE.greenSoft,
              border: '1px solid rgba(16, 185, 129, 0.35)',
              color: PALETTE.greenText,
              fontSize: 10,
              fontWeight: 700,
              letterSpacing: '0.06em',
              whiteSpace: 'nowrap',
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: PALETTE.green,
                display: 'inline-block',
              }}
            />
            SCANNER ARMED
          </span>
        </div>

        {/* Right: Manual Quick-Scan Bar + Sound + Reset + Fullscreen */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          <form onSubmit={handleManualSubmit} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <ScanBarcode
                size={13}
                color={PALETTE.textMuted}
                style={{ position: 'absolute', left: 9, pointerEvents: 'none' }}
              />
              <input
                type="text"
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder="Scan or type 2D Matrix..."
                className="font-mono"
                style={{
                  height: 30,
                  width: 215,
                  padding: '0 10px 0 28px',
                  borderRadius: 5,
                  background: '#0A0A0A',
                  border: `1px solid ${PALETTE.hairline}`,
                  color: PALETTE.textPrimary,
                  fontSize: 11.5,
                  outline: 'none',
                }}
              />
            </div>
            <button
              type="submit"
              disabled={verifying || !manualInput.trim()}
              style={{
                height: 30,
                padding: '0 12px',
                borderRadius: 5,
                border: 'none',
                background: manualInput.trim() ? PALETTE.green : 'rgba(255,255,255,0.08)',
                color: manualInput.trim() ? '#04140E' : PALETTE.textMuted,
                fontSize: 11,
                fontWeight: 700,
                cursor: manualInput.trim() ? 'pointer' : 'default',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
            >
              {verifying ? <Loader2 size={12} className="animate-spin" /> : 'Verify'}
            </button>
          </form>

          {result && (
            <button
              type="button"
              onClick={() => {
                setResult(null);
                setScanError(null);
              }}
              style={{
                height: 30,
                padding: '0 9px',
                borderRadius: 5,
                background: 'transparent',
                border: `1px solid ${PALETTE.hairline}`,
                color: PALETTE.textMuted,
                fontSize: 11,
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
              }}
              title="Reset screen to standby (Esc)"
            >
              <RotateCcw size={12} /> Clear
            </button>
          )}

          <button
            type="button"
            onClick={() => setSoundEnabled((v) => !v)}
            style={{
              height: 30,
              padding: '0 8px',
              borderRadius: 5,
              background: 'transparent',
              border: `1px solid ${PALETTE.hairline}`,
              color: soundEnabled ? PALETTE.textPrimary : PALETTE.textMuted,
              cursor: 'pointer',
              display: 'inline-flex',
              alignItems: 'center',
            }}
            title={soundEnabled ? 'Mute dispatch tones' : 'Unmute dispatch tones'}
          >
            {soundEnabled ? <Volume2 size={13} /> : <VolumeX size={13} />}
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            style={{
              height: 30,
              padding: '0 8px',
              borderRadius: 5,
              background: 'transparent',
              border: `1px solid ${PALETTE.hairline}`,
              color: PALETTE.textMuted,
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

      {/* Main Split Stage: Verification Stage + Right Telemetry Rail */}
      <div
        className="dispatch-main-layout"
        style={{
          flex: 1,
          display: 'flex',
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
        {/* Left / Center Primary Dispatch Verdict Stage */}
        <div
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: 0,
            padding: 16,
            background: PALETTE.stageBg,
            display: 'flex',
            flexDirection: 'column',
            overflowY: 'auto',
          }}
        >
          {scanError && (
            <div
              style={{
                marginBottom: 12,
                padding: '10px 14px',
                borderRadius: 8,
                background: PALETTE.redSurface,
                border: `1px solid ${PALETTE.red}`,
                color: PALETTE.redText,
                fontSize: 12.5,
                fontWeight: 600,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <AlertTriangle size={15} color={PALETTE.red} />
              <span>{scanError}</span>
            </div>
          )}

          {!result ? (
            /* STANDBY / READY TO SCAN STAGE */
            <div
              style={{
                flex: 1,
                borderRadius: 12,
                border: `1.5px dashed rgba(255, 255, 255, 0.14)`,
                background: 'rgba(255, 255, 255, 0.015)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                textAlign: 'center',
                padding: 36,
                gap: 18,
              }}
            >
              <div
                style={{
                  width: 84,
                  height: 84,
                  borderRadius: 20,
                  background: 'rgba(16, 185, 129, 0.08)',
                  border: '1.5px solid rgba(16, 185, 129, 0.3)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <ScanBarcode size={42} color={PALETTE.green} />
              </div>

              <div>
                <div
                  className="font-mono"
                  style={{
                    fontSize: 11,
                    letterSpacing: '0.16em',
                    color: PALETTE.greenText,
                    fontWeight: 700,
                    marginBottom: 8,
                  }}
                >
                  PRE-DISPATCH QUALITY GATE · READY
                </div>
                <h1
                  style={{
                    fontSize: 30,
                    fontWeight: 700,
                    letterSpacing: '-0.02em',
                    color: PALETTE.textPrimary,
                    margin: 0,
                  }}
                >
                  Scan Part 2D Data Matrix to Verify Clearance
                </h1>
                <p
                  style={{
                    fontSize: 14,
                    color: PALETTE.textMuted,
                    margin: '10px auto 0',
                    maxWidth: 540,
                    lineHeight: 1.55,
                  }}
                >
                  Point the USB 2D scanner at the part&apos;s matrix code — no click required. Every optical
                  checkpoint and NC record is checked live before dispatch.
                </p>
              </div>

              {/* Legend pills */}
              <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 10, marginTop: 8 }}>
                <span
                  className="font-mono"
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    background: PALETTE.greenSurface,
                    border: `1px solid ${PALETTE.green}`,
                    color: PALETTE.greenText,
                    fontSize: 11,
                    fontWeight: 700,
                  }}
                >
                  GREEN · ALL SECTIONS CLEARED
                </span>
                <span
                  className="font-mono"
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    background: PALETTE.redSurface,
                    border: `1px solid ${PALETTE.red}`,
                    color: PALETTE.redText,
                    fontSize: 11,
                    fontWeight: 700,
                  }}
                >
                  RED · REJECTED / NC / REWORK PENDING
                </span>
                <span
                  className="font-mono"
                  style={{
                    padding: '6px 12px',
                    borderRadius: 6,
                    background: PALETTE.amberSurface,
                    border: `1px solid ${PALETTE.amber}`,
                    color: PALETTE.amberText,
                    fontSize: 11,
                    fontWeight: 700,
                  }}
                >
                  AMBER · NOT YET INSPECTED
                </span>
              </div>
            </div>
          ) : (
            /* ACTIVE SCANNED PART VERIFICATION PANEL */
            <div
              style={{
                flex: 1,
                borderRadius: 12,
                border: `3px solid ${toneTheme.border}`,
                background: PALETTE.surface,
                boxShadow:
                  flashTone === 'GREEN'
                    ? '0 0 0 6px rgba(16, 185, 129, 0.28)'
                    : flashTone === 'RED'
                    ? '0 0 0 6px rgba(225, 29, 72, 0.34)'
                    : flashTone === 'AMBER'
                    ? '0 0 0 6px rgba(245, 158, 11, 0.30)'
                    : 'none',
                transition: 'box-shadow 0.25s ease',
                display: 'flex',
                flexDirection: 'column',
                overflow: 'hidden',
              }}
            >
              {/* 1. BOLD HERO VERDICT BANNER (5-Meter Shop-Floor Readability) */}
              <div
                style={{
                  padding: '22px 24px',
                  background: toneTheme.surface,
                  borderBottom: `2px solid ${toneTheme.border}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 18,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 18, minWidth: 0, flex: 1 }}>
                  <div
                    style={{
                      width: 66,
                      height: 66,
                      borderRadius: 14,
                      background: toneTheme.accent,
                      color: result.tone === 'RED' ? '#FFFFFF' : '#05150F',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      boxShadow: `0 8px 24px ${toneTheme.soft}`,
                    }}
                  >
                    {result.tone === 'GREEN' ? (
                      <CheckCircle2 size={38} strokeWidth={2.6} />
                    ) : result.tone === 'RED' ? (
                      <XOctagon size={38} strokeWidth={2.6} />
                    ) : (
                      <AlertTriangle size={38} strokeWidth={2.6} />
                    )}
                  </div>

                  <div style={{ minWidth: 0 }}>
                    <div
                      className="font-mono"
                      style={{
                        fontSize: 11,
                        fontWeight: 700,
                        letterSpacing: '0.14em',
                        color: toneTheme.text,
                        display: 'flex',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                        gap: 8,
                      }}
                    >
                      <span>
                        {result.tone === 'GREEN'
                          ? 'DISPATCH VERDICT · APPROVED'
                          : result.tone === 'RED'
                          ? 'DISPATCH VERDICT · HOLD / STOP'
                          : 'DISPATCH VERDICT · INSPECTION MISSING'}
                      </span>
                      {result.wasReworkedAndPassed && (
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: 4,
                            background: 'rgba(16, 185, 129, 0.25)',
                            border: '1px solid rgba(16, 185, 129, 0.6)',
                            color: '#D1FAE5',
                            fontSize: 10,
                          }}
                        >
                          REWORKED → RE-INSPECTED PASS
                        </span>
                      )}
                    </div>

                    <div
                      style={{
                        fontSize: 'clamp(24px, 3vw, 36px)',
                        fontWeight: 800,
                        letterSpacing: '-0.02em',
                        lineHeight: 1.12,
                        color: result.tone === 'GREEN' ? '#34D399' : result.tone === 'RED' ? '#FB7185' : '#FBBF24',
                        marginTop: 4,
                      }}
                    >
                      {result.headline}
                    </div>

                    <div style={{ fontSize: 14, color: PALETTE.textPrimary, marginTop: 6, fontWeight: 500 }}>
                      {result.subheadline}
                    </div>
                  </div>
                </div>

                {/* Scanned 2D Matrix Badge */}
                <div
                  style={{
                    padding: '12px 16px',
                    borderRadius: 10,
                    background: 'rgba(0, 0, 0, 0.45)',
                    border: `1.5px solid ${toneTheme.border}`,
                    textAlign: 'right',
                    flexShrink: 0,
                  }}
                >
                  <div className="font-mono" style={{ fontSize: 10, color: PALETTE.textMuted, letterSpacing: '0.1em' }}>
                    2D DATA MATRIX SERIAL
                  </div>
                  <div
                    className="font-mono"
                    style={{
                      fontSize: 18,
                      fontWeight: 800,
                      color: '#FFFFFF',
                      marginTop: 4,
                      letterSpacing: '0.02em',
                    }}
                  >
                    {result.dataMatrix}
                  </div>
                  <div className="font-mono" style={{ fontSize: 10.5, color: toneTheme.text, marginTop: 4 }}>
                    Verified {formatIstTime(result.verifiedAt)} IST
                  </div>
                </div>
              </div>

              {/* 2. Action Guidance & Prior Dispatch Notice Strip */}
              <div
                style={{
                  padding: '11px 24px',
                  background: 'rgba(255, 255, 255, 0.025)',
                  borderBottom: `1px solid ${PALETTE.hairline}`,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: 10,
                  fontSize: 12.5,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, color: PALETTE.textPrimary, fontWeight: 500 }}>
                  <PackageCheck size={15} color={toneTheme.accent} />
                  <span>{result.actionGuidance}</span>
                </div>

                {result.clearedForDispatch && result.previouslyDispatchedAt && (
                  <span
                    className="font-mono"
                    style={{
                      fontSize: 11,
                      padding: '3px 9px',
                      borderRadius: 5,
                      background: PALETTE.greenSoft,
                      border: '1px solid rgba(16, 185, 129, 0.35)',
                      color: PALETTE.greenText,
                    }}
                  >
                    Previously verified OK at {formatIstTime(result.previouslyDispatchedAt)} by{' '}
                    {result.previouslyDispatchedBy || 'Operator'}
                  </span>
                )}
              </div>

              {/* 3. NC / Rejection Details Strip (Shown whenever Rejected, Active NC, or Prior NC exists) */}
              {result.latestNc && (
                <div
                  style={{
                    margin: '16px 24px 0',
                    padding: '14px 18px',
                    borderRadius: 9,
                    background: result.clearedForDispatch ? 'rgba(255, 255, 255, 0.03)' : PALETTE.redSurface,
                    border: `1.5px solid ${result.clearedForDispatch ? PALETTE.hairline : PALETTE.red}`,
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 14,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                      <span
                        className="font-mono"
                        style={{
                          fontSize: 11,
                          fontWeight: 800,
                          padding: '2px 8px',
                          borderRadius: 4,
                          background: result.clearedForDispatch ? 'rgba(255,255,255,0.08)' : PALETTE.red,
                          color: '#FFFFFF',
                        }}
                      >
                        {result.latestNc.ncCode}
                      </span>
                      <span
                        className="font-mono"
                        style={{
                          fontSize: 11,
                          fontWeight: 700,
                          color: result.clearedForDispatch ? PALETTE.textMuted : PALETTE.redText,
                        }}
                      >
                        STATUS: {result.latestNc.status}
                        {result.latestNc.disposition ? ` · DISPOSITION: ${result.latestNc.disposition}` : ''}
                      </span>
                    </div>

                    <div style={{ fontSize: 13.5, fontWeight: 700, color: PALETTE.textPrimary }}>
                      Defect Recorded: {result.latestNc.missingOperationName}
                      {result.latestNc.balloon ? ` (${result.latestNc.balloon})` : ''}
                    </div>

                    <div className="font-mono" style={{ fontSize: 11, color: PALETTE.textMuted }}>
                      Escalated: {formatIst(result.latestNc.escalatedAt)} · Station:{' '}
                      {result.latestNc.stationName || 'STATION-1'} · Operator:{' '}
                      {result.latestNc.operatorName || '—'}
                      {result.latestNc.clearedByName && (
                        <>
                          {' '}
                          · Cleared By: {result.latestNc.clearedByName} ({result.latestNc.clearedByRole})
                        </>
                      )}
                    </div>

                    {result.latestNc.clearanceRemarks && (
                      <div style={{ fontSize: 12, color: PALETTE.textPrimary, opacity: 0.9 }}>
                        Supervisor Remarks: &ldquo;{result.latestNc.clearanceRemarks}&rdquo;
                      </div>
                    )}
                  </div>

                  {canOpenResults && (
                    <Link
                      to="/pqc/vision-results"
                      className="font-mono"
                      style={{
                        padding: '7px 12px',
                        borderRadius: 6,
                        background: 'rgba(255, 255, 255, 0.08)',
                        border: `1px solid ${PALETTE.hairline}`,
                        color: PALETTE.textPrimary,
                        fontSize: 11,
                        fontWeight: 600,
                        textDecoration: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        flexShrink: 0,
                      }}
                    >
                      View NC Record <ExternalLink size={12} />
                    </Link>
                  )}
                </div>
              )}

              {/* 4. ALL 4 OPTICAL SECTIONS VERIFICATION MATRIX (2x2) */}
              <div style={{ padding: '18px 24px 20px', flex: 1, display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <span className="font-mono" style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.12em', color: PALETTE.textMuted }}>
                    OPTICAL INSPECTION SECTIONS ({sectionCards.filter((s) => s.status === 'PASS').length} /{' '}
                    {sectionCards.length} CLEARED)
                  </span>
                  {result.latestResult && (
                    <span className="font-mono" style={{ fontSize: 11, color: PALETTE.textMuted }}>
                      Attempt #{result.latestResult.scanAttempt} · {result.latestResult.inspectionMethod || 'AI_OPTICAL_STATION'}
                    </span>
                  )}
                </div>

                <div
                  className="dispatch-cp-grid"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                    gap: 12,
                  }}
                >
                  {sectionCards.map((sec) => {
                    const isPass = sec.status === 'PASS';
                    const isFail = sec.status === 'FAIL';
                    const cardBorder = isPass ? PALETTE.green : isFail ? PALETTE.red : PALETTE.amber;
                    const cardBg = isPass
                      ? 'rgba(16, 185, 129, 0.11)'
                      : isFail
                      ? 'rgba(225, 29, 72, 0.14)'
                      : 'rgba(245, 158, 11, 0.08)';
                    const statusColor = isPass
                      ? PALETTE.greenBright
                      : isFail
                      ? PALETTE.redBright
                      : PALETTE.amberBright;

                    return (
                      <div
                        key={sec.key}
                        style={{
                          padding: '16px 18px',
                          borderRadius: 10,
                          background: cardBg,
                          border: `2px solid ${cardBorder}`,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 14,
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div
                            className="font-mono"
                            style={{
                              fontSize: 10.5,
                              fontWeight: 700,
                              letterSpacing: '0.08em',
                              color: PALETTE.textMuted,
                            }}
                          >
                            {sec.slot} · {sec.balloon}
                          </div>
                          <div
                            style={{
                              fontSize: 16,
                              fontWeight: 700,
                              color: '#FFFFFF',
                              marginTop: 4,
                              lineHeight: 1.25,
                            }}
                          >
                            {sec.name}
                          </div>
                          <div
                            className="font-mono"
                            style={{
                              fontSize: 12,
                              fontWeight: 600,
                              color: statusColor,
                              marginTop: 6,
                            }}
                          >
                            {sec.detail}
                            {sec.confidence != null ? ` · ${(sec.confidence * 100).toFixed(0)}% AI` : ''}
                          </div>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: 5,
                            flexShrink: 0,
                          }}
                        >
                          <div
                            style={{
                              width: 40,
                              height: 40,
                              borderRadius: 10,
                              background: cardBorder,
                              color: isFail ? '#FFFFFF' : '#05150F',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            {isPass ? (
                              <Check size={24} strokeWidth={3} />
                            ) : isFail ? (
                              <X size={24} strokeWidth={3} />
                            ) : (
                              <Clock size={20} strokeWidth={2.5} />
                            )}
                          </div>
                          <span
                            className="font-mono"
                            style={{
                              fontSize: 10.5,
                              fontWeight: 800,
                              letterSpacing: '0.08em',
                              color: statusColor,
                            }}
                          >
                            {isPass ? 'CLEAR' : isFail ? 'REJECTED' : 'PENDING'}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* 5. Inspection Traceability Metadata Footer */}
                {result.latestResult && (
                  <div
                    style={{
                      marginTop: 'auto',
                      paddingTop: 14,
                      borderTop: `1px solid ${PALETTE.hairline}`,
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                      gap: 10,
                    }}
                  >
                    <div style={{ padding: '9px 12px', borderRadius: 7, background: 'rgba(255,255,255,0.025)' }}>
                      <div className="font-mono" style={{ fontSize: 9.5, color: PALETTE.textMuted }}>
                        INSPECTED AT (IST)
                      </div>
                      <div className="font-mono" style={{ fontSize: 12, fontWeight: 600, color: PALETTE.textPrimary, marginTop: 3 }}>
                        {formatIst(result.latestResult.inspectedAt)}
                      </div>
                    </div>
                    <div style={{ padding: '9px 12px', borderRadius: 7, background: 'rgba(255,255,255,0.025)' }}>
                      <div className="font-mono" style={{ fontSize: 9.5, color: PALETTE.textMuted }}>
                        INSPECTION OPERATOR
                      </div>
                      <div style={{ fontSize: 12.5, fontWeight: 600, color: PALETTE.textPrimary, marginTop: 3 }}>
                        {result.latestResult.operatorName || 'Unassigned'}
                      </div>
                    </div>
                    <div style={{ padding: '9px 12px', borderRadius: 7, background: 'rgba(255,255,255,0.025)' }}>
                      <div className="font-mono" style={{ fontSize: 9.5, color: PALETTE.textMuted }}>
                        SHIFT &amp; STATION
                      </div>
                      <div style={{ fontSize: 12, fontWeight: 600, color: PALETTE.textPrimary, marginTop: 3 }}>
                        {result.latestResult.shiftName || '—'} · {result.latestResult.cameraStation || 'STATION-1'}
                      </div>
                    </div>
                    <div style={{ padding: '9px 12px', borderRadius: 7, background: 'rgba(255,255,255,0.025)' }}>
                      <div className="font-mono" style={{ fontSize: 9.5, color: PALETTE.textMuted }}>
                        TOTAL SCANS / DEFECTS
                      </div>
                      <div className="font-mono" style={{ fontSize: 12, fontWeight: 700, color: PALETTE.textPrimary, marginTop: 3 }}>
                        {result.totalInspectionScans} scan(s) · {result.latestResult.defectsFound ?? 0} defect(s)
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Right Telemetry Rail (296px, Twin of 24/7 Quad Monitor) */}
        <aside
          className="dispatch-sidebar"
          style={{
            width: 296,
            minWidth: 296,
            background: PALETTE.surface,
            borderLeft: `1px solid ${PALETTE.hairline}`,
            padding: '14px 14px 12px',
            display: 'flex',
            flexDirection: 'column',
            gap: 14,
            overflow: 'hidden',
          }}
        >
          {/* 1. Active Scan Card */}
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 8,
              background: result ? toneTheme.surface : 'rgba(255,255,255,0.025)',
              border: `1px solid ${result ? toneTheme.border : PALETTE.hairline}`,
            }}
          >
            <div
              className="font-mono"
              style={{
                fontSize: 10,
                letterSpacing: '0.1em',
                color: result ? toneTheme.text : PALETTE.textMuted,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <ScanBarcode size={13} />
              <span>{result ? 'LAST SCANNED PART' : 'DISPATCH SCANNER'}</span>
            </div>
            <div
              className="font-mono"
              style={{
                marginTop: 6,
                fontSize: result ? 14 : 12,
                fontWeight: 700,
                color: result ? '#FFFFFF' : PALETTE.textMuted,
                wordBreak: 'break-all',
              }}
            >
              {result ? result.dataMatrix : 'Waiting for barcode scan...'}
            </div>
          </div>

          {/* 2. Today's Dispatch Gate Counters */}
          <div>
            <div className="font-mono" style={{ fontSize: 10, letterSpacing: '0.1em', color: PALETTE.textMuted, marginBottom: 8 }}>
              TODAY&apos;S DISPATCH GATE
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
              <div style={{ padding: '9px 6px', borderRadius: 7, background: PALETTE.greenSurface, border: '1px solid rgba(16,185,129,0.3)', textAlign: 'center' }}>
                <div className="font-mono" style={{ fontSize: 9, color: PALETTE.greenText }}>CLEARED</div>
                <div className="font-mono" style={{ fontSize: 18, fontWeight: 800, color: PALETTE.greenBright, marginTop: 2 }}>
                  {summary?.clearedToday ?? 0}
                </div>
              </div>
              <div style={{ padding: '9px 6px', borderRadius: 7, background: PALETTE.redSurface, border: '1px solid rgba(225,29,72,0.35)', textAlign: 'center' }}>
                <div className="font-mono" style={{ fontSize: 9, color: PALETTE.redText }}>BLOCKED</div>
                <div className="font-mono" style={{ fontSize: 18, fontWeight: 800, color: PALETTE.redBright, marginTop: 2 }}>
                  {summary?.blockedToday ?? 0}
                </div>
              </div>
              <div style={{ padding: '9px 6px', borderRadius: 7, background: PALETTE.amberSurface, border: '1px solid rgba(245,158,11,0.35)', textAlign: 'center' }}>
                <div className="font-mono" style={{ fontSize: 9, color: PALETTE.amberText }}>UNSCANNED</div>
                <div className="font-mono" style={{ fontSize: 18, fontWeight: 800, color: PALETTE.amberBright, marginTop: 2 }}>
                  {summary?.unscannedToday ?? 0}
                </div>
              </div>
            </div>
          </div>

          {/* 3. Recent Dispatch Scans Audit Feed */}
          <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
            <div className="font-mono" style={{ fontSize: 10, letterSpacing: '0.1em', color: PALETTE.textMuted, marginBottom: 8 }}>
              RECENT DISPATCH SCANS
            </div>
            <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, paddingRight: 2 }}>
              {!summary?.recentScans || summary.recentScans.length === 0 ? (
                <div
                  style={{
                    padding: '24px 12px',
                    borderRadius: 8,
                    background: 'rgba(255,255,255,0.02)',
                    border: `1px solid ${PALETTE.hairline}`,
                    textAlign: 'center',
                    fontSize: 11.5,
                    color: PALETTE.textMuted,
                  }}
                >
                  No dispatch scans recorded yet.
                </div>
              ) : (
                summary.recentScans.map((item: DispatchScanLogRecord) => {
                  const pill = getBadgeStyleForVerdict(item.verdict);
                  const isSelected = result?.dataMatrix.toLowerCase() === item.dataMatrix.toLowerCase();
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void runVerification(item.dataMatrix, false)}
                      style={{
                        textAlign: 'left',
                        padding: '9px 10px',
                        borderRadius: 7,
                        background: isSelected ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.02)',
                        border: `1px solid ${isSelected ? pill.border : PALETTE.hairline}`,
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span
                          className="font-mono"
                          style={{
                            fontSize: 11.5,
                            fontWeight: 700,
                            color: PALETTE.textPrimary,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {item.dataMatrix}
                        </span>
                        <span
                          className="font-mono"
                          style={{
                            fontSize: 9,
                            fontWeight: 800,
                            padding: '2px 6px',
                            borderRadius: 4,
                            background: pill.bg,
                            color: pill.color,
                            border: `1px solid ${pill.border}`,
                            flexShrink: 0,
                          }}
                        >
                          {pill.label}
                        </span>
                      </div>
                      <div className="font-mono" style={{ fontSize: 10, color: PALETTE.textMuted, display: 'flex', justifyContent: 'space-between' }}>
                        <span>{formatIstTime(item.scannedAt)}</span>
                        <span>{item.ncCode || item.scannedByName || 'Gate 1'}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* 4. Operator & Shift Footer */}
          <div
            className="font-mono"
            style={{
              borderTop: `1px solid ${PALETTE.hairline}`,
              paddingTop: 10,
              fontSize: 10.5,
              color: PALETTE.textMuted,
              display: 'flex',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {currentUser?.fullName || 'Dispatch Operator'}
            </span>
            <span style={{ flexShrink: 0 }}>{summary?.currentShift?.split('(')[0]?.trim() || 'Shift'}</span>
          </div>
        </aside>
      </div>
    </div>
  );
}
