import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Group, Layer, Line, Stage } from 'react-konva';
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
  type StrokeRecord,
  type ViewportState,
} from '@smartnotebook/shared-protocol';

const StrokeShape = memo(function StrokeShape({ stroke }: { stroke: StrokeRecord }) {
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

const BackgroundGrid = memo(function BackgroundGrid({
  background,
  viewport,
  width,
  height,
}: {
  background: CanvasBackground;
  viewport: ViewportState;
  width: number;
  height: number;
}) {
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
    lines.push({
      key: 'margin',
      points: [96, rect.y, 96, rect.y + rect.height],
      color: '#fda4af',
      strokeWidth: 1.25 / viewport.zoom,
    });
  } else {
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

export interface WritingPadProps {
  strokes: StrokeRecord[];
  background: CanvasBackground;
  viewport: ViewportState;
  onViewportChange: (vp: ViewportState) => void;
  onVisibleRectChange: (rect: { x: number; y: number; width: number; height: number }) => void;
  activeTool: ActiveTool;
  color: string;
  size: number;
  onStrokeStart: (tool: DrawingTool, color: string, size: number, point: InkPoint) => string;
  onStrokeAppend: (strokeId: string, points: InkPoint[]) => void;
  onStrokeCommit: (strokeId: string, finalPoints: InkPoint[]) => void;
  onErase: (strokeIds: string[]) => void;
}

interface PointerPos {
  x: number;
  y: number;
}

export function WritingPad({
  strokes,
  background,
  viewport,
  onViewportChange,
  onVisibleRectChange,
  activeTool,
  color,
  size,
  onStrokeStart,
  onStrokeAppend,
  onStrokeCommit,
  onErase,
}: WritingPadProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [dims, setDims] = useState({ width: window.innerWidth, height: window.innerHeight - 64 });

  const pointersRef = useRef<Map<number, PointerPos>>(new Map());
  const pinchRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    vp: ViewportState;
  } | null>(null);
  const activeStrokeIdRef = useRef<string | null>(null);
  const drawingPointerIdRef = useRef<number | null>(null);
  const batchRef = useRef<InkPoint[]>([]);
  const flushTimerRef = useRef<number | null>(null);
  const panStartRef = useRef<{ sx: number; sy: number; vpX: number; vpY: number } | null>(null);
  const erasedRef = useRef<Set<string>>(new Set());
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

  useEffect(() => {
    onVisibleRectChange(getVisibleWorldRect(viewport, dims.width, dims.height));
  }, [viewport, dims.width, dims.height, onVisibleRectChange]);

  const flushBatch = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const id = activeStrokeIdRef.current;
    if (!id || batchRef.current.length === 0) return;
    const pts = batchRef.current;
    batchRef.current = [];
    onStrokeAppend(id, pts);
  }, [onStrokeAppend]);

  const scheduleFlush = useCallback(() => {
    if (flushTimerRef.current !== null) return;
    // Short 12ms batch window for smooth low-latency LAN streaming
    flushTimerRef.current = window.setTimeout(() => {
      flushTimerRef.current = null;
      flushBatch();
    }, 12);
  }, [flushBatch]);

  const cancelActiveStroke = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    const id = activeStrokeIdRef.current;
    if (id) {
      // Commit whatever points were captured before a two-finger pinch started (no silent loss)
      const finalPts = batchRef.current;
      batchRef.current = [];
      activeStrokeIdRef.current = null;
      drawingPointerIdRef.current = null;
      onStrokeCommit(id, finalPts);
    }
  }, [onStrokeCommit]);

  const eraseAt = useCallback(
    (sx: number, sy: number) => {
      const world = screenToWorld(sx, sy, viewport);
      const radius = 18 / viewport.zoom;
      const hits: string[] = [];
      for (const s of strokes) {
        if (erasedRef.current.has(s.id)) continue;
        if (hitTestStroke(s, world.x, world.y, radius)) {
          erasedRef.current.add(s.id);
          hits.push(s.id);
        }
      }
      if (hits.length > 0) onErase(hits);
    },
    [viewport, strokes, onErase],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    pointersRef.current.set(e.pointerId, { x: sx, y: sy });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }

    // Two-finger pinch/pan gesture takes priority smoothly
    if (pointersRef.current.size === 2) {
      cancelActiveStroke();
      isErasingRef.current = false;
      panStartRef.current = null;
      const pts = Array.from(pointersRef.current.values());
      pinchRef.current = {
        dist: Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1,
        midX: (pts[0].x + pts[1].x) / 2,
        midY: (pts[0].y + pts[1].y) / 2,
        vp: { ...viewport },
      };
      return;
    }

    if (pointersRef.current.size > 2) return;

    if (activeTool === 'pan') {
      panStartRef.current = { sx, sy, vpX: viewport.x, vpY: viewport.y };
      return;
    }

    if (activeTool === 'eraser') {
      isErasingRef.current = true;
      erasedRef.current.clear();
      eraseAt(sx, sy);
      return;
    }

    drawingPointerIdRef.current = e.pointerId;
    const world = screenToWorld(sx, sy, viewport);
    const point: InkPoint = {
      x: world.x,
      y: world.y,
      p: e.pressure > 0 ? Math.min(1, e.pressure) : 0.5,
      t: Date.now(),
    };
    activeStrokeIdRef.current = onStrokeStart(activeTool, color, size, point);
    batchRef.current = [];
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;

    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: sx, y: sy });
    }

    if (pinchRef.current && pointersRef.current.size >= 2) {
      const pts = Array.from(pointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const scaleRatio = dist / pinchRef.current.dist;
      const zoomed = zoomAroundScreenPoint(
        pinchRef.current.vp,
        pinchRef.current.midX,
        pinchRef.current.midY,
        pinchRef.current.vp.zoom * scaleRatio,
      );
      onViewportChange({
        x: zoomed.x + (midX - pinchRef.current.midX),
        y: zoomed.y + (midY - pinchRef.current.midY),
        zoom: zoomed.zoom,
      });
      return;
    }

    if (panStartRef.current) {
      onViewportChange({
        ...viewport,
        x: panStartRef.current.vpX + (sx - panStartRef.current.sx),
        y: panStartRef.current.vpY + (sy - panStartRef.current.sy),
      });
      return;
    }

    if (isErasingRef.current) {
      eraseAt(sx, sy);
      return;
    }

    if (activeStrokeIdRef.current && drawingPointerIdRef.current === e.pointerId) {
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
    }
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    if (pointersRef.current.size < 2) {
      pinchRef.current = null;
    }

    if (panStartRef.current && pointersRef.current.size === 0) {
      panStartRef.current = null;
    }

    if (isErasingRef.current && pointersRef.current.size === 0) {
      isErasingRef.current = false;
      erasedRef.current.clear();
    }

    if (activeStrokeIdRef.current && drawingPointerIdRef.current === e.pointerId) {
      if (flushTimerRef.current !== null) {
        window.clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      const id = activeStrokeIdRef.current;
      const finalPts = batchRef.current;
      activeStrokeIdRef.current = null;
      drawingPointerIdRef.current = null;
      batchRef.current = [];
      onStrokeCommit(id, finalPts);
    }
  };

  return (
    <div
      ref={containerRef}
      className="pad-stage"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerEnd}
      onPointerCancel={handlePointerEnd}
    >
      <Stage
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
          {strokes.map((s) => (
            <StrokeShape key={s.id} stroke={s} />
          ))}
        </Layer>
      </Stage>
    </div>
  );
}
