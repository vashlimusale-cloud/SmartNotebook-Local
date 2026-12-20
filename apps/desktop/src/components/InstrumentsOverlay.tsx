import { useRef } from 'react';
import {
  snapAngleDeg,
  type InstrumentId,
  type InstrumentsState,
  type InstrumentTransform,
  type SnappingSettings,
  type ViewportState,
} from '@smartnotebook/shared-protocol';

interface InstrumentsOverlayProps {
  instruments: InstrumentsState;
  viewport: ViewportState;
  snapping: SnappingSettings;
  onUpdate: (id: InstrumentId, next: InstrumentTransform) => void;
  onCompassDrawCircle: (cx: number, cy: number, radius: number) => void;
}

type DragMode =
  | { kind: 'move'; id: InstrumentId; startX: number; startY: number; origX: number; origY: number }
  | { kind: 'rotate'; id: InstrumentId; cx: number; cy: number; startAngle: number; origAngle: number }
  | { kind: 'resize'; id: InstrumentId; cx: number; cy: number };

export function InstrumentsOverlay({
  instruments,
  viewport,
  snapping,
  onUpdate,
  onCompassDrawCircle,
}: InstrumentsOverlayProps) {
  const dragRef = useRef<DragMode | null>(null);

  const clientToWorld = (clientX: number, clientY: number) => ({
    x: (clientX - viewport.x) / viewport.zoom,
    y: (clientY - viewport.y) / viewport.zoom,
  });

  const startMove = (id: InstrumentId, e: React.PointerEvent) => {
    e.stopPropagation();
    const w = clientToWorld(e.clientX, e.clientY);
    const inst = instruments[id];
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

  const handlePointerMove = (e: React.PointerEvent) => {
    const drag = dragRef.current;
    if (!drag) return;
    e.stopPropagation();
    const w = clientToWorld(e.clientX, e.clientY);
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
        angleDeg: snapAngleDeg(rawDeg, snapping),
      });
    } else if (drag.kind === 'resize') {
      const dist = Math.max(40, Math.min(900, Math.hypot(w.x - drag.cx, w.y - drag.cy)));
      onUpdate(drag.id, {
        ...cur,
        size: dist,
      });
    }
  };

  const endDrag = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    e.stopPropagation();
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
  const r45Ticks = Array.from({ length: Math.floor(ruler.size / 10) + 1 }, (_, i) => i * 10);
  const proTicks = Array.from({ length: 37 }, (_, i) => i * 5); // 0..180 step 5°

  return (
    <svg
      className="instruments-svg"
      onPointerMove={handlePointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})`}>
        {/* RULER */}
        {ruler.visible && (
          <g transform={`translate(${ruler.x} ${ruler.y}) rotate(${ruler.angleDeg})`}>
            <rect
              x={0}
              y={-26}
              width={ruler.size}
              height={52}
              rx={4}
              fill="rgba(224, 242, 254, 0.58)"
              stroke="#0284c7"
              strokeWidth={1.6}
              className="inst-handle"
              onPointerDown={(e) => startMove('ruler', e)}
            />
            {r45Ticks.map((x) => {
              const isMajor = x % 50 === 0;
              return (
                <g key={x} pointerEvents="none">
                  <line
                    x1={x}
                    y1={-26}
                    x2={x}
                    y2={isMajor ? -10 : -18}
                    stroke="#0369a1"
                    strokeWidth={isMajor ? 1.4 : 0.8}
                  />
                  {isMajor && x > 0 && x < ruler.size - 10 && (
                    <text x={x} y={2} textAnchor="middle" fontSize={10} fill="#0c4a6e" fontWeight="600">
                      {x / 50}
                    </text>
                  )}
                </g>
              );
            })}
            <text
              x={14}
              y={17}
              fontSize={10}
              fill="#0369a1"
              fontWeight="700"
              pointerEvents="none"
            >
              {Math.round(ruler.angleDeg)}° · {Math.round(ruler.size)}u
            </text>
            {/* Rotate knob */}
            <circle
              cx={ruler.size}
              cy={0}
              r={10}
              fill="#f59e0b"
              stroke="#fff"
              strokeWidth={2}
              className="inst-knob"
              onPointerDown={(e) => startRotate('ruler', e)}
            />
            {/* Resize length knob */}
            <circle
              cx={ruler.size - 24}
              cy={18}
              r={7}
              fill="#0284c7"
              stroke="#fff"
              strokeWidth={1.5}
              className="inst-knob"
              onPointerDown={(e) => startResize('ruler', e)}
            />
          </g>
        )}

        {/* PROTRACTOR */}
        {protractor.visible && (
          <g transform={`translate(${protractor.x} ${protractor.y}) rotate(${protractor.angleDeg})`}>
            <path
              d={`M ${-protractor.size} 0 A ${protractor.size} ${protractor.size} 0 0 1 ${protractor.size} 0 Z`}
              fill="rgba(254, 249, 195, 0.52)"
              stroke="#ca8a04"
              strokeWidth={1.6}
              className="inst-handle"
              onPointerDown={(e) => startMove('protractor', e)}
            />
            <line
              x1={-protractor.size}
              y1={0}
              x2={protractor.size}
              y2={0}
              stroke="#a16207"
              strokeWidth={1.5}
              pointerEvents="none"
            />
            <circle cx={0} cy={0} r={4} fill="#854d0e" pointerEvents="none" />
            {proTicks.map((deg) => {
              const rad = (-deg * Math.PI) / 180;
              const isMajor = deg % 30 === 0;
              const isMid = deg % 15 === 0;
              const rOut = protractor.size;
              const rIn = rOut - (isMajor ? 16 : isMid ? 11 : 6);
              return (
                <g key={deg} pointerEvents="none">
                  <line
                    x1={Math.cos(rad) * rIn}
                    y1={Math.sin(rad) * rIn}
                    x2={Math.cos(rad) * rOut}
                    y2={Math.sin(rad) * rOut}
                    stroke="#854d0e"
                    strokeWidth={isMajor ? 1.4 : 0.8}
                  />
                  {isMajor && (
                    <text
                      x={Math.cos(rad) * (rOut - 28)}
                      y={Math.sin(rad) * (rOut - 28) + 4}
                      textAnchor="middle"
                      fontSize={9}
                      fill="#713f12"
                      fontWeight="700"
                    >
                      {deg}°
                    </text>
                  )}
                </g>
              );
            })}
            <circle
              cx={protractor.size}
              cy={0}
              r={9}
              fill="#f59e0b"
              stroke="#fff"
              strokeWidth={2}
              className="inst-knob"
              onPointerDown={(e) => startRotate('protractor', e)}
            />
          </g>
        )}

        {/* COMPASS */}
        {compass.visible && (
          <g transform={`translate(${compass.x} ${compass.y})`}>
            <circle
              cx={0}
              cy={0}
              r={compass.size}
              fill="none"
              stroke="#7c3aed"
              strokeWidth={1.6}
              strokeDasharray="6 5"
              pointerEvents="none"
            />
            <line
              x1={0}
              y1={0}
              x2={Math.cos((compass.angleDeg * Math.PI) / 180) * compass.size}
              y2={Math.sin((compass.angleDeg * Math.PI) / 180) * compass.size}
              stroke="#6d28d9"
              strokeWidth={2}
              pointerEvents="none"
            />
            {/* Pivot anchor handle */}
            <circle
              cx={0}
              cy={0}
              r={10}
              fill="#7c3aed"
              stroke="#fff"
              strokeWidth={2}
              className="inst-handle"
              onPointerDown={(e) => startMove('compass', e)}
            />
            {/* Pencil radius handle */}
            <circle
              cx={Math.cos((compass.angleDeg * Math.PI) / 180) * compass.size}
              cy={Math.sin((compass.angleDeg * Math.PI) / 180) * compass.size}
              r={9}
              fill="#ec4899"
              stroke="#fff"
              strokeWidth={2}
              className="inst-knob"
              onPointerDown={(e) => startResize('compass', e)}
            />
            {/* One-click Draw Exact Circle button */}
            <g
              transform="translate(0, -28)"
              className="inst-knob"
              onPointerDown={(e) => {
                e.stopPropagation();
                onCompassDrawCircle(compass.x, compass.y, compass.size);
              }}
            >
              <rect x={-48} y={-12} width={96} height={22} rx={11} fill="#6d28d9" />
              <text x={0} y={3} textAnchor="middle" fontSize={10} fill="#fff" fontWeight="700">
                Draw r={Math.round(compass.size)}
              </text>
            </g>
          </g>
        )}

        {/* SET SQUARE 45° */}
        {setSquare45.visible && (
          <g transform={`translate(${setSquare45.x} ${setSquare45.y}) rotate(${setSquare45.angleDeg})`}>
            <polygon
              points={`0,0 ${setSquare45.size},0 0,${-setSquare45.size}`}
              fill="rgba(220, 252, 231, 0.52)"
              stroke="#16a34a"
              strokeWidth={1.6}
              className="inst-handle"
              onPointerDown={(e) => startMove('setSquare45', e)}
            />
            <text
              x={setSquare45.size * 0.24}
              y={-setSquare45.size * 0.16}
              fontSize={12}
              fill="#15803d"
              fontWeight="700"
              pointerEvents="none"
            >
              45°-45°-90°
            </text>
            <circle
              cx={setSquare45.size}
              cy={0}
              r={9}
              fill="#f59e0b"
              stroke="#fff"
              strokeWidth={2}
              className="inst-knob"
              onPointerDown={(e) => startRotate('setSquare45', e)}
            />
          </g>
        )}

        {/* SET SQUARE 30-60° */}
        {setSquare3060.visible && (() => {
          const tall = setSquare3060.size * Math.tan((60 * Math.PI) / 180) * 0.65;
          return (
            <g
              transform={`translate(${setSquare3060.x} ${setSquare3060.y}) rotate(${setSquare3060.angleDeg})`}
            >
              <polygon
                points={`0,0 ${setSquare3060.size},0 0,${-tall}`}
                fill="rgba(254, 226, 226, 0.48)"
                stroke="#dc2626"
                strokeWidth={1.6}
                className="inst-handle"
                onPointerDown={(e) => startMove('setSquare3060', e)}
              />
              <text
                x={setSquare3060.size * 0.2}
                y={-tall * 0.18}
                fontSize={12}
                fill="#b91c1c"
                fontWeight="700"
                pointerEvents="none"
              >
                30°-60°-90°
              </text>
              <circle
                cx={setSquare3060.size}
                cy={0}
                r={9}
                fill="#f59e0b"
                stroke="#fff"
                strokeWidth={2}
                className="inst-knob"
                onPointerDown={(e) => startRotate('setSquare3060', e)}
              />
            </g>
          );
        })()}
      </g>
    </svg>
  );
}
