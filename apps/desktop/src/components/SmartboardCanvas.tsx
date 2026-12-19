import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Group, Layer, Line, Rect, Stage, Text } from 'react-konva';
import type Konva from 'konva';
import {
  buildStrokeOutline,
  getVisibleWorldRect,
  hitTestStroke,
  screenToWorld,
  zoomAroundScreenPoint,
  type ActiveTool,
  type CanvasBackground,
  type DrawingTool,
  type InkPoint,
  type PhoneFrame,
  type StrokeRecord,
  type ViewportState,
} from '@smartnotebook/shared-protocol';

interface StrokeShapeProps {
  stroke: StrokeRecord;
}

const StrokeShape = memo(function StrokeShape({ stroke }: StrokeShapeProps) {
  const points = useMemo(
    () => buildStrokeOutline(stroke.points, stroke.tool, stroke.size, stroke.committed),
    [stroke.points, stroke.tool, stroke.size, stroke.committed],
  );

  if (points.length < 4) return null;

  return (
    <Line
      points={points}
      fill={stroke.color}
      opacity={stroke.opacity}
      closed
      listening={false}
      perfectDrawEnabled={false}
      globalCompositeOperation={stroke.tool === 'highlighter' ? 'multiply' : 'source-over'}
    />
  );
});

interface BackgroundGridProps {
  background: CanvasBackground;
  viewport: ViewportState;
  width: number;
  height: number;
}

const BackgroundGrid = memo(function BackgroundGrid({
  background,
  viewport,
  width,
  height,
}: BackgroundGridProps) {
  if (background === 'plain') return null;

  const rect = getVisibleWorldRect(viewport, width, height);
  const step = 32;
  const startX = Math.floor(rect.x / step) * step;
  const endX = Math.ceil((rect.x + rect.width) / step) * step;
  const startY = Math.floor(rect.y / step) * step;
  const endY = Math.ceil((rect.y + rect.height) / step) * step;

  const lines: Array<{ key: string; points: number[]; color: string; strokeWidth: number }> = [];

  if (background === 'ruled') {
    for (let y = startY; y <= endY; y += step) {
      const major = Math.abs(y % (step * 4)) === 0;
      lines.push({
        key: `r-${y}`,
        points: [rect.x, y, rect.x + rect.width, y],
        color: major ? '#cbd5e1' : '#e2e8f0',
        strokeWidth: (major ? 1.2 : 1) / viewport.zoom,
      });
    }
    // Classic subtle notebook margin line at world x = 96
    lines.push({
      key: 'margin',
      points: [96, rect.y, 96, rect.y + rect.height],
      color: '#fda4af',
      strokeWidth: 1.25 / viewport.zoom,
    });
  } else if (background === 'graph') {
    for (let x = startX; x <= endX; x += step) {
      const major = Math.abs(x % (step * 4)) === 0;
      lines.push({
        key: `gx-${x}`,
        points: [x, rect.y, x, rect.y + rect.height],
        color: major ? '#cbd5e1' : '#e8edf3',
        strokeWidth: (major ? 1.15 : 0.8) / viewport.zoom,
      });
    }
    for (let y = startY; y <= endY; y += step) {
      const major = Math.abs(y % (step * 4)) === 0;
      lines.push({
        key: `gy-${y}`,
        points: [rect.x, y, rect.x + rect.width, y],
        color: major ? '#cbd5e1' : '#e8edf3',
        strokeWidth: (major ? 1.15 : 0.8) / viewport.zoom,
      });
    }
  }

  return (
    <Group listening={false}>
      {lines.map((l) => (
        <Line
          key={l.key}
          points={l.points}
          stroke={l.color}
          strokeWidth={l.strokeWidth}
          listening={false}
          perfectDrawEnabled={false}
        />
      ))}
    </Group>
  );
});

export interface SmartboardCanvasProps {
  strokes: StrokeRecord[];
  background: CanvasBackground;
  viewport: ViewportState;
  onViewportChange: (vp: ViewportState) => void;
  activeTool: ActiveTool;
  color: string;
  size: number;
  phoneFrames: PhoneFrame[];
  onLocalStrokeStart: (tool: DrawingTool, color: string, size: number, point: InkPoint) => string;
  onLocalStrokeAppend: (strokeId: string, points: InkPoint[]) => void;
  onLocalStrokeCommit: (strokeId: string, finalPoints: InkPoint[]) => void;
  onLocalErase: (strokeIds: string[]) => void;
}

export function SmartboardCanvas({
  strokes,
  background,
  viewport,
  onViewportChange,
  activeTool,
  color,
  size,
  phoneFrames,
  onLocalStrokeStart,
  onLocalStrokeAppend,
  onLocalStrokeCommit,
  onLocalErase,
}: SmartboardCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const [dims, setDims] = useState({ width: window.innerWidth, height: window.innerHeight });

  const activeStrokeIdRef = useRef<string | null>(null);
  const batchRef = useRef<InkPoint[]>([]);
  const flushTimerRef = useRef<number | null>(null);
  const panStateRef = useRef<{ startX: number; startY: number; vpX: number; vpY: number } | null>(
    null,
  );
  const erasedThisDragRef = useRef<Set<string>>(new Set());
  const isErasingRef = useRef(false);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      setDims({
        width: Math.max(1, Math.floor(entry.contentRect.width)),
        height: Math.max(1, Math.floor(entry.contentRect.height)),
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const flushBatch = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const id = activeStrokeIdRef.current;
    if (!id || batchRef.current.length === 0) return;
    const pts = batchRef.current;
    batchRef.current = [];
    onLocalStrokeAppend(id, pts);
  }, [onLocalStrokeAppend]);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return;
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      flushBatch();
    }, 16);
  }, [flushBatch]);

  const eraseAtScreenPoint = useCallback(
    (screenX: number, screenY: number) => {
      const world = screenToWorld(screenX, screenY, viewport);
      const radius = 16 / viewport.zoom;
      const hits: string[] = [];
      for (const s of strokes) {
        if (erasedThisDragRef.current.has(s.id)) continue;
        if (hitTestStroke(s, world.x, world.y, radius)) {
          erasedThisDragRef.current.add(s.id);
          hits.push(s.id);
        }
      }
      if (hits.length > 0) {
        onLocalErase(hits);
      }
    },
    [viewport, strokes, onLocalErase],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    // Middle-mouse button or Pan tool initiates canvas panning
    if (activeTool === 'pan' || e.button === 1) {
      panStateRef.current = { startX: sx, startY: sy, vpX: viewport.x, vpY: viewport.y };
      e.currentTarget.setPointerCapture(e.pointerId);
      return;
    }

    if (e.button !== 0) return;

    if (activeTool === 'eraser') {
      isErasingRef.current = true;
      erasedThisDragRef.current.clear();
      e.currentTarget.setPointerCapture(e.pointerId);
      eraseAtScreenPoint(sx, sy);
      return;
    }

    const world = screenToWorld(sx, sy, viewport);
    const point: InkPoint = {
      x: world.x,
      y: world.y,
      p: e.pressure > 0 ? Math.min(1, e.pressure) : 0.5,
      t: Date.now(),
    };
    const strokeId = onLocalStrokeStart(activeTool, color, size, point);
    activeStrokeIdRef.current = strokeId;
    batchRef.current = [];
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (panStateRef.current) {
      const dx = sx - panStateRef.current.startX;
      const dy = sy - panStateRef.current.startY;
      onViewportChange({
        ...viewport,
        x: panStateRef.current.vpX + dx,
        y: panStateRef.current.vpY + dy,
      });
      return;
    }

    if (isErasingRef.current) {
      eraseAtScreenPoint(sx, sy);
      return;
    }

    if (!activeStrokeIdRef.current) return;
    const native = e.nativeEvent;
    const coalesced =
      typeof native.getCoalescedEvents === 'function' ? native.getCoalescedEvents() : [native];
    for (const ev of coalesced) {
      const world = screenToWorld(ev.clientX - rect.left, ev.clientY - rect.top, viewport);
      batchRef.current.push({
        x: world.x,
        y: world.y,
        p: ev.pressure > 0 ? Math.min(1, ev.pressure) : 0.5,
        t: Date.now(),
      });
    }
    scheduleFlush();
  };

  const endPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (panStateRef.current) {
      panStateRef.current = null;
      return;
    }
    if (isErasingRef.current) {
      isErasingRef.current = false;
      erasedThisDragRef.current.clear();
      return;
    }
    const id = activeStrokeIdRef.current;
    if (!id) return;
    activeStrokeIdRef.current = null;
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const finalPts = batchRef.current;
    batchRef.current = [];
    onLocalStrokeCommit(id, finalPts);
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > 0) {
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      onViewportChange(zoomAroundScreenPoint(viewport, sx, sy, viewport.zoom * factor));
    }
  };

  const cursorStyle =
    activeTool === 'pan' ? 'grab' : activeTool === 'eraser' ? 'cell' : 'crosshair';

  return (
    <div
      ref={containerRef}
      className="canvas-container"
      style={{ cursor: cursorStyle, touchAction: 'none' }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endPointer}
      onPointerCancel={endPointer}
      onWheel={handleWheel}
    >
      <Stage
        ref={stageRef}
        width={dims.width}
        height={dims.height}
        x={viewport.x}
        y={viewport.y}
        scaleX={viewport.zoom}
        scaleY={viewport.zoom}
        listening={false}
      >
        <Layer listening={false}>
          <BackgroundGrid
            background={background}
            viewport={viewport}
            width={dims.width}
            height={dims.height}
          />
        </Layer>
        <Layer listening={false}>
          {strokes.map((stroke) => (
            <StrokeShape key={stroke.id} stroke={stroke} />
          ))}
        </Layer>
        <Layer listening={false}>
          {phoneFrames.map((frame) => (
            <Group key={frame.sessionId} listening={false}>
              <Rect
                x={frame.x}
                y={frame.y}
                width={frame.width}
                height={frame.height}
                stroke="#2563eb"
                strokeWidth={1.5 / viewport.zoom}
                dash={[8 / viewport.zoom, 6 / viewport.zoom]}
                fill="rgba(37, 99, 235, 0.03)"
                cornerRadius={6 / viewport.zoom}
              />
              <Text
                x={frame.x + 8 / viewport.zoom}
                y={frame.y - 20 / viewport.zoom}
                text={`📱 ${frame.deviceLabel}`}
                fontSize={12 / viewport.zoom}
                fill="#1d4ed8"
                fontStyle="bold"
              />
            </Group>
          ))}
        </Layer>
      </Stage>
    </div>
  );
}
