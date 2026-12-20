import { useRef, useState } from 'react';
import {
  formatCm,
  snapAngleDeg,
  WORLD_UNITS_PER_CM,
  type InstrumentId,
  type InstrumentsState,
  type InstrumentTransform,
  type SnappingSettings,
  type ViewportState,
} from '@smartnotebook/shared-protocol';

export interface InstrumentsOverlayProps {
  instruments: InstrumentsState;
  viewport: ViewportState;
  snapping: SnappingSettings;
  activeColor?: string;
  activeStrokeWidth?: number;
  onUpdate: (id: InstrumentId, next: InstrumentTransform) => void;
  onCompassCommitArc: (
    cx: number,
    cy: number,
    radius: number,
    startAngleDeg: number,
    sweepAngleDeg: number,
  ) => void;
  onCompassDrawCircle: (cx: number, cy: number, radius: number) => void;
}

type DragMode =
  | { kind: 'move'; id: InstrumentId; startX: number; startY: number; origX: number; origY: number }
  | { kind: 'rotate'; id: InstrumentId; cx: number; cy: number; startAngle: number; origAngle: number }
  | { kind: 'resize'; id: InstrumentId; cx: number; cy: number }
  | {
      kind: 'compass-sweep';
      cx: number;
      cy: number;
      radius: number;
      startAngleDeg: number;
      lastRawAngleDeg: number;
      accumulatedSweepDeg: number;
    };

interface ActiveSweepPreview {
  cx: number;
  cy: number;
  radius: number;
  startAngleDeg: number;
  sweepAngleDeg: number;
}

function describeSvgArc(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  sweepDeg: number,
): string {
  const clamped = Math.max(-359.5, Math.min(359.5, sweepDeg));
  const startRad = (startDeg * Math.PI) / 180;
  const endRad = ((startDeg + clamped) * Math.PI) / 180;
  const sx = cx + r * Math.cos(startRad);
  const sy = cy + r * Math.sin(startRad);
  const ex = cx + r * Math.cos(endRad);
  const ey = cy + r * Math.sin(endRad);
  const largeArc = Math.abs(clamped) > 180 ? 1 : 0;
  const sweepFlag = clamped >= 0 ? 1 : 0;
  return `M ${sx} ${sy} A ${r} ${r} 0 ${largeArc} ${sweepFlag} ${ex} ${ey}`;
}

export function InstrumentsOverlay({
  instruments,
  viewport,
  snapping,
  activeColor = '#1e293b',
  activeStrokeWidth = 2.6,
  onUpdate,
  onCompassCommitArc,
  onCompassDrawCircle,
}: InstrumentsOverlayProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<DragMode | null>(null);
  const [sweepPreview, setSweepPreview] = useState<ActiveSweepPreview | null>(null);

  const clientToWorld = (clientX: number, clientY: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    const localX = rect ? clientX - rect.left : clientX;
    const localY = rect ? clientY - rect.top : clientY;
    return {
      x: (localX - viewport.x) / viewport.zoom,
      y: (localY - viewport.y) / viewport.zoom,
    };
  };

  const startMove = (id: InstrumentId, e: React.PointerEvent) => {
    e.stopPropagation();
    const inst = instruments[id];
    if (id === 'compass' && inst.pinned) return;
    const w = clientToWorld(e.clientX, e.clientY);
    dragRef.current = {
      kind: 'move',
      id,
      startX: w.x,
      startY: w.y,
      origX: inst.x,
      origY: inst.y,
    };
    (e.target as Element).setPointerCapture(e.pointerId);
  };

  const startRotate = (id: InstrumentId, e: React.PointerEvent) => {
    e.stopPropagation();
    const w = clientToWorld(e.clientX, e.clientY);
    const inst = instruments[id];
    const startAngle = (Math.atan2(w.y - inst.y, w.x - inst.x) * 180) / Math.PI;
    dragRef.current = {
      kind: 'rotate',
      id,
      cx: inst.x,
      cy: inst.y,
      startAngle,
      origAngle: inst.angleDeg,
    };
    (e.target as Element).setPointerCapture(e.pointerId);
  };

  const startResize = (id: InstrumentId, e: React.PointerEvent) => {
    e.stopPropagation();
    const inst = instruments[id];
    dragRef.current = { kind: 'resize', id, cx: inst.x, cy: inst.y };
    (e.target as Element).setPointerCapture(e.pointerId);
  };

  const startCompassSweep = (e: React.PointerEvent) => {
    e.stopPropagation();
    const c = instruments.compass;
    const w = clientToWorld(e.clientX, e.clientY);
    const startAngleDeg = (Math.atan2(w.y - c.y, w.x - c.x) * 180) / Math.PI;
    dragRef.current = {
      kind: 'compass-sweep',
      cx: c.x,
      cy: c.y,
      radius: c.size,
      startAngleDeg,
      lastRawAngleDeg: startAngleDeg,
      accumulatedSweepDeg: 0,
    };
    setSweepPreview({
      cx: c.x,
      cy: c.y,
      radius: c.size,
      startAngleDeg,
      sweepAngleDeg: 0,
    });
    (e.target as Element).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const w = clientToWorld(e.clientX, e.clientY);

    if (drag.kind === 'compass-sweep') {
      const rawDeg = (Math.atan2(w.y - drag.cy, w.x - drag.cx) * 180) / Math.PI;
      let delta = rawDeg - drag.lastRawAngleDeg;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
      drag.lastRawAngleDeg = rawDeg;
      drag.accumulatedSweepDeg = Math.max(-360, Math.min(360, drag.accumulatedSweepDeg + delta));

      const effectiveSweep = snapping.angleSnap
        ? snapAngleDeg(drag.accumulatedSweepDeg, snapping)
        : drag.accumulatedSweepDeg;

      setSweepPreview({
        cx: drag.cx,
        cy: drag.cy,
        radius: drag.radius,
        startAngleDeg: drag.startAngleDeg,
        sweepAngleDeg: effectiveSweep,
      });

      onUpdate('compass', {
        ...instruments.compass,
        angleDeg: drag.startAngleDeg + effectiveSweep,
      });
      return;
    }

    const cur = instruments[drag.id];

    if (drag.kind === 'move') {
      onUpdate(drag.id, {
        ...cur,
        x: drag.origX + (w.x - drag.startX),
        y: drag.origY + (w.y - drag.startY),
      });
    } else if (drag.kind === 'rotate') {
      const ang = (Math.atan2(w.y - drag.cy, w.x - drag.cx) * 180) / Math.PI;
      const rawDeg = drag.origAngle + (ang - drag.startAngle);
      onUpdate(drag.id, {
        ...cur,
        angleDeg: snapping.angleSnap ? snapAngleDeg(rawDeg, snapping) : Math.round(rawDeg),
      });
    } else if (drag.kind === 'resize') {
      const minSize = drag.id === 'compass' ? 35 : drag.id === 'ruler' ? 150 : 90;
      const maxSize = drag.id === 'ruler' ? 950 : 420;
      const dist = Math.max(minSize, Math.min(maxSize, Math.hypot(w.x - drag.cx, w.y - drag.cy)));
      onUpdate(drag.id, {
        ...cur,
        size: Math.round(dist),
      });
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();

    if (drag.kind === 'compass-sweep') {
      const finalSweep = snapping.angleSnap
        ? snapAngleDeg(drag.accumulatedSweepDeg, snapping)
        : drag.accumulatedSweepDeg;
      if (Math.abs(finalSweep) >= 4) {
        onCompassCommitArc(drag.cx, drag.cy, drag.radius, drag.startAngleDeg, finalSweep);
      }
      setSweepPreview(null);
    }

    dragRef.current = null;
  };

  const anyVisible =
    instruments.ruler.visible ||
    instruments.protractor.visible ||
    instruments.compass.visible ||
    instruments.setSquare45.visible ||
    instruments.setSquare3060.visible;

  if (!anyVisible) return null;

  const { ruler, protractor, compass, setSquare45, setSquare3060 } = instruments;
  const invZ = 1 / Math.max(0.35, viewport.zoom);
  const handleR = Math.max(10, 12 * invZ);

  return (
    <svg
      ref={svgRef}
      className="instruments-overlay"
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        pointerEvents: 'none',
        zIndex: 4,
        overflow: 'visible',
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
    >
      <defs>
        <linearGradient id="acrylicBlue" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="rgba(241, 248, 255, 0.86)" />
          <stop offset="50%" stopColor="rgba(219, 236, 255, 0.72)" />
          <stop offset="100%" stopColor="rgba(191, 222, 254, 0.8)" />
        </linearGradient>
        <linearGradient id="acrylicAmber" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="rgba(254, 249, 224, 0.82)" />
          <stop offset="100%" stopColor="rgba(253, 230, 168, 0.68)" />
        </linearGradient>
        <linearGradient id="acrylicGreen" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="rgba(232, 253, 245, 0.82)" />
          <stop offset="100%" stopColor="rgba(187, 247, 208, 0.68)" />
        </linearGradient>
        <linearGradient id="metalLeg" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor="#94a3b8" />
          <stop offset="45%" stopColor="#e2e8f0" />
          <stop offset="100%" stopColor="#64748b" />
        </linearGradient>
        <linearGradient id="brassJoint" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#fde68a" />
          <stop offset="50%" stopColor="#d97706" />
          <stop offset="100%" stopColor="#92400e" />
        </linearGradient>
        <filter id="instShadow" x="-15%" y="-15%" width="130%" height="130%">
          <feDropShadow dx="0" dy="3" stdDeviation="4" floodColor="#0f172a" floodOpacity="0.16" />
        </filter>
      </defs>

      <g transform={`translate(${viewport.x}, ${viewport.y}) scale(${viewport.zoom})`}>
        {/* 1. CRISP TRANSLUCENT ACRYLIC RULER (cm + 0.5cm + mm ticks) */}
        {ruler.visible && (
          <g
            transform={`translate(${ruler.x}, ${ruler.y}) rotate(${ruler.angleDeg})`}
            style={{ pointerEvents: 'all' }}
            filter="url(#instShadow)"
          >
            <rect
              x={0}
              y={-29}
              width={ruler.size}
              height={58}
              rx={5}
              fill="url(#acrylicBlue)"
              stroke="#2563eb"
              strokeWidth={1.5}
              style={{ cursor: 'grab' }}
              onPointerDown={(e) => startMove('ruler', e)}
            />
            {/* Beveled top/bottom inner drafting highlights */}
            <line x1={3} y1={-27.5} x2={ruler.size - 3} y2={-27.5} stroke="#ffffff" strokeOpacity={0.85} strokeWidth={1.2} />
            <line x1={3} y1={27.5} x2={ruler.size - 3} y2={27.5} stroke="#1d4ed8" strokeOpacity={0.22} strokeWidth={1.2} />

            {/* Calibrated mm / 0.5cm / cm ticks along top edge (5 world units = 1 mm, 50 = 1 cm) */}
            {Array.from({ length: Math.floor(ruler.size / 5) + 1 }).map((_, idx) => {
              const tx = idx * 5;
              const isCm = idx % 10 === 0;
              const isHalfCm = idx % 5 === 0 && !isCm;
              const tickLen = isCm ? 15 : isHalfCm ? 10 : 5.5;
              const cmNum = idx / 10;
              return (
                <g key={idx}>
                  <line
                    x1={tx}
                    y1={-29}
                    x2={tx}
                    y2={-29 + tickLen}
                    stroke="#0f172a"
                    strokeOpacity={isCm ? 0.9 : isHalfCm ? 0.7 : 0.45}
                    strokeWidth={isCm ? 1.4 : isHalfCm ? 1 : 0.7}
                  />
                  {isCm && tx <= ruler.size - 8 && (
                    <text
                      x={tx + (cmNum === 0 ? 4 : 0)}
                      y={-5}
                      textAnchor={cmNum === 0 ? 'start' : 'middle'}
                      fontSize={9.5}
                      fontWeight={700}
                      fill="#1e3a8a"
                      style={{ userSelect: 'none', pointerEvents: 'none' }}
                    >
                      {cmNum}
                    </text>
                  )}
                  {isCm && (
                    <line
                      x1={tx}
                      y1={29}
                      x2={tx}
                      y2={21}
                      stroke="#1e40af"
                      strokeOpacity={0.55}
                      strokeWidth={1.1}
                    />
                  )}
                </g>
              );
            })}

            {/* Live angle + length badge in center */}
            <g transform={`translate(${ruler.size * 0.5}, 12)`} style={{ pointerEvents: 'none' }}>
              <rect x={-48} y={-9} width={96} height={17} rx={8.5} fill="rgba(15, 23, 42, 0.82)" />
              <text
                x={0}
                y={3}
                textAnchor="middle"
                fontSize={10}
                fontWeight={700}
                fill="#f8fafc"
                style={{ userSelect: 'none' }}
              >
                {`${Math.round(((ruler.angleDeg % 360) + 360) % 360)}° · ${formatCm(ruler.size)}`}
              </text>
            </g>

            {/* Rotate knob (left/top) */}
            <g
              transform={`translate(0, -44)`}
              style={{ cursor: 'grab' }}
              onPointerDown={(e) => startRotate('ruler', e)}
            >
              <line x1={0} y1={15} x2={0} y2={0} stroke="#2563eb" strokeWidth={1.5} />
              <circle r={handleR} fill="#2563eb" stroke="#ffffff" strokeWidth={2} />
              <text y={3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                ↻
              </text>
            </g>

            {/* Length resize handle (right end) */}
            <g
              transform={`translate(${ruler.size}, 0)`}
              style={{ cursor: 'ew-resize' }}
              onPointerDown={(e) => startResize('ruler', e)}
            >
              <circle r={handleR * 0.92} fill="#0ea5e9" stroke="#ffffff" strokeWidth={2} />
              <text y={3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                ↔
              </text>
            </g>
          </g>
        )}

        {/* 2. CRISP TRANSLUCENT ACRYLIC PROTRACTOR (1°/5°/10° ticks + 180°/360° toggle) */}
        {protractor.visible && (() => {
          const R = protractor.size;
          const is360 = Boolean(protractor.mode360);
          const maxDeg = is360 ? 359 : 180;
          const innerR = R * 0.44;
          const outerPath = is360
            ? `M ${-R} 0 A ${R} ${R} 0 1 1 ${R} 0 A ${R} ${R} 0 1 1 ${-R} 0 Z`
            : `M ${-R} 0 A ${R} ${R} 0 0 1 ${R} 0 Z`;

          return (
            <g
              transform={`translate(${protractor.x}, ${protractor.y}) rotate(${protractor.angleDeg})`}
              style={{ pointerEvents: 'all' }}
              filter="url(#instShadow)"
            >
              <path
                d={outerPath}
                fill="url(#acrylicAmber)"
                stroke="#d97706"
                strokeWidth={1.6}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => startMove('protractor', e)}
              />
              {/* Inner cutout arc */}
              {!is360 ? (
                <path
                  d={`M ${-innerR} -6 A ${innerR} ${innerR} 0 0 1 ${innerR} -6 Z`}
                  fill="rgba(255, 255, 255, 0.58)"
                  stroke="#f59e0b"
                  strokeWidth={1}
                  style={{ pointerEvents: 'none' }}
                />
              ) : (
                <circle
                  cx={0}
                  cy={0}
                  r={innerR}
                  fill="rgba(255, 255, 255, 0.45)"
                  stroke="#f59e0b"
                  strokeWidth={1}
                  style={{ pointerEvents: 'none' }}
                />
              )}

              {/* Baseline */}
              <line x1={-R} y1={0} x2={R} y2={0} stroke="#b45309" strokeWidth={1.2} strokeDasharray="4 3" style={{ pointerEvents: 'none' }} />

              {/* Center crosshair */}
              <g style={{ pointerEvents: 'none' }}>
                <line x1={-12} y1={0} x2={12} y2={0} stroke="#dc2626" strokeWidth={1.4} />
                <line x1={0} y1={-12} x2={0} y2={12} stroke="#dc2626" strokeWidth={1.4} />
                <circle cx={0} cy={0} r={3.5} fill="#dc2626" />
              </g>

              {/* 1°, 5°, 10° precision ticks */}
              {Array.from({ length: maxDeg + 1 }).map((_, deg) => {
                const isMajor = deg % 10 === 0;
                const isMed = deg % 5 === 0 && !isMajor;
                const rad = (-deg * Math.PI) / 180;
                const tickLen = isMajor ? 14 : isMed ? 9 : 4.5;
                const x1 = Math.cos(rad) * R;
                const y1 = Math.sin(rad) * R;
                const x2 = Math.cos(rad) * (R - tickLen);
                const y2 = Math.sin(rad) * (R - tickLen);
                const labelR = R - 23;
                const lx = Math.cos(rad) * labelR;
                const ly = Math.sin(rad) * labelR;
                const showLabel = isMajor && (is360 ? deg % 20 === 0 : deg % 10 === 0 && (R >= 140 || deg % 20 === 0));

                return (
                  <g key={deg} style={{ pointerEvents: 'none' }}>
                    <line
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="#78350f"
                      strokeOpacity={isMajor ? 0.92 : isMed ? 0.68 : 0.36}
                      strokeWidth={isMajor ? 1.3 : isMed ? 0.9 : 0.55}
                    />
                    {showLabel && (
                      <text
                        x={lx}
                        y={ly + 3}
                        textAnchor="middle"
                        fontSize={8.5}
                        fontWeight={700}
                        fill="#78350f"
                        style={{ userSelect: 'none' }}
                      >
                        {deg}
                      </text>
                    )}
                  </g>
                );
              })}

              {/* 180° / 360° Mode Toggle + Orientation Readout */}
              <g
                transform={`translate(0, ${is360 ? -24 : -26})`}
                style={{ cursor: 'pointer' }}
                onPointerDown={(e) => {
                  e.stopPropagation();
                  onUpdate('protractor', { ...protractor, mode360: !is360 });
                }}
              >
                <rect x={-38} y={-11} width={76} height={21} rx={10.5} fill="#0f172a" stroke="#f59e0b" strokeWidth={1.2} />
                <text y={3} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#fef3c7" style={{ userSelect: 'none' }}>
                  {is360 ? '360° ●' : '180° ⇄ 360°'}
                </text>
              </g>

              {/* Rotate knob */}
              <g
                transform={`translate(0, ${-R - 20})`}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => startRotate('protractor', e)}
              >
                <line x1={0} y1={20} x2={0} y2={0} stroke="#d97706" strokeWidth={1.5} />
                <circle r={handleR} fill="#d97706" stroke="#ffffff" strokeWidth={2} />
                <text y={3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                  ↻
                </text>
              </g>

              {/* Resize knob */}
              <g
                transform={`translate(${R}, 0)`}
                style={{ cursor: 'ew-resize' }}
                onPointerDown={(e) => startResize('protractor', e)}
              >
                <circle r={handleR * 0.9} fill="#f59e0b" stroke="#ffffff" strokeWidth={2} />
                <text y={3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                  ↔
                </text>
              </g>
            </g>
          );
        })()}

        {/* 3. REAL 2-LEG DRAFTING COMPASS (KARKATAK) */}
        {compass.visible && (() => {
          const R = compass.size;
          const pinned = Boolean(compass.pinned);
          // Hinge crown sits directly above midpoint of (0,0) and (R,0)
          const halfR = R * 0.5;
          const legHeight = Math.max(92, Math.min(185, R * 0.85 + 62));
          const hingeX = halfR;
          const hingeY = -legHeight;
          const crossY = -legHeight * 0.44;
          const crossLeftX = halfR * 0.44;
          const crossRightX = R - halfR * 0.44;

          return (
            <g style={{ pointerEvents: 'all' }}>
              {/* Real-time swept arc preview while swinging the pencil leg */}
              {sweepPreview && Math.abs(sweepPreview.sweepAngleDeg) >= 1 && (
                <g style={{ pointerEvents: 'none' }}>
                  {Math.abs(sweepPreview.sweepAngleDeg) >= 355 ? (
                    <circle
                      cx={sweepPreview.cx}
                      cy={sweepPreview.cy}
                      r={sweepPreview.radius}
                      fill="none"
                      stroke={activeColor}
                      strokeWidth={activeStrokeWidth}
                    />
                  ) : (
                    <path
                      d={describeSvgArc(
                        sweepPreview.cx,
                        sweepPreview.cy,
                        sweepPreview.radius,
                        sweepPreview.startAngleDeg,
                        sweepPreview.sweepAngleDeg,
                      )}
                      fill="none"
                      stroke={activeColor}
                      strokeWidth={activeStrokeWidth}
                      strokeLinecap="round"
                    />
                  )}
                  <g transform={`translate(${sweepPreview.cx}, ${sweepPreview.cy - sweepPreview.radius - 18})`}>
                    <rect x={-64} y={-11} width={128} height={22} rx={11} fill="#0f172a" />
                    <text y={3.5} textAnchor="middle" fontSize={10.5} fontWeight={700} fill="#ffffff">
                      {`r = ${formatCm(sweepPreview.radius)} · ${Math.round(Math.abs(sweepPreview.sweepAngleDeg))}°`}
                    </text>
                  </g>
                </g>
              )}

              <g transform={`translate(${compass.x}, ${compass.y})`}>
                {/* Faint guide circle showing compass reach */}
                <circle
                  cx={0}
                  cy={0}
                  r={R}
                  fill="rgba(37, 99, 235, 0.03)"
                  stroke="#3b82f6"
                  strokeOpacity={0.35}
                  strokeWidth={1.2}
                  strokeDasharray="6 5"
                  style={{ pointerEvents: 'none' }}
                />

                {/* Rotating 2-Leg Hinged Drafting Compass Assembly */}
                <g transform={`rotate(${compass.angleDeg})`} filter="url(#instShadow)">
                  {/* Adjustment crossbar screw between legs */}
                  <line
                    x1={crossLeftX}
                    y1={crossY}
                    x2={crossRightX}
                    y2={crossY}
                    stroke="#64748b"
                    strokeWidth={3.5}
                    strokeLinecap="round"
                  />
                  <rect
                    x={hingeX - 6}
                    y={crossY - 5}
                    width={12}
                    height={10}
                    rx={2}
                    fill="url(#brassJoint)"
                    stroke="#78350f"
                    strokeWidth={0.8}
                  />

                  {/* Left Leg: Needle Pivot Leg from hinge to (0, 0) */}
                  <polygon
                    points={`${hingeX - 7},${hingeY + 4} ${hingeX + 1},${hingeY + 6} 3,-14 -3,-14`}
                    fill="url(#metalLeg)"
                    stroke="#334155"
                    strokeWidth={1.1}
                    style={{ cursor: pinned ? 'default' : 'grab' }}
                    onPointerDown={(e) => startMove('compass', e)}
                  />
                  {/* Sharp Steel Needle Tip at (0,0) */}
                  <polygon
                    points="-2.5,-14 2.5,-14 0,0"
                    fill="#1e293b"
                    stroke="#0f172a"
                    strokeWidth={0.6}
                  />

                  {/* Right Leg: Pencil Leg from hinge to (R, 0) */}
                  <polygon
                    points={`${hingeX - 1},${hingeY + 6} ${hingeX + 7},${hingeY + 4} ${R + 3},-18 ${R - 4},-18`}
                    fill="url(#metalLeg)"
                    stroke="#334155"
                    strokeWidth={1.1}
                    style={{ cursor: 'ew-resize' }}
                    onPointerDown={(e) => startResize('compass', e)}
                  />
                  {/* Pencil clamp + graphite lead tip touching (R, 0) */}
                  <rect
                    x={R - 6}
                    y={-26}
                    width={12}
                    height={11}
                    rx={2}
                    fill="#1d4ed8"
                    stroke="#ffffff"
                    strokeWidth={0.9}
                  />
                  <polygon points={`${R - 3.5},-15 ${R + 3.5},-15 ${R},0`} fill="#f59e0b" stroke="#92400e" strokeWidth={0.7} />
                  <polygon points={`${R - 1.4},-5 ${R + 1.4},-5 ${R},0`} fill={activeColor} />

                  {/* Top Hinge Crown & Knurled Handle */}
                  <rect
                    x={hingeX - 4}
                    y={hingeY - 22}
                    width={8}
                    height={18}
                    rx={3}
                    fill="url(#metalLeg)"
                    stroke="#334155"
                    strokeWidth={1}
                    style={{ cursor: pinned ? 'default' : 'grab' }}
                    onPointerDown={(e) => startMove('compass', e)}
                  />
                  <circle
                    cx={hingeX}
                    cy={hingeY}
                    r={10}
                    fill="url(#brassJoint)"
                    stroke="#78350f"
                    strokeWidth={1.4}
                    style={{ cursor: pinned ? 'default' : 'grab' }}
                    onPointerDown={(e) => startMove('compass', e)}
                  />
                  <circle cx={hingeX} cy={hingeY} r={3.5} fill="#fef3c7" style={{ pointerEvents: 'none' }} />

                  {/* Live Radius Badge on crossbar */}
                  <g transform={`translate(${hingeX}, ${crossY - 16})`} style={{ pointerEvents: 'none' }}>
                    <rect x={-36} y={-9} width={72} height={17} rx={8.5} fill="rgba(15, 23, 42, 0.84)" />
                    <text y={3} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#f8fafc">
                      {`r = ${formatCm(R)}`}
                    </text>
                  </g>

                  {/* Interactive Swing-to-Draw Arc Handle right at Pencil Tip (R, 0) */}
                  <g
                    transform={`translate(${R}, 0)`}
                    style={{ cursor: 'grab' }}
                    onPointerDown={startCompassSweep}
                  >
                    <circle r={handleR * 1.1} fill="#10b981" fillOpacity={0.92} stroke="#ffffff" strokeWidth={2.2} />
                    <text y={3.5} textAnchor="middle" fontSize={11} fontWeight={800} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                      ✎
                    </text>
                  </g>

                  {/* Resize Radius Handle along Pencil Leg */}
                  <g
                    transform={`translate(${R + 24}, -20)`}
                    style={{ cursor: 'ew-resize' }}
                    onPointerDown={(e) => startResize('compass', e)}
                  >
                    <circle r={handleR * 0.88} fill="#2563eb" stroke="#ffffff" strokeWidth={2} />
                    <text y={3.5} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                      ↔
                    </text>
                  </g>
                </g>

                {/* Pivot Needle Center Target + Drag Hub (unrotated) */}
                <g
                  style={{ cursor: pinned ? 'default' : 'grab' }}
                  onPointerDown={(e) => startMove('compass', e)}
                >
                  <circle
                    cx={0}
                    cy={0}
                    r={handleR * 0.95}
                    fill={pinned ? '#dc2626' : '#0f172a'}
                    fillOpacity={0.85}
                    stroke="#ffffff"
                    strokeWidth={2}
                  />
                  <circle cx={0} cy={0} r={2.5} fill="#ffffff" style={{ pointerEvents: 'none' }} />
                </g>

                {/* Quick Controls Row below pivot: Pin/Lock + 1-Tap Full Circle */}
                <g transform={`translate(0, 26)`}>
                  <g
                    transform="translate(-40, 0)"
                    style={{ cursor: 'pointer' }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onUpdate('compass', { ...compass, pinned: !pinned });
                    }}
                  >
                    <rect
                      x={-34}
                      y={-11}
                      width={68}
                      height={22}
                      rx={11}
                      fill={pinned ? '#dc2626' : '#334155'}
                      stroke="#ffffff"
                      strokeWidth={1.2}
                    />
                    <text y={3.5} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#ffffff" style={{ userSelect: 'none' }}>
                      {pinned ? 'Pinned' : 'Pin Center'}
                    </text>
                  </g>
                  <g
                    transform="translate(40, 0)"
                    style={{ cursor: 'pointer' }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      onCompassDrawCircle(compass.x, compass.y, compass.size);
                    }}
                  >
                    <rect
                      x={-36}
                      y={-11}
                      width={72}
                      height={22}
                      rx={11}
                      fill="#2563eb"
                      stroke="#ffffff"
                      strokeWidth={1.2}
                    />
                    <text y={3.5} textAnchor="middle" fontSize={9.5} fontWeight={700} fill="#ffffff" style={{ userSelect: 'none' }}>
                      Full Circle
                    </text>
                  </g>
                </g>
              </g>
            </g>
          );
        })()}

        {/* 4. CRISP TRANSLUCENT SET SQUARE 45° */}
        {setSquare45.visible && (() => {
          const s = setSquare45.size;
          return (
            <g
              transform={`translate(${setSquare45.x}, ${setSquare45.y}) rotate(${setSquare45.angleDeg})`}
              style={{ pointerEvents: 'all' }}
              filter="url(#instShadow)"
            >
              <polygon
                points={`0,0 ${s},0 0,${-s}`}
                fill="url(#acrylicGreen)"
                stroke="#059669"
                strokeWidth={1.6}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => startMove('setSquare45', e)}
              />
              {/* Inner drafting cutout */}
              <polygon
                points={`${s * 0.16},${-s * 0.16} ${s * 0.66},${-s * 0.16} ${s * 0.16},${-s * 0.66}`}
                fill="rgba(255,255,255,0.62)"
                stroke="#10b981"
                strokeWidth={1}
                style={{ pointerEvents: 'none' }}
              />
              {/* cm ticks along horizontal & vertical legs */}
              {Array.from({ length: Math.floor(s / WORLD_UNITS_PER_CM) + 1 }).map((_, cm) => {
                const d = cm * WORLD_UNITS_PER_CM;
                return (
                  <g key={cm} style={{ pointerEvents: 'none' }}>
                    <line x1={d} y1={0} x2={d} y2={-9} stroke="#065f46" strokeWidth={1.1} />
                    <line x1={0} y1={-d} x2={9} y2={-d} stroke="#065f46" strokeWidth={1.1} />
                  </g>
                );
              })}
              <text x={14} y={-10} fontSize={10} fontWeight={700} fill="#065f46" style={{ pointerEvents: 'none' }}>
                90°
              </text>
              <text x={s - 34} y={-8} fontSize={10} fontWeight={700} fill="#065f46" style={{ pointerEvents: 'none' }}>
                45°
              </text>
              <text x={8} y={-s + 26} fontSize={10} fontWeight={700} fill="#065f46" style={{ pointerEvents: 'none' }}>
                45°
              </text>

              <g
                transform={`translate(0, ${-s - 18})`}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => startRotate('setSquare45', e)}
              >
                <circle r={handleR} fill="#059669" stroke="#ffffff" strokeWidth={2} />
                <text y={3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                  ↻
                </text>
              </g>
              <g
                transform={`translate(${s}, 0)`}
                style={{ cursor: 'ew-resize' }}
                onPointerDown={(e) => startResize('setSquare45', e)}
              >
                <circle r={handleR * 0.9} fill="#10b981" stroke="#ffffff" strokeWidth={2} />
                <text y={3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                  ↔
                </text>
              </g>
            </g>
          );
        })()}

        {/* 5. CRISP TRANSLUCENT SET SQUARE 30°–60° */}
        {setSquare3060.visible && (() => {
          const s = setSquare3060.size;
          const tall = s * Math.tan((60 * Math.PI) / 180) * 0.65;
          return (
            <g
              transform={`translate(${setSquare3060.x}, ${setSquare3060.y}) rotate(${setSquare3060.angleDeg})`}
              style={{ pointerEvents: 'all' }}
              filter="url(#instShadow)"
            >
              <polygon
                points={`0,0 ${s},0 0,${-tall}`}
                fill="url(#acrylicBlue)"
                stroke="#4f46e5"
                strokeWidth={1.6}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => startMove('setSquare3060', e)}
              />
              <polygon
                points={`${s * 0.16},${-tall * 0.14} ${s * 0.65},${-tall * 0.14} ${s * 0.16},${-tall * 0.66}`}
                fill="rgba(255,255,255,0.62)"
                stroke="#6366f1"
                strokeWidth={1}
                style={{ pointerEvents: 'none' }}
              />
              {Array.from({ length: Math.floor(s / WORLD_UNITS_PER_CM) + 1 }).map((_, cm) => {
                const d = cm * WORLD_UNITS_PER_CM;
                return <line key={cm} x1={d} y1={0} x2={d} y2={-9} stroke="#312e81" strokeWidth={1.1} style={{ pointerEvents: 'none' }} />;
              })}
              <text x={14} y={-10} fontSize={10} fontWeight={700} fill="#312e81" style={{ pointerEvents: 'none' }}>
                90°
              </text>
              <text x={s - 34} y={-8} fontSize={10} fontWeight={700} fill="#312e81" style={{ pointerEvents: 'none' }}>
                60°
              </text>
              <text x={8} y={-tall + 26} fontSize={10} fontWeight={700} fill="#312e81" style={{ pointerEvents: 'none' }}>
                30°
              </text>

              <g
                transform={`translate(0, ${-tall - 18})`}
                style={{ cursor: 'grab' }}
                onPointerDown={(e) => startRotate('setSquare3060', e)}
              >
                <circle r={handleR} fill="#4f46e5" stroke="#ffffff" strokeWidth={2} />
                <text y={3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                  ↻
                </text>
              </g>
              <g
                transform={`translate(${s}, 0)`}
                style={{ cursor: 'ew-resize' }}
                onPointerDown={(e) => startResize('setSquare3060', e)}
              >
                <circle r={handleR * 0.9} fill="#6366f1" stroke="#ffffff" strokeWidth={2} />
                <text y={3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill="#ffffff" style={{ pointerEvents: 'none' }}>
                  ↔
                </text>
              </g>
            </g>
          );
        })()}
      </g>
    </svg>
  );
}
