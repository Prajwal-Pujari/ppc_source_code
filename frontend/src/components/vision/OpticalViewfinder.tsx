import React, { useMemo, useRef, useState } from 'react';
import { ShieldCheck, ShieldAlert, Radio, Sliders, WifiOff } from 'lucide-react';
import type { OpticalLiveState } from '@/api/vision.api';

interface OpticalViewfinderProps {
  engineUrl: string;
  live: OpticalLiveState | null;
  engineOnline: boolean;
  expectedClass?: string;
  checkpointLabel?: string;
  lockProgress?: number; // 0 to 1 for autonomous dwell lock-on ring
  lockTone?: 'pass' | 'fail' | 'idle';
  lockHint?: string;
  showControlsToggle?: boolean;
  onToggleControls?: () => void;
  minHeight?: number;
  footerSlot?: React.ReactNode;
  selectedCamera?: string;
  cameraOptions?: Array<{ id: string; label: string }>;
  onSelectCamera?: (camId: string) => void;
  roiDrawMode?: boolean;
  onCommitRoiRect?: (rect: [number, number, number, number]) => void;
}

const CLASS_LABELS: Record<string, string> = {
  thread_present: 'Thread Present',
  thread_missing: 'Thread Missing',
  hole_present: 'Hole Present',
  hole_missing: 'Hole Missing',
  wrong_part: 'Wrong Part / Foreign Object',
  background: 'Standby / No Feature',
  threaded: 'Thread Present',
  plain: 'Hole Present',
};

export default function OpticalViewfinder({
  engineUrl,
  live,
  engineOnline,
  expectedClass,
  checkpointLabel,
  lockProgress = 0,
  lockTone = 'idle',
  lockHint,
  showControlsToggle = false,
  onToggleControls,
  minHeight = 460,
  footerSlot,
  selectedCamera,
  cameraOptions,
  onSelectCamera,
  roiDrawMode = false,
  onCommitRoiRect,
}: OpticalViewfinderProps) {
  const frameWrapRef = useRef<HTMLDivElement | null>(null);
  const [dragOrigin, setDragOrigin] = useState<{ x: number; y: number } | null>(null);
  const [draftRect, setDraftRect] = useState<[number, number, number, number] | null>(null);

  const streamPath =
    selectedCamera && selectedCamera !== 'CAM-1'
      ? `/api/cameras/${encodeURIComponent(selectedCamera)}/stream?quality=82`
      : '/api/stream?quality=82';
  const camConnected = Boolean(engineOnline && live?.camera?.connected);
  const cls = live?.class_name || 'background';
  const conf = live?.confidence ?? 0;
  const partIdentity = live?.part_identity;
  const antiSpoofFailed =
    Boolean(live?.is_wrong_part) || (Boolean(partIdentity?.enabled) && !partIdentity?.is_verified);

  const defectRiskProb = Math.max(
    live?.all_probs?.thread_missing ?? 0,
    live?.all_probs?.hole_missing ?? 0
  );

  const hudState = useMemo(() => {
    if (!camConnected) {
      return { color: '#9E9689', label: 'SENSOR STANDBY', tone: 'neutral' as const };
    }
    if (antiSpoofFailed) {
      return { color: '#EF6461', label: 'WRONG PART DETECTED', tone: 'danger' as const };
    }
    if (expectedClass) {
      const oppMissing = expectedClass === 'thread_present'
        ? (live?.all_probs?.thread_missing ?? 0)
        : (live?.all_probs?.hole_missing ?? 0);
      if (cls === expectedClass && conf >= 0.65 && oppMissing < 0.22) {
        return { color: '#52C488', label: 'FEATURE VERIFIED', tone: 'pass' as const };
      }
      if (cls === 'thread_missing' || cls === 'hole_missing') {
        return { color: '#EF6461', label: 'MISSING OPERATION', tone: 'danger' as const };
      }
      if (cls === expectedClass && (conf < 0.65 || oppMissing >= 0.22)) {
        return { color: '#F6C177', label: 'BORDERLINE — VERIFY', tone: 'neutral' as const };
      }
    } else {
      if (cls === 'thread_present' || cls === 'hole_present') {
        if (conf >= 0.65 && defectRiskProb < 0.22) {
          return { color: '#52C488', label: CLASS_LABELS[cls] || cls, tone: 'pass' as const };
        }
        return { color: '#F6C177', label: `${CLASS_LABELS[cls] || cls} (Check)`, tone: 'neutral' as const };
      }
      if (cls === 'thread_missing' || cls === 'hole_missing') {
        return { color: '#EF6461', label: CLASS_LABELS[cls] || cls, tone: 'danger' as const };
      }
    }
    return { color: '#C49590', label: CLASS_LABELS[cls] || cls, tone: 'neutral' as const };
  }, [camConnected, antiSpoofFailed, expectedClass, cls, conf, defectRiskProb, live?.all_probs]);

  const activeRoiRect = draftRect || live?.camera?.roi_rect || null;
  const hasCustomRoi = Boolean(activeRoiRect && activeRoiRect.length === 4);
  const isFullFrame = !hasCustomRoi && (!live?.camera?.crop_box_size || live.camera.crop_box_size <= 0);

  const clientToNorm = (clientX: number, clientY: number) => {
    const el = frameWrapRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    const y = Math.max(0, Math.min(1, (clientY - r.top) / Math.max(1, r.height)));
    return { x, y };
  };

  const handleRoiPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!roiDrawMode || !camConnected) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const pt = clientToNorm(e.clientX, e.clientY);
    setDragOrigin(pt);
    setDraftRect([pt.x, pt.y, 0.01, 0.01]);
  };

  const handleRoiPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!roiDrawMode || !dragOrigin) return;
    const pt = clientToNorm(e.clientX, e.clientY);
    const rx = Math.min(dragOrigin.x, pt.x);
    const ry = Math.min(dragOrigin.y, pt.y);
    const rw = Math.abs(pt.x - dragOrigin.x);
    const rh = Math.abs(pt.y - dragOrigin.y);
    setDraftRect([rx, ry, rw, rh]);
  };

  const handleRoiPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!roiDrawMode || !dragOrigin) return;
    const pt = clientToNorm(e.clientX, e.clientY);
    const rx = Math.min(dragOrigin.x, pt.x);
    const ry = Math.min(dragOrigin.y, pt.y);
    const rw = Math.abs(pt.x - dragOrigin.x);
    const rh = Math.abs(pt.y - dragOrigin.y);
    setDragOrigin(null);
    setDraftRect(null);
    if (rw >= 0.07 && rh >= 0.07 && onCommitRoiRect) {
      onCommitRoiRect([
        Number(rx.toFixed(4)),
        Number(ry.toFixed(4)),
        Number(rw.toFixed(4)),
        Number(rh.toFixed(4)),
      ]);
    }
  };

  // Compute proportional ROI box percentage relative to sensor height (when square crop is active)
  const roiPct = useMemo(() => {
    if (isFullFrame) return 86;
    const h = live?.camera?.resolution?.[1] || 972;
    const crop = live?.camera?.crop_box_size || 960;
    const pct = Math.max(20, Math.min(92, (crop / Math.max(h, 480)) * 100));
    return pct;
  }, [isFullFrame, live?.camera?.resolution, live?.camera?.crop_box_size]);

  const radius = 20;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - Math.max(0, Math.min(1, conf)));

  return (
    <div
      style={{
        position: 'relative',
        background: '#131210',
        borderRadius: 14,
        overflow: 'hidden',
        minHeight,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        border: `1px solid ${antiSpoofFailed ? 'rgba(239, 100, 97, 0.55)' : 'rgba(28, 26, 24, 0.14)'}`,
        boxShadow: '0 14px 36px rgba(28, 26, 24, 0.12), inset 0 1px 0 rgba(255,255,255,0.06)',
      }}
    >
      {/* Live Camera Feed */}
      <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: minHeight - 64 }}>
        {engineOnline ? (
          <div
            ref={frameWrapRef}
            onPointerDown={handleRoiPointerDown}
            onPointerMove={handleRoiPointerMove}
            onPointerUp={handleRoiPointerUp}
            style={{
              position: 'relative',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              maxWidth: '100%',
              maxHeight: 560,
              cursor: roiDrawMode ? 'crosshair' : 'default',
              touchAction: roiDrawMode ? 'none' : 'auto',
            }}
          >
            <img
              key={streamPath}
              src={`${engineUrl}${streamPath}`}
              alt="Live Optical Sensor Stream"
              draggable={false}
              style={{
                maxWidth: '100%',
                maxHeight: 560,
                width: 'auto',
                height: 'auto',
                display: 'block',
                userSelect: 'none',
              }}
            />
            {/* Exact Pixel-Aligned Per-Camera Focus Zone Overlay */}
            {camConnected && hasCustomRoi && activeRoiRect && (
              <div
                style={{
                  position: 'absolute',
                  left: `${activeRoiRect[0] * 100}%`,
                  top: `${activeRoiRect[1] * 100}%`,
                  width: `${activeRoiRect[2] * 100}%`,
                  height: `${activeRoiRect[3] * 100}%`,
                  border: `2px solid ${draftRect ? '#F6C177' : hudState.color}`,
                  borderRadius: 6,
                  boxShadow: '0 0 0 9999px rgba(12, 11, 10, 0.42)',
                  pointerEvents: 'none',
                  boxSizing: 'border-box',
                }}
              >
                <span
                  className="font-mono"
                  style={{
                    position: 'absolute',
                    top: -22,
                    left: 0,
                    padding: '2px 7px',
                    borderRadius: 4,
                    background: 'rgba(18, 17, 15, 0.86)',
                    border: `1px solid ${draftRect ? '#F6C177' : hudState.color}`,
                    color: '#F5F2ED',
                    fontSize: 9,
                    letterSpacing: '0.06em',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {draftRect ? 'DRAGGING FOCUS ZONE...' : `FOCUS ZONE · ${Math.round(activeRoiRect[2] * 100)}%×${Math.round(activeRoiRect[3] * 100)}%`}
                </span>
              </div>
            )}
            {roiDrawMode && !draftRect && (
              <div
                className="font-mono"
                style={{
                  position: 'absolute',
                  bottom: 14,
                  left: '50%',
                  transform: 'translateX(-50%)',
                  padding: '5px 12px',
                  borderRadius: 999,
                  background: 'rgba(105, 64, 60, 0.92)',
                  border: '1px solid #C49590',
                  color: '#FFF',
                  fontSize: 11,
                  pointerEvents: 'none',
                  whiteSpace: 'nowrap',
                }}
              >
                Click & drag directly over the thread or micro-hole to lock this camera's Focus Zone
              </div>
            )}
          </div>
        ) : (
          <div style={{ textAlign: 'center', padding: 40, color: '#9E9689' }}>
            <WifiOff size={32} strokeWidth={1.5} style={{ margin: '0 auto 14px', opacity: 0.7 }} />
            <div style={{ fontSize: 13, fontWeight: 500, color: '#EAE4DA', letterSpacing: '0.02em' }}>
              Optical Engine Offline
            </div>
            <div className="font-mono" style={{ fontSize: 11, color: '#8C857D', marginTop: 6 }}>
              Start python vision_engine.py on {engineUrl}
            </div>
          </div>
        )}

        {/* Top Minimal Frosted Telemetry Strip */}
        <div
          style={{
            position: 'absolute',
            top: 14,
            left: 14,
            right: 14,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            pointerEvents: 'none',
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 10,
              padding: '6px 12px',
              borderRadius: 999,
              background: 'rgba(18, 17, 15, 0.72)',
              backdropFilter: 'blur(10px)',
              border: '1px solid rgba(255,255,255,0.09)',
              color: '#F3EFE8',
              fontSize: 11,
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: camConnected ? '#52C488' : '#8C857D',
                boxShadow: camConnected ? '0 0 8px rgba(82, 196, 136, 0.75)' : 'none',
              }}
            />
            <span className="font-mono" style={{ letterSpacing: '0.03em' }}>
              {camConnected
                ? `${live?.camera.serial ? `S/N ${live.camera.serial} · ` : ''}${live?.camera.resolution?.[0] || 0}x${live?.camera.resolution?.[1] || 0} · ${live?.camera.fps || 0} FPS`
                : live?.camera.label || 'DISCONNECTED'}
            </span>
            {live?.model?.is_loaded && (
              <>
                <span style={{ opacity: 0.3 }}>|</span>
                <span className="font-mono" style={{ color: '#C49590' }}>
                  {live.model.arch.replace('_', '-').toUpperCase()} · {live.inference_ms}ms
                  {live.model.encrypted_vault ? ' · AES-256' : ''}
                </span>
              </>
            )}
            {camConnected && typeof live?.focus_score === 'number' && (
              <>
                <span style={{ opacity: 0.3 }}>|</span>
                <span
                  className="font-mono"
                  style={{ color: live.focus_score >= 35 ? '#A7E8C3' : '#F6C177' }}
                >
                  FOCUS {Math.round(live.focus_score)}%
                </span>
              </>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, pointerEvents: 'auto' }}>
            {/* Single Compact Camera Switcher Dropdown */}
            {cameraOptions && cameraOptions.length > 0 && onSelectCamera && (
              <select
                value={selectedCamera || cameraOptions[0].id}
                onChange={(e) => onSelectCamera(e.target.value)}
                title="Switch Active Camera Feed"
                className="font-mono"
                style={{
                  height: 30,
                  padding: '0 10px',
                  borderRadius: 999,
                  background: 'rgba(18, 17, 15, 0.84)',
                  backdropFilter: 'blur(10px)',
                  border: '1px solid rgba(196, 149, 144, 0.45)',
                  color: '#F5F2ED',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                  outline: 'none',
                }}
              >
                {cameraOptions.map((c) => (
                  <option key={c.id} value={c.id} style={{ background: '#1C1A18', color: '#F5F2ED' }}>
                    {c.label}
                  </option>
                ))}
              </select>
            )}

            {/* Part Identity Anti-Spoof Pill */}
            {camConnected && (
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '6px 12px',
                  borderRadius: 999,
                  background: antiSpoofFailed ? 'rgba(139, 58, 58, 0.88)' : 'rgba(18, 17, 15, 0.72)',
                  backdropFilter: 'blur(10px)',
                  border: `1px solid ${antiSpoofFailed ? 'rgba(239, 100, 97, 0.6)' : 'rgba(255,255,255,0.09)'}`,
                  color: antiSpoofFailed ? '#FFEAEA' : partIdentity?.enabled ? '#A7E8C3' : '#C4BDB2',
                  fontSize: 11,
                  fontWeight: 500,
                }}
              >
                {antiSpoofFailed ? <ShieldAlert size={13} /> : <ShieldCheck size={13} />}
                <span className="font-mono">
                  {antiSpoofFailed
                    ? 'PART MISMATCH'
                    : partIdentity?.enabled
                    ? `SABRE VERIFIED ${(partIdentity.similarity * 100).toFixed(0)}%`
                    : 'ANTI-SPOOF READY'}
                </span>
              </div>
            )}

            {showControlsToggle && onToggleControls && (
              <button
                onClick={onToggleControls}
                title="Optical Sensor Settings"
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: '50%',
                  background: 'rgba(18, 17, 15, 0.74)',
                  backdropFilter: 'blur(10px)',
                  border: '1px solid rgba(255,255,255,0.12)',
                  color: '#F3EFE8',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: 'pointer',
                }}
              >
                <Sliders size={14} />
              </button>
            )}
          </div>
        </div>

        {/* Precision Futuristic-Minimalist Optical Reticle Overlay (hidden when custom Focus Zone is active) */}
        {camConnected && !hasCustomRoi && !roiDrawMode && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {/* Dynamic Precision Frame — Full Frame (100%) or Zoomed Square ROI */}
            <div
              style={
                isFullFrame
                  ? {
                      position: 'relative',
                      width: '94%',
                      height: '82%',
                      marginTop: 22,
                      transition: 'all 0.25s cubic-bezier(0.22, 1, 0.36, 1)',
                    }
                  : {
                      position: 'relative',
                      height: `${roiPct}%`,
                      aspectRatio: '1 / 1',
                      transition: 'all 0.25s cubic-bezier(0.22, 1, 0.36, 1)',
                    }
              }
            >
              {isFullFrame ? (
                <>
                  {/* Crisp Unstretched Full-Frame Corner Brackets */}
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      borderRadius: 10,
                      border: `1px dashed ${hudState.color}38`,
                    }}
                  />
                  <span style={{ position: 'absolute', top: 0, left: 0, width: 22, height: 22, borderTop: `2.5px solid ${hudState.color}`, borderLeft: `2.5px solid ${hudState.color}`, borderTopLeftRadius: 6 }} />
                  <span style={{ position: 'absolute', top: 0, right: 0, width: 22, height: 22, borderTop: `2.5px solid ${hudState.color}`, borderRight: `2.5px solid ${hudState.color}`, borderTopRightRadius: 6 }} />
                  <span style={{ position: 'absolute', bottom: 0, left: 0, width: 22, height: 22, borderBottom: `2.5px solid ${hudState.color}`, borderLeft: `2.5px solid ${hudState.color}`, borderBottomLeftRadius: 6 }} />
                  <span style={{ position: 'absolute', bottom: 0, right: 0, width: 22, height: 22, borderBottom: `2.5px solid ${hudState.color}`, borderRight: `2.5px solid ${hudState.color}`, borderBottomRightRadius: 6 }} />

                  {/* Center Precision Crosshair + Autonomous Dwell Lock Ring */}
                  <svg
                    viewBox="0 0 160 160"
                    style={{
                      position: 'absolute',
                      top: '50%',
                      left: '50%',
                      width: 150,
                      height: 150,
                      transform: 'translate(-50%, -50%)',
                      overflow: 'visible',
                    }}
                  >
                    <line x1="80" y1="68" x2="80" y2="76" stroke={hudState.color} strokeOpacity="0.45" strokeWidth="1" />
                    <line x1="80" y1="84" x2="80" y2="92" stroke={hudState.color} strokeOpacity="0.45" strokeWidth="1" />
                    <line x1="68" y1="80" x2="76" y2="80" stroke={hudState.color} strokeOpacity="0.45" strokeWidth="1" />
                    <line x1="84" y1="80" x2="92" y2="80" stroke={hudState.color} strokeOpacity="0.45" strokeWidth="1" />
                    <circle cx="80" cy="80" r="1.5" fill={hudState.color} fillOpacity="0.65" />

                    {lockProgress > 0.02 && (
                      <>
                        <circle
                          cx="80"
                          cy="80"
                          r="52"
                          fill="none"
                          stroke="rgba(255,255,255,0.14)"
                          strokeWidth="2.5"
                        />
                        <circle
                          cx="80"
                          cy="80"
                          r="52"
                          fill="none"
                          stroke={lockTone === 'fail' ? '#EF6461' : '#52C488'}
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeDasharray={2 * Math.PI * 52}
                          strokeDashoffset={2 * Math.PI * 52 * (1 - Math.max(0, Math.min(1, lockProgress)))}
                          transform="rotate(-90 80 80)"
                          style={{ transition: 'stroke-dashoffset 0.14s linear' }}
                        />
                      </>
                    )}
                  </svg>
                </>
              ) : (
                /* Razor-thin SVG Corner Brackets & Center Crosshair for Zoomed Square ROI */
                <svg
                  viewBox="0 0 200 200"
                  style={{ width: '100%', height: '100%', overflow: 'visible' }}
                >
                  {/* Subtle framing box */}
                  <rect
                    x="4"
                    y="4"
                    width="192"
                    height="192"
                    rx="8"
                    fill="none"
                    stroke={hudState.color}
                    strokeOpacity="0.22"
                    strokeWidth="0.75"
                    strokeDasharray="4 4"
                  />
                  {/* 4 Precision Leica Corner Ticks */}
                  <path d="M 4 28 L 4 8 Q 4 4 8 4 L 28 4" fill="none" stroke={hudState.color} strokeWidth="2" strokeLinecap="round" />
                  <path d="M 172 4 L 192 4 Q 196 4 196 8 L 196 28" fill="none" stroke={hudState.color} strokeWidth="2" strokeLinecap="round" />
                  <path d="M 196 172 L 196 192 Q 196 196 192 196 L 172 196" fill="none" stroke={hudState.color} strokeWidth="2" strokeLinecap="round" />
                  <path d="M 28 196 L 8 196 Q 4 196 4 192 L 4 172" fill="none" stroke={hudState.color} strokeWidth="2" strokeLinecap="round" />

                  {/* Fine center metrology crosshairs */}
                  <line x1="100" y1="86" x2="100" y2="95" stroke={hudState.color} strokeOpacity="0.65" strokeWidth="1" />
                  <line x1="100" y1="105" x2="100" y2="114" stroke={hudState.color} strokeOpacity="0.65" strokeWidth="1" />
                  <line x1="86" y1="100" x2="95" y2="100" stroke={hudState.color} strokeOpacity="0.65" strokeWidth="1" />
                  <line x1="105" y1="100" x2="114" y2="100" stroke={hudState.color} strokeOpacity="0.65" strokeWidth="1" />
                  <circle cx="100" cy="100" r="1.5" fill={hudState.color} />

                  {/* Autonomous Zero-Click Stability Lock-On Ring */}
                  {lockProgress > 0.02 && (
                    <>
                      <circle
                        cx="100"
                        cy="100"
                        r="56"
                        fill="none"
                        stroke="rgba(255,255,255,0.12)"
                        strokeWidth="2.5"
                      />
                      <circle
                        cx="100"
                        cy="100"
                        r="56"
                        fill="none"
                        stroke={lockTone === 'fail' ? '#EF6461' : '#52C488'}
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeDasharray={2 * Math.PI * 56}
                        strokeDashoffset={2 * Math.PI * 56 * (1 - Math.max(0, Math.min(1, lockProgress)))}
                        transform="rotate(-90 100 100)"
                        style={{ transition: 'stroke-dashoffset 0.14s linear' }}
                      />
                    </>
                  )}
                </svg>
              )}

              {/* Autonomous Lock-On Hint Pill beneath reticle */}
              {lockHint && (
                <div
                  className="font-mono"
                  style={{
                    position: 'absolute',
                    bottom: isFullFrame ? 10 : -28,
                    left: '50%',
                    transform: 'translateX(-50%)',
                    whiteSpace: 'nowrap',
                    padding: '3px 10px',
                    borderRadius: 999,
                    background: lockTone === 'fail' ? 'rgba(139, 58, 58, 0.88)' : 'rgba(18, 17, 15, 0.82)',
                    border: `1px solid ${lockTone === 'fail' ? '#EF6461' : lockTone === 'pass' ? '#52C488' : 'rgba(255,255,255,0.14)'}`,
                    color: '#F5F2ED',
                    fontSize: 10,
                    letterSpacing: '0.06em',
                  }}
                >
                  {lockHint}
                </div>
              )}

              {/* Active Checkpoint Label above reticle */}
              {checkpointLabel && (
                <div
                  className="font-mono"
                  style={{
                    position: 'absolute',
                    top: isFullFrame ? 10 : -28,
                    left: '50%',
                    transform: 'translateX(-50%)',
                    whiteSpace: 'nowrap',
                    padding: '3px 10px',
                    borderRadius: 999,
                    background: 'rgba(18, 17, 15, 0.78)',
                    border: `1px solid ${hudState.color}55`,
                    color: '#F5F2ED',
                    fontSize: 10,
                    letterSpacing: '0.07em',
                    textTransform: 'uppercase',
                  }}
                >
                  {isFullFrame ? `${checkpointLabel} · FULL FRAME` : checkpointLabel}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Minimal Telemetry & Prediction Bar */}
      <div
        style={{
          padding: '12px 16px',
          background: 'rgba(19, 18, 16, 0.96)',
          borderTop: '1px solid rgba(255, 255, 255, 0.07)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 16,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          {/* Circular Confidence Arc */}
          <div style={{ position: 'relative', width: 46, height: 46, flexShrink: 0 }}>
            <svg width="46" height="46" viewBox="0 0 46 46">
              <circle cx="23" cy="23" r={radius} fill="none" stroke="rgba(255,255,255,0.1)" strokeWidth="2.5" />
              <circle
                cx="23"
                cy="23"
                r={radius}
                fill="none"
                stroke={hudState.color}
                strokeWidth="2.5"
                strokeDasharray={circumference}
                strokeDashoffset={dashOffset}
                strokeLinecap="round"
                transform="rotate(-90 23 23)"
                style={{ transition: 'stroke-dashoffset 0.25s ease, stroke 0.25s ease' }}
              />
            </svg>
            <div
              className="font-mono"
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: 10,
                fontWeight: 600,
                color: '#F5F2ED',
              }}
            >
              {camConnected ? `${Math.round(conf * 100)}%` : '--'}
            </div>
          </div>

          <div>
            <div
              className="font-mono"
              style={{
                fontSize: 10,
                letterSpacing: '0.08em',
                textTransform: 'uppercase',
                color: hudState.color,
                display: 'flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Radio size={11} />
              {hudState.label}
            </div>
            <div style={{ fontSize: 14, fontWeight: 500, color: '#F5F2ED', marginTop: 2 }}>
              {camConnected ? CLASS_LABELS[cls] || cls : 'Waiting for optical feed'}
            </div>
          </div>
        </div>

        {/* Right slot or class probabilities strip */}
        {footerSlot ? (
          footerSlot
        ) : (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {Object.entries(live?.all_probs || {})
              .sort((a, b) => b[1] - a[1])
              .slice(0, 3)
              .map(([name, prob]) => (
                <div
                  key={name}
                  style={{
                    padding: '4px 10px',
                    borderRadius: 6,
                    background: 'rgba(255,255,255,0.05)',
                    border: '1px solid rgba(255,255,255,0.07)',
                    fontSize: 11,
                    color: name === cls ? '#F5F2ED' : '#9E9689',
                  }}
                >
                  <span style={{ marginRight: 6 }}>{name.replace('_', ' ')}</span>
                  <span className="font-mono" style={{ color: name === cls ? hudState.color : '#8C857D' }}>
                    {(prob * 100).toFixed(0)}%
                  </span>
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}
