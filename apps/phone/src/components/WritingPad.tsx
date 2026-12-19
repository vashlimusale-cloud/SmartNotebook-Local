import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Group, Layer, Line, Stage } from 'react-konva';
import {
  buildStrokeOutline,
  drawActiveStroke2D,
  extractCoalescedSamples,
  getVisibleWorldRect,
  hitTestStroke,
  isDuplicateSample,
  screenToWorld,
  zoomAroundScreenPoint,
  type ActiveStrokeRenderData,
  type ActiveTool,
  type CanvasBackground,
  type DrawingTool,
  type InkPoint,
  type InkStyle,
  type StrokeRecord,
  type ViewportState,
} from '@smartnotebook/shared-protocol';

const StrokeShape = memo(function StrokeShape({ stroke }: { stroke: StrokeRecord }) {
  const points = useMemo(
    () =>
      buildStrokeOutline(
        stroke.points,
        stroke.tool,
        stroke.size,
        stroke.committed,
        stroke.style ?? 'crisp',
      ),
    [stroke.points, stroke.tool, stroke.size, stroke.committed, stroke.style],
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

export interface PadActiveInkHandle {
  startRemoteStroke: (strokeId: string, stroke: ActiveStrokeRenderData) => void;
  appendRemotePoints: (strokeId: string, points: readonly InkPoint[]) => void;
  removeStrokeDeferred: (strokeId: string) => void;
  clearStrokeNow: (strokeId: string) => void;
  clearAll: () => void;
}

export interface WritingPadProps {
  strokes: StrokeRecord[];
  background: CanvasBackground;
  viewport: ViewportState;
  onViewportChange: (vp: ViewportState) => void;
  onVisibleRectChange: (rect: { x: number; y: number; width: number; height: number }) => void;
  activeTool: ActiveTool;
  inkStyle: InkStyle;
  color: string;
  size: number;
  onStrokeStart: (
    tool: DrawingTool,
    style: InkStyle,
    color: string,
    size: number,
    point: InkPoint,
  ) => string;
  onStrokeAppend: (strokeId: string, points: InkPoint[]) => void;
  onStrokeCommit: (strokeId: string, finalPoints: InkPoint[]) => void;
  onErase: (strokeIds: string[]) => void;
}

interface PointerPos {
  x: number;
  y: number;
}

export const WritingPad = forwardRef<PadActiveInkHandle, WritingPadProps>(function WritingPad(
  {
    strokes,
    background,
    viewport,
    onViewportChange,
    onVisibleRectChange,
    activeTool,
    inkStyle,
    color,
    size,
    onStrokeStart,
    onStrokeAppend,
    onStrokeCommit,
    onErase,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const [dims, setDims] = useState({ width: window.innerWidth, height: window.innerHeight - 64 });

  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const dimsRef = useRef(dims);
  dimsRef.current = dims;

  // All active strokes render on dedicated 2D overlay canvas — zero React/Konva overhead per point
  const activeStrokesRef = useRef<Map<string, { data: ActiveStrokeRenderData; points: InkPoint[] }>>(
    new Map(),
  );
  const overlayRafRef = useRef<number | null>(null);

  const pointersRef = useRef<Map<number, PointerPos>>(new Map());
  const pinchRef = useRef<{
    dist: number;
    midX: number;
    midY: number;
    vp: ViewportState;
  } | null>(null);
  const activeStrokeIdRef = useRef<string | null>(null);
  const drawingPointerIdRef = useRef<number | null>(null);
  const lastSampleRef = useRef<{ x: number; y: number; t: number } | null>(null);
  const batchRef = useRef<InkPoint[]>([]);
  const flushRafRef = useRef<number | null>(null);
  const lastFlushMsRef = useRef<number>(0);
  const flushFallbackTimerRef = useRef<number | null>(null);
  const panStartRef = useRef<{ sx: number; sy: number; vpX: number; vpY: number } | null>(null);
  const erasedRef = useRef<Set<string>>(new Set());
  const isErasingRef = useRef(false);

  const drawOverlayNow = useCallback(() => {
    overlayRafRef.current = null;
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const { width, height } = dimsRef.current;
    const vp = viewportRef.current;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (activeStrokesRef.current.size > 0) {
      ctx.save();
      ctx.translate(vp.x, vp.y);
      ctx.scale(vp.zoom, vp.zoom);
      for (const entry of activeStrokesRef.current.values()) {
        drawActiveStroke2D(ctx, { ...entry.data, points: entry.points });
      }
      ctx.restore();
    }
  }, []);

  const scheduleOverlayDraw = useCallback(() => {
    if (overlayRafRef.current !== null) return;
    overlayRafRef.current = requestAnimationFrame(drawOverlayNow);
  }, [drawOverlayNow]);

  useImperativeHandle(
    ref,
    () => ({
      startRemoteStroke(strokeId, stroke) {
        activeStrokesRef.current.set(strokeId, {
          data: stroke,
          points: stroke.points.map((p) => ({ ...p })),
        });
        drawOverlayNow();
      },
      appendRemotePoints(strokeId, points) {
        const entry = activeStrokesRef.current.get(strokeId);
        if (!entry) return;
        for (const pt of points) entry.points.push(pt);
        drawOverlayNow();
      },
      removeStrokeDeferred(strokeId) {
        requestAnimationFrame(() => {
          if (activeStrokesRef.current.delete(strokeId)) {
            drawOverlayNow();
          }
        });
      },
      clearStrokeNow(strokeId) {
        if (activeStrokesRef.current.delete(strokeId)) {
          drawOverlayNow();
        }
      },
      clearAll() {
        if (activeStrokesRef.current.size > 0) {
          activeStrokesRef.current.clear();
          drawOverlayNow();
        }
      },
    }),
    [drawOverlayNow],
  );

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
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.max(1, Math.floor(dims.width * dpr));
    const targetH = Math.max(1, Math.floor(dims.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    drawOverlayNow();
  }, [dims, viewport, drawOverlayNow]);

  useEffect(() => {
    onVisibleRectChange(getVisibleWorldRect(viewport, dims.width, dims.height));
  }, [viewport, dims.width, dims.height, onVisibleRectChange]);

  const flushBatch = useCallback(() => {
    if (flushRafRef.current !== null) {
      cancelAnimationFrame(flushRafRef.current);
      flushRafRef.current = null;
    }
    if (flushFallbackTimerRef.current !== null) {
      window.clearTimeout(flushFallbackTimerRef.current);
      flushFallbackTimerRef.current = null;
    }
    const id = activeStrokeIdRef.current;
    if (!id || batchRef.current.length === 0) return;
    const pts = batchRef.current;
    batchRef.current = [];
    lastFlushMsRef.current = performance.now();
    onStrokeAppend(id, pts);
  }, [onStrokeAppend]);

  const scheduleFlush = useCallback(() => {
    const now = performance.now();
    // Immediate send if >= 8ms elapsed since last flush for crisp low-latency ink
    if (now - lastFlushMsRef.current >= 8) {
      flushBatch();
      return;
    }
    if (flushRafRef.current === null) {
      flushRafRef.current = requestAnimationFrame(flushBatch);
    }
    if (flushFallbackTimerRef.current === null) {
      flushFallbackTimerRef.current = window.setTimeout(flushBatch, 10);
    }
  }, [flushBatch]);

  const captureDrawingEvent = useCallback(
    (nativeEvent: PointerEvent) => {
      const strokeId = activeStrokeIdRef.current;
      if (!strokeId || drawingPointerIdRef.current !== nativeEvent.pointerId) return;
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const entry = activeStrokesRef.current.get(strokeId);
      const samples = extractCoalescedSamples(nativeEvent);
      let added = false;

      for (const ev of samples) {
        const sx = ev.clientX - rect.left;
        const sy = ev.clientY - rect.top;
        const cur = { x: sx, y: sy, t: ev.timeStamp };
        // Only suppress exact duplicate (same coords + same timestamp); NEVER drop small moves/corners
        if (isDuplicateSample(lastSampleRef.current, cur)) continue;
        lastSampleRef.current = cur;

        const world = screenToWorld(sx, sy, viewportRef.current);
        const pt: InkPoint = {
          x: world.x,
          y: world.y,
          p: ev.pressure > 0 ? Math.min(1, ev.pressure) : 0.5,
          t: Date.now(),
        };
        entry?.points.push(pt);
        batchRef.current.push(pt);
        added = true;
      }

      if (added) {
        scheduleOverlayDraw();
        scheduleFlush();
      }
    },
    [scheduleOverlayDraw, scheduleFlush],
  );

  // Listen to pointerrawupdate when supported by Android Chrome for earliest hardware sample arrival
  useEffect(() => {
    const el = containerRef.current;
    if (!el || !('onpointerrawupdate' in el)) return;
    const onRaw = (ev: Event) => {
      captureDrawingEvent(ev as PointerEvent);
    };
    el.addEventListener('pointerrawupdate', onRaw, { passive: true });
    return () => {
      el.removeEventListener('pointerrawupdate', onRaw);
    };
  }, [captureDrawingEvent]);

  const cancelActiveStroke = useCallback(() => {
    if (flushRafRef.current !== null) {
      cancelAnimationFrame(flushRafRef.current);
      flushRafRef.current = null;
    }
    if (flushFallbackTimerRef.current !== null) {
      window.clearTimeout(flushFallbackTimerRef.current);
      flushFallbackTimerRef.current = null;
    }
    const id = activeStrokeIdRef.current;
    if (id) {
      // Commit whatever points were captured before a two-finger pinch started (no silent loss)
      const finalPts = batchRef.current;
      batchRef.current = [];
      activeStrokeIdRef.current = null;
      drawingPointerIdRef.current = null;
      lastSampleRef.current = null;
      onStrokeCommit(id, finalPts);
      requestAnimationFrame(() => {
        if (activeStrokesRef.current.delete(id)) {
          drawOverlayNow();
        }
      });
    }
  }, [onStrokeCommit, drawOverlayNow]);

  const eraseAt = useCallback(
    (sx: number, sy: number) => {
      const world = screenToWorld(sx, sy, viewportRef.current);
      const radius = 18 / viewportRef.current.zoom;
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
    [strokes, onErase],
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
    lastSampleRef.current = { x: sx, y: sy, t: e.timeStamp };
    lastFlushMsRef.current = performance.now();
    const strokeId = onStrokeStart(activeTool, inkStyle, color, size, point);
    activeStrokeIdRef.current = strokeId;
    batchRef.current = [];
    activeStrokesRef.current.set(strokeId, {
      data: {
        tool: activeTool,
        style: inkStyle,
        color,
        size,
        opacity: activeTool === 'highlighter' ? 0.36 : 1,
        points: [point],
      },
      points: [point],
    });
    drawOverlayNow();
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

    captureDrawingEvent(e.nativeEvent);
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
      // Capture final pointerup point so sharp stroke tails/corners aren't clipped
      captureDrawingEvent(e.nativeEvent);

      if (flushRafRef.current !== null) {
        cancelAnimationFrame(flushRafRef.current);
        flushRafRef.current = null;
      }
      if (flushFallbackTimerRef.current !== null) {
        window.clearTimeout(flushFallbackTimerRef.current);
        flushFallbackTimerRef.current = null;
      }
      const id = activeStrokeIdRef.current;
      const finalPts = batchRef.current;
      activeStrokeIdRef.current = null;
      drawingPointerIdRef.current = null;
      lastSampleRef.current = null;
      batchRef.current = [];
      onStrokeCommit(id, finalPts);
      requestAnimationFrame(() => {
        if (activeStrokesRef.current.delete(id)) {
          drawOverlayNow();
        }
      });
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
      <canvas
        ref={overlayCanvasRef}
        className="pad-active-overlay"
        style={{ width: dims.width, height: dims.height }}
      />
    </div>
  );
});
