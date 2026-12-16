import { useEffect, useRef } from 'react';

type Vec3 = [number, number, number];
type Vec2 = [number, number];

interface ProjectedPt {
  x: number;
  y: number;
  z: number;
}

interface PolyLayer {
  pts: Vec2[];
  zFront: number;
  zBack: number;
  fill: string;
  sideFill: string;
  stroke: string;
  hatch: boolean;
  hatchColor: string;
  dropOffsetY: number;
  dropOffsetZ: number;
  startT: number;
  endT: number;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function easeOutCubic(t: number): number {
  const x = clamp01(t);
  return 1 - Math.pow(1 - x, 3);
}

/** Sample a cubic Bezier curve into evenly spaced 2D points */
function sampleCubic(p0: Vec2, p1: Vec2, p2: Vec2, p3: Vec2, steps = 16): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    const x = mt * mt * mt * p0[0] + 3 * mt * mt * t * p1[0] + 3 * mt * t * t * p2[0] + t * t * t * p3[0];
    const y = mt * mt * mt * p0[1] + 3 * mt * mt * t * p1[1] + 3 * mt * t * t * p2[1] + t * t * t * p3[1];
    out.push([x, y]);
  }
  return out;
}

/** Build a thick tapered 2D ribbon polygon from a centerline curve and half-widths */
function buildRibbonPoly(centerPts: Vec2[], widths: number[]): Vec2[] {
  const left: Vec2[] = [];
  const right: Vec2[] = [];
  const n = centerPts.length;
  for (let i = 0; i < n; i++) {
    const prev = centerPts[Math.max(0, i - 1)];
    const next = centerPts[Math.min(n - 1, i + 1)];
    const dx = next[0] - prev[0];
    const dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const w = widths[i] ?? widths[widths.length - 1];
    left.push([centerPts[i][0] + nx * w, centerPts[i][1] + ny * w]);
    right.push([centerPts[i][0] - nx * w, centerPts[i][1] - ny * w]);
  }
  return [...left, ...right.reverse()];
}

/**
 * Piece 1: Upper Peak of the real AQS 'A' with its signature left-sweeping wing tip
 * (Matches e:\mes\aqslogo.jpg: sharp apex -> right slope -> concave underside -> sharp left tip)
 */
function makeUpperAPoly(): Vec2[] {
  const bottomArch = sampleCubic([34, -22], [2, -16], [-36, -6], [-84, 24], 18);
  const leftFlare = sampleCubic([-84, 24], [-68, 8], [-54, -4], [-44, -14], 10);
  return [[0, -82], [34, -22], ...bottomArch.slice(1), ...leftFlare.slice(1)];
}

/**
 * Piece 2: Lower 'A' with hollow center leg cutout + signature right-sweeping blade wing
 * (Matches e:\mes\aqslogo.jpg: left foot -> rising curved top -> sharp right wing -> right leg -> hollow ^ cutout)
 */
function makeLowerAPoly(): Vec2[] {
  // Smooth arch along the top edge of the lower A shooting all the way out to the right tip
  const topBladeArch = sampleCubic([-100, 62], [-56, 18], [22, -26], [116, -24], 24);
  // Underside of the protruding right wing returning to the right slope of the A
  const wingReturn = sampleCubic([116, -24], [84, -15], [62, -9], [44, -4], 10);
  return [
    ...topBladeArch,
    ...wingReturn.slice(1),
    [94, 62],   // bottom-right foot outer corner (collinear with Upper A right slope)
    [28, 62],   // bottom-right foot inner corner
    [-2, 16],   // inner inverted-V crotch of the 'A'
    [-34, 62],  // bottom-left foot inner corner
  ];
}

/** Piece 3: Signature arching orbital ribbon sweeping over the upper-left side of the 'A' */
function makeTopOrbitalArcPoly(): Vec2[] {
  const center = sampleCubic([-68, 8], [-64, -54], [6, -50], [66, 12], 26);
  const widths = center.map((_, i) => {
    const u = i / (center.length - 1);
    return Math.sin(u * Math.PI) * 3.8 + 0.45;
  });
  return buildRibbonPoly(center, widths);
}

/** Piece 4: Q's iconic diagonal slash from inside the ring sweeping down and under the 'S' */
function makeBottomTailArcPoly(): Vec2[] {
  const slash = sampleCubic([-34, 34], [-22, 46], [-10, 58], [6, 68], 12);
  const sweep = sampleCubic([6, 68], [34, 84], [66, 82], [86, 60], 18);
  const center = [...slash, ...sweep.slice(1)];
  const widths = center.map((_, i) => {
    const u = i / (center.length - 1);
    if (u < 0.25) return 3.4 + u * 3.2;
    return Math.max(0.55, (1 - (u - 0.25) / 0.75) * 4.2 + 0.45);
  });
  return buildRibbonPoly(center, widths);
}

/** Piece 5: Crisp ring geometry for the bold 'Q' body (true hollow center via even-odd fill) */
function makeQOuterRingPts(): { outer: Vec2[]; inner: Vec2[] } {
  const cx = -32;
  const cy = 26;
  const rxOut = 31;
  const ryOut = 28;
  const rxIn = 21.5;
  const ryIn = 18.5;
  const steps = 32;
  const outer: Vec2[] = [];
  const inner: Vec2[] = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    outer.push([cx + Math.cos(a) * rxOut, cy + Math.sin(a) * ryOut]);
    inner.push([cx + Math.cos(a) * rxIn, cy + Math.sin(a) * ryIn]);
  }
  return { outer, inner };
}

/** Piece 6: Bold uppercase 'S' nestled cleanly on the right side of the 'A' */
function makeSLetterPoly(): Vec2[] {
  const topCurve = sampleCubic([44, 10], [32, -6], [4, 2], [18, 22], 14);
  const midCurve = sampleCubic([18, 22], [28, 30], [46, 36], [38, 50], 14);
  const botCurve = sampleCubic([38, 50], [30, 62], [8, 58], [6, 44], 12);
  const center = [...topCurve, ...midCurve.slice(1), ...botCurve.slice(1)];
  const widths = center.map((_, i) => {
    const u = i / (center.length - 1);
    return 4.6 - Math.abs(u - 0.5) * 0.8;
  });
  return buildRibbonPoly(center, widths);
}

export default function AqsCharcoalLogo3D() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Precompute real AQS logo 3D geometry layers (matches e:\mes\aqslogo.jpg proportions!)
    const solidLayers: PolyLayer[] = [
      {
        pts: makeUpperAPoly(),
        zFront: 8,
        zBack: -9,
        fill: '#FAF6EE',
        sideFill: '#E2D9CB',
        stroke: '#1C1A18',
        hatch: true,
        hatchColor: 'rgba(28, 26, 24, 0.16)',
        dropOffsetY: -64,
        dropOffsetZ: 28,
        startT: 0.22,
        endT: 0.62,
      },
      {
        pts: makeLowerAPoly(),
        zFront: 8,
        zBack: -9,
        fill: '#F5EFE4',
        sideFill: '#DDD4C5',
        stroke: '#1C1A18',
        hatch: true,
        hatchColor: 'rgba(28, 26, 24, 0.15)',
        dropOffsetY: 56,
        dropOffsetZ: -20,
        startT: 0.14,
        endT: 0.54,
      },
      {
        pts: makeTopOrbitalArcPoly(),
        zFront: 20,
        zBack: 13,
        fill: '#69403C',
        sideFill: '#4D2B28',
        stroke: '#1C1A18',
        hatch: false,
        hatchColor: 'rgba(255,255,255,0.12)',
        dropOffsetY: -44,
        dropOffsetZ: 55,
        startT: 0.42,
        endT: 0.8,
      },
      {
        pts: makeBottomTailArcPoly(),
        zFront: 24,
        zBack: 17,
        fill: '#69403C',
        sideFill: '#4D2B28',
        stroke: '#1C1A18',
        hatch: false,
        hatchColor: 'rgba(255,255,255,0.12)',
        dropOffsetY: 42,
        dropOffsetZ: 55,
        startT: 0.52,
        endT: 0.88,
      },
      {
        pts: makeSLetterPoly(),
        zFront: 26,
        zBack: 17,
        fill: '#69403C',
        sideFill: '#4D2B28',
        stroke: '#1C1A18',
        hatch: true,
        hatchColor: 'rgba(255, 248, 244, 0.14)',
        dropOffsetY: -32,
        dropOffsetZ: 64,
        startT: 0.6,
        endT: 0.96,
      },
    ];

    const qRing = makeQOuterRingPts();

    // Interactive 3D drag orbit state
    let yaw = -0.34;
    let pitch = 0.14;
    let targetYaw = -0.22;
    let targetPitch = 0.11;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let userInteracted = false;

    const onPointerDown = (e: PointerEvent) => {
      dragging = true;
      userInteracted = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture(e.pointerId);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      targetYaw = Math.max(-1.05, Math.min(1.05, targetYaw + dx * 0.009));
      targetPitch = Math.max(-0.55, Math.min(0.55, targetPitch + dy * 0.007));
    };
    const onPointerUp = () => {
      dragging = false;
    };

    canvas.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);

    let rafId = 0;
    const startMs = performance.now();

    function project(pt: Vec3, cx: number, cy: number, scale: number, rx: number, ry: number): ProjectedPt {
      const [x0, y0, z0] = pt;
      const cosY = Math.cos(ry);
      const sinY = Math.sin(ry);
      const x1 = x0 * cosY + z0 * sinY;
      const z1 = -x0 * sinY + z0 * cosY;

      const cosX = Math.cos(rx);
      const sinX = Math.sin(rx);
      const y2 = y0 * cosX - z1 * sinX;
      const z2 = y0 * sinX + z1 * cosX;

      const fov = 560;
      const persp = fov / (fov - z2);
      return {
        x: cx + x1 * scale * persp,
        y: cy + y2 * scale * persp,
        z: z2,
      };
    }

    function drawHandPolygon(pts: ProjectedPt[], overshoot = 3.5) {
      if (!ctx || pts.length < 2) return;
      ctx.beginPath();
      pts.forEach((p, idx) => {
        if (idx === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.closePath();
      ctx.stroke();

      // Subtle second graphite architectural echo on major edges
      if (overshoot > 0 && pts.length <= 6) {
        ctx.save();
        ctx.globalAlpha *= 0.34;
        ctx.lineWidth = Math.max(0.8, ctx.lineWidth * 0.65);
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1;
          const ox = (dx / len) * overshoot;
          const oy = (dy / len) * overshoot;
          ctx.beginPath();
          ctx.moveTo(a.x - ox + 0.9, a.y - oy - 0.6);
          ctx.lineTo(b.x + ox - 0.5, b.y + oy + 0.7);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    function drawCrossHatchClipped(pts: ProjectedPt[], hatchColor: string, spacing = 7) {
      if (!ctx || pts.length < 3) return;
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      ctx.save();
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.clip();

      ctx.strokeStyle = hatchColor;
      ctx.lineWidth = 0.85;
      const span = maxY - minY;
      ctx.beginPath();
      for (let x = minX - span; x < maxX + span; x += spacing) {
        ctx.moveTo(x, minY);
        ctx.lineTo(x + span, maxY);
      }
      ctx.stroke();
      ctx.restore();
    }

    function render(now: number) {
      if (!canvas || !ctx) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(260, Math.round(rect.width));
      const h = Math.max(220, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const elapsed = (now - startMs) * 0.001;
      const introT = reducedMotion ? 1.0 : clamp01(elapsed / 1.55);

      if (!dragging && !userInteracted && !reducedMotion) {
        targetYaw = Math.sin(elapsed * 0.65) * 0.28;
        targetPitch = 0.11 + Math.cos(elapsed * 0.48) * 0.07;
      }
      yaw += (targetYaw - yaw) * 0.08;
      pitch += (targetPitch - pitch) * 0.08;

      const cx = w * 0.5;
      const cy = h * 0.52;
      const scale = Math.min(w / 295, h / 210);

      // --- 1. RAW ARCHITECTURAL BLUEPRINT BACKPLANE (always visible as subtle drafting datum!) ---
      const bpFade = clamp01(elapsed / 0.45);
      const bpAlpha = reducedMotion ? 0.55 : bpFade * (0.92 - easeOutCubic((introT - 0.55) / 0.45) * 0.42);
      ctx.save();
      ctx.globalAlpha = bpAlpha;
      ctx.strokeStyle = '#8C857D';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);

      // Outer drafting circle on z = -22 plane
      const circlePts: ProjectedPt[] = [];
      for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        circlePts.push(project([Math.cos(a) * 116, Math.sin(a) * 102 - 6, -24], cx, cy, scale, pitch, yaw));
      }
      ctx.beginPath();
      circlePts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();

      // Raw triangle construction lines with corner overshoots
      const triPts = [
        project([0, -94, -22], cx, cy, scale, pitch, yaw),
        project([114, 70, -22], cx, cy, scale, pitch, yaw),
        project([-120, 70, -22], cx, cy, scale, pitch, yaw),
      ];
      ctx.beginPath();
      ctx.moveTo(triPts[0].x, triPts[0].y);
      ctx.lineTo(triPts[1].x, triPts[1].y);
      ctx.lineTo(triPts[2].x, triPts[2].y);
      ctx.closePath();
      ctx.stroke();

      // Vertical & horizontal drafting axis crosshairs
      const axL = project([-138, 0, -24], cx, cy, scale, pitch, yaw);
      const axR = project([138, 0, -24], cx, cy, scale, pitch, yaw);
      const axT = project([0, -98, -24], cx, cy, scale, pitch, yaw);
      const axB = project([0, 92, -24], cx, cy, scale, pitch, yaw);
      ctx.beginPath();
      ctx.moveTo(axL.x, axL.y); ctx.lineTo(axR.x, axR.y);
      ctx.moveTo(axT.x, axT.y); ctx.lineTo(axB.x, axB.y);
      ctx.stroke();

      // Rose Taupe corner registration ticks on blueprint plane
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(105, 64, 60, 0.55)';
      ctx.lineWidth = 1.2;
      const tickAnchors: Vec3[] = [[-116, -78, -22], [116, -78, -22], [-116, 72, -22], [116, 72, -22]];
      for (const ta of tickAnchors) {
        const p = project(ta, cx, cy, scale, pitch, yaw);
        ctx.beginPath();
        ctx.moveTo(p.x - 5, p.y); ctx.lineTo(p.x + 5, p.y);
        ctx.moveTo(p.x, p.y - 5); ctx.lineTo(p.x, p.y + 5);
        ctx.stroke();
      }
      ctx.restore();

      // --- 2. EXTRUDED 3D CHARCOAL AQS LOGO LAYERS (depth-sorted along Z) ---
      const drawSolidExtrusion = (layer: PolyLayer) => {
        const t = reducedMotion ? 1.0 : easeOutCubic((introT - layer.startT) / (layer.endT - layer.startT));
        if (t <= 0.01) return;

        const dy = (1 - t) * layer.dropOffsetY;
        const dz = (1 - t) * layer.dropOffsetZ;

        const backProj = layer.pts.map(([x, y]) => project([x, y + dy, layer.zBack + dz], cx, cy, scale, pitch, yaw));
        const frontProj = layer.pts.map(([x, y]) => project([x, y + dy, layer.zFront + dz], cx, cy, scale, pitch, yaw));

        ctx.save();
        ctx.globalAlpha = clamp01(t * 1.35);

        // Extruded 3D side ribbon walls
        for (let i = 0; i < layer.pts.length; i++) {
          const j = (i + 1) % layer.pts.length;
          ctx.beginPath();
          ctx.moveTo(backProj[i].x, backProj[i].y);
          ctx.lineTo(backProj[j].x, backProj[j].y);
          ctx.lineTo(frontProj[j].x, frontProj[j].y);
          ctx.lineTo(frontProj[i].x, frontProj[i].y);
          ctx.closePath();
          ctx.fillStyle = layer.sideFill;
          ctx.fill();
          ctx.strokeStyle = 'rgba(28, 26, 24, 0.32)';
          ctx.lineWidth = 0.8;
          ctx.stroke();
        }

        // Front solid face fill
        ctx.beginPath();
        frontProj.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.closePath();
        ctx.fillStyle = layer.fill;
        ctx.fill();

        // Hand-sketched charcoal diagonal cross-hatching
        if (layer.hatch) {
          drawCrossHatchClipped(frontProj, layer.hatchColor, 6.5);
        }

        // Crisp matte charcoal ink outline
        ctx.strokeStyle = layer.stroke;
        ctx.lineWidth = 1.75;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        drawHandPolygon(frontProj, layer.pts.length <= 6 ? 4.5 : 0);
        ctx.restore();
      };

      // Draw back-to-front: Lower A (with right wing + hollow legs) + Upper A (with left wing) -> Top Arc -> Q Ring -> Q Tail -> S
      drawSolidExtrusion(solidLayers[1]); // Lower A + right wing
      drawSolidExtrusion(solidLayers[0]); // Upper A + left wing
      drawSolidExtrusion(solidLayers[2]); // Top orbital arc

      // Draw 3D Extruded 'Q' Donut Ring (with true hollow interior + inner 3D wall!)
      const qT = reducedMotion ? 1.0 : easeOutCubic((introT - 0.5) / 0.36);
      if (qT > 0.01) {
        const qDy = (1 - qT) * -36;
        const qDz = (1 - qT) * 62;
        const qzBack = 17 + qDz;
        const qzFront = 26 + qDz;

        const outBack = qRing.outer.map(([x, y]) => project([x, y + qDy, qzBack], cx, cy, scale, pitch, yaw));
        const outFront = qRing.outer.map(([x, y]) => project([x, y + qDy, qzFront], cx, cy, scale, pitch, yaw));
        const inBack = qRing.inner.map(([x, y]) => project([x, y + qDy, qzBack], cx, cy, scale, pitch, yaw));
        const inFront = qRing.inner.map(([x, y]) => project([x, y + qDy, qzFront], cx, cy, scale, pitch, yaw));

        ctx.save();
        ctx.globalAlpha = clamp01(qT * 1.35);

        // Outer extruded depth rim of 'Q'
        for (let i = 0; i < outFront.length; i++) {
          const j = (i + 1) % outFront.length;
          ctx.beginPath();
          ctx.moveTo(outBack[i].x, outBack[i].y);
          ctx.lineTo(outBack[j].x, outBack[j].y);
          ctx.lineTo(outFront[j].x, outFront[j].y);
          ctx.lineTo(outFront[i].x, outFront[i].y);
          ctx.closePath();
          ctx.fillStyle = '#4D2B28';
          ctx.fill();
        }

        // Inner extruded depth wall inside the hollow 'Q' center
        for (let i = 0; i < inFront.length; i++) {
          const j = (i + 1) % inFront.length;
          ctx.beginPath();
          ctx.moveTo(inBack[i].x, inBack[i].y);
          ctx.lineTo(inBack[j].x, inBack[j].y);
          ctx.lineTo(inFront[j].x, inFront[j].y);
          ctx.lineTo(inFront[i].x, inFront[i].y);
          ctx.closePath();
          ctx.fillStyle = '#3B201E';
          ctx.fill();
        }

        // Front face of 'Q' with true hollow center ('evenodd')
        ctx.beginPath();
        outFront.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.closePath();
        inFront.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.closePath();
        ctx.fillStyle = '#69403C';
        ctx.fill('evenodd');

        ctx.strokeStyle = '#1C1A18';
        ctx.lineWidth = 1.65;
        ctx.beginPath();
        outFront.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.closePath();
        ctx.stroke();

        ctx.beginPath();
        inFront.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }

      drawSolidExtrusion(solidLayers[3]); // Q diagonal tail sweeping under S
      drawSolidExtrusion(solidLayers[4]); // Bold 'S'

      rafId = requestAnimationFrame(render);
    }

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, []);

  return (
    <div style={{ position: 'relative', width: '100%', height: 248, userSelect: 'none' }}>
      <canvas
        ref={canvasRef}
        aria-label="Interactive 3D charcoal sketch of Aarush Quality Services AQS brand emblem"
        style={{
          width: '100%',
          height: '100%',
          display: 'block',
          cursor: 'grab',
          touchAction: 'none',
        }}
      />
      <div
        className="font-mono"
        style={{
          position: 'absolute',
          bottom: 4,
          right: 10,
          fontSize: 10,
          letterSpacing: '0.08em',
          textTransform: 'uppercase',
          color: 'var(--ash)',
          pointerEvents: 'none',
        }}
      >
        Drag to rotate 3D emblem
      </div>
    </div>
  );
}
