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
import { Group, Layer, Line, Rect, Stage, Text } from 'react-konva';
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
  type PhoneFrame,
  type StrokeRecord,
  type ViewportState,
} from '@smartnotebook/shared-protocol';

interface StrokeShapeProps {
  stroke: StrokeRecord;
}

const StrokeShape = memo(function StrokeShape({ stroke }: StrokeShapeProps) {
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

export interface ActiveInkHandle {
  startRemoteStroke: (strokeId: string, stroke: ActiveStrokeRenderData) => void;
  appendRemotePoints: (strokeId: string, points: readonly InkPoint[]) => void;
  removeStrokeDeferred: (strokeId: string) => void;
  clearStrokeNow: (strokeId: string) => void;
  clearAll: () => void;
}

export interface SmartboardCanvasProps {
  strokes: StrokeRecord[];
  background: CanvasBackground;
  viewport: ViewportState;
  onViewportChange: (vp: ViewportState) => void;
  activeTool: ActiveTool;
  inkStyle: InkStyle;
  color: string;
  size: number;
  phoneFrames: PhoneFrame[];
  onActiveRenderTime?: (ms: number) => void;
  onLocalStrokeStart: (
    tool: DrawingTool,
    style: InkStyle,
    color: string,
    size: number,
    point: InkPoint,
  ) => string;
  onLocalStrokeAppend: (strokeId: string, points: InkPoint[]) => void;
  onLocalStrokeCommit: (strokeId: string, finalPoints: InkPoint[]) => void;
  onLocalErase: (strokeIds: string[]) => void;
}

export const SmartboardCanvas = forwardRef<ActiveInkHandle, SmartboardCanvasProps>(
  function SmartboardCanvas(
    {
      strokes,
      background,
      viewport,
      onViewportChange,
      activeTool,
      inkStyle,
      color,
      size,
      phoneFrames,
      onActiveRenderTime,
      onLocalStrokeStart,
      onLocalStrokeAppend,
      onLocalStrokeCommit,
      onLocalErase,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
    const [dims, setDims] = useState({ width: window.innerWidth, height: window.innerHeight });

    const viewportRef = useRef(viewport);
    viewportRef.current = viewport;
    const dimsRef = useRef(dims);
    dimsRef.current = dims;
    const onActiveRenderTimeRef = useRef(onActiveRenderTime);
    onActiveRenderTimeRef.current = onActiveRenderTime;

    // Active strokes live strictly outside React state for zero-lag rendering.
    const activeStrokesRef = useRef<Map<string, { data: ActiveStrokeRenderData; points: InkPoint[] }>>(
      new Map(),
    );
    const overlayRafRef = useRef<number | null>(null);

    const activeStrokeIdRef = useRef<string | null>(null);
    const lastSampleRef = useRef<{ x: number; y: number; t: number } | null>(null);
    const batchRef = useRef<InkPoint[]>([]);
    const flushRafRef = useRef<number | null>(null);
    const panStateRef = useRef<{ startX: number; startY: number; vpX: number; vpY: number } | null>(
      null,
    );
    const erasedThisDragRef = useRef<Set<string>>(new Set());
    const isErasingRef = useRef(false);

    const drawOverlayNow = useCallback(() => {
      overlayRafRef.current = null;
      const canvas = overlayCanvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const t0 = performance.now();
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
      const elapsed = performance.now() - t0;
      onActiveRenderTimeRef.current?.(elapsed);
    }, []);

    const scheduleOverlayDraw = useCallback(() => {
      if (overlayRafRef.current !== null) return;
      overlayRafRef.current = requestAnimationFrame(drawOverlayNow);
    }, [drawOverlayNow]);

    useImperativeHandle(
      ref,
      () => ({
        startRemoteStroke(strokeId, stroke) {
          const pts = stroke.points.map((p) => ({ ...p }));
          activeStrokesRef.current.set(strokeId, {
            data: stroke,
            points: pts,
          });
          // Draw immediately so remote stroke appears without waiting for an extra frame
          drawOverlayNow();
        },
        appendRemotePoints(strokeId, points) {
          const entry = activeStrokesRef.current.get(strokeId);
          if (!entry) return;
          for (const pt of points) {
            entry.points.push(pt);
          }
          drawOverlayNow();
        },
        removeStrokeDeferred(strokeId) {
          // Wait one animation frame after React/Konva commits the stroke to avoid blank flicker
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

    // Keep overlay canvas DPR-sized and aligned with viewport pan/zoom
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

    const flushBatch = useCallback(() => {
      flushRafRef.current = null;
      const id = activeStrokeIdRef.current;
      if (!id || batchRef.current.length === 0) return;
      const pts = batchRef.current;
      batchRef.current = [];
      onLocalStrokeAppend(id, pts);
    }, [onLocalStrokeAppend]);

    const scheduleFlush = useCallback(() => {
      if (flushRafRef.current !== null) return;
      flushRafRef.current = requestAnimationFrame(flushBatch);
    }, [flushBatch]);

    const eraseAtScreenPoint = useCallback(
      (screenX: number, screenY: number) => {
        const world = screenToWorld(screenX, screenY, viewportRef.current);
        const radius = 16 / viewportRef.current.zoom;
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
      [strokes, onLocalErase],
    );

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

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
      lastSampleRef.current = { x: sx, y: sy, t: e.timeStamp };
      const strokeId = onLocalStrokeStart(activeTool, inkStyle, color, size, point);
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
      scheduleOverlayDraw();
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

      const strokeId = activeStrokeIdRef.current;
      if (!strokeId) return;
      const entry = activeStrokesRef.current.get(strokeId);
      const samples = extractCoalescedSamples(e.nativeEvent);
      for (const ev of samples) {
        const ex = ev.clientX - rect.left;
        const ey = ev.clientY - rect.top;
        const cur = { x: ex, y: ey, t: ev.timeStamp };
        if (isDuplicateSample(lastSampleRef.current, cur)) continue;
        lastSampleRef.current = cur;

        const world = screenToWorld(ex, ey, viewportRef.current);
        const pt: InkPoint = {
          x: world.x,
          y: world.y,
          p: ev.pressure > 0 ? Math.min(1, ev.pressure) : 0.5,
          t: Date.now(),
        };
        entry?.points.push(pt);
        batchRef.current.push(pt);
      }
      scheduleOverlayDraw();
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
      // Capture exact final pointerup position so corners/tails aren't clipped
      const rect = containerRef.current?.getBoundingClientRect();
      if (rect) {
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const cur = { x: sx, y: sy, t: e.timeStamp };
        if (!isDuplicateSample(lastSampleRef.current, cur)) {
          const world = screenToWorld(sx, sy, viewportRef.current);
          const pt: InkPoint = {
            x: world.x,
            y: world.y,
            p: e.pressure > 0 ? Math.min(1, e.pressure) : 0.5,
            t: Date.now(),
          };
          activeStrokesRef.current.get(id)?.points.push(pt);
          batchRef.current.push(pt);
        }
      }
      activeStrokeIdRef.current = null;
      lastSampleRef.current = null;
      if (flushRafRef.current !== null) {
        cancelAnimationFrame(flushRafRef.current);
        flushRafRef.current = null;
      }
      const finalPts = batchRef.current;
      batchRef.current = [];
      onLocalStrokeCommit(id, finalPts);
      requestAnimationFrame(() => {
        if (activeStrokesRef.current.delete(id)) {
          drawOverlayNow();
        }
      });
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
        <canvas
          ref={overlayCanvasRef}
          className="active-ink-overlay"
          style={{ width: dims.width, height: dims.height }}
        />
      </div>
    );
  },
);
