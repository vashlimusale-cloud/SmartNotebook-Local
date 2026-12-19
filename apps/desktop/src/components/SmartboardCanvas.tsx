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
import {
  Group,
  Image as KonvaImage,
  Layer,
  Line,
  Rect,
  Stage,
  Text,
  Transformer,
} from 'react-konva';
import type Konva from 'konva';
import {
  buildStrokeOutline,
  drawActiveStroke2D,
  drawRemoteCursor2D,
  extractCoalescedSamples,
  getImageBBox,
  getStrokeBBox,
  getTextBBox,
  getToolDefaultOpacity,
  getVisibleWorldRect,
  hitTestStroke,
  isDuplicateSample,
  screenToWorld,
  SpatialIndex,
  unionBBoxes,
  worldToScreen,
  zoomAroundScreenPoint,
  type ActiveStrokeRenderData,
  type ActiveTool,
  type AffineTransform,
  type CanvasBackground,
  type DrawingTool,
  type ImageObject,
  type InkPoint,
  type InkStyle,
  type LayerRecord,
  type PhoneFrame,
  type Point2D,
  type RemoteCursor,
  type StrokeRecord,
  type TextObject,
  type ViewportState,
} from '@smartnotebook/shared-protocol';
import { getHostHttpOrigin } from '../lib/hostClient';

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

const CanvasImageItem = memo(function CanvasImageItem({ image }: { image: ImageObject }) {
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const src = `${getHostHttpOrigin()}/api/assets/${image.notebookId}/${image.assetId}`;

  useEffect(() => {
    const el = new window.Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => setImgEl(el);
    el.src = src;
    return () => {
      el.onload = null;
    };
  }, [src]);

  if (!imgEl) {
    return (
      <Rect
        x={image.x}
        y={image.y}
        width={image.width}
        height={image.height}
        rotation={image.rotation}
        fill="#f1f5f9"
        stroke="#cbd5e1"
        strokeWidth={1}
        listening={false}
      />
    );
  }

  return (
    <KonvaImage
      image={imgEl}
      x={image.x}
      y={image.y}
      width={image.width}
      height={image.height}
      rotation={image.rotation}
      listening={false}
    />
  );
});

/**
 * Bright, crisp high-contrast paper & grid backgrounds (Phase 2 UX polish).
 */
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
        color: major ? '#b8c7d9' : '#d8e1ec',
        strokeWidth: (major ? 1.15 : 0.85) / viewport.zoom,
      });
    }
    lines.push({
      key: 'margin',
      points: [96, rect.y, 96, rect.y + rect.height],
      color: '#fb7185',
      strokeWidth: 1.3 / viewport.zoom,
    });
  } else if (background === 'graph') {
    for (let x = startX; x <= endX; x += step) {
      const major = Math.abs(x % (step * 4)) === 0;
      lines.push({
        key: `gx-${x}`,
        points: [x, rect.y, x, rect.y + rect.height],
        color: major ? '#b8cde2' : '#e2ebf4',
        strokeWidth: (major ? 1.1 : 0.75) / viewport.zoom,
      });
    }
    for (let y = startY; y <= endY; y += step) {
      const major = Math.abs(y % (step * 4)) === 0;
      lines.push({
        key: `gy-${y}`,
        points: [rect.x, y, rect.x + rect.width, y],
        color: major ? '#b8cde2' : '#e2ebf4',
        strokeWidth: (major ? 1.1 : 0.75) / viewport.zoom,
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
  setRemoteCursor: (cursor: RemoteCursor) => void;
  hideRemoteCursor: (sessionId: string) => void;
  clearAll: () => void;
}

export interface SmartboardCanvasProps {
  strokes: StrokeRecord[];
  texts: TextObject[];
  images: ImageObject[];
  layers: LayerRecord[];
  activeLayerId: string;
  background: CanvasBackground;
  viewport: ViewportState;
  onViewportChange: (vp: ViewportState) => void;
  activeTool: ActiveTool;
  inkStyle: InkStyle;
  color: string;
  size: number;
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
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
  onLocalEraseArea: (cx: number, cy: number, radius: number) => void;
  onTransformSelected: (ids: string[], tx: AffineTransform) => void;
  onRequestTextEdit: (existing: TextObject | null, worldX: number, worldY: number) => void;
}

export const SmartboardCanvas = forwardRef<ActiveInkHandle, SmartboardCanvasProps>(
  function SmartboardCanvas(
    {
      strokes,
      texts,
      images,
      layers,
      activeLayerId,
      background,
      viewport,
      onViewportChange,
      activeTool,
      inkStyle,
      color,
      size,
      selectedIds,
      onSelectionChange,
      phoneFrames,
      onActiveRenderTime,
      onLocalStrokeStart,
      onLocalStrokeAppend,
      onLocalStrokeCommit,
      onLocalErase,
      onLocalEraseArea,
      onTransformSelected,
      onRequestTextEdit,
    },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
    const selectionRectRef = useRef<Konva.Rect>(null);
    const transformerRef = useRef<Konva.Transformer>(null);

    const [dims, setDims] = useState({ width: window.innerWidth, height: window.innerHeight });

    const viewportRef = useRef(viewport);
    viewportRef.current = viewport;
    const dimsRef = useRef(dims);
    dimsRef.current = dims;
    const onActiveRenderTimeRef = useRef(onActiveRenderTime);
    onActiveRenderTimeRef.current = onActiveRenderTime;

    // Spatial index (rbush) kept synced whenever committed objects change
    const spatialIndex = useMemo(() => {
      const idx = new SpatialIndex();
      idx.rebuild(strokes, texts, images, layers[0]?.id ?? 'layer-notes');
      return idx;
    }, [strokes, texts, images, layers]);

    const sortedLayers = useMemo(() => [...layers].sort((a, b) => a.order - b.order), [layers]);
    const editableLayerIds = useMemo(
      () => new Set(layers.filter((l) => l.visible && !l.locked).map((l) => l.id)),
      [layers],
    );
    const isActiveLayerEditable = editableLayerIds.has(activeLayerId);

    const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
    const selectionBBox = useMemo(() => {
      if (selectedIds.length === 0) return null;
      const boxes = [];
      for (const s of strokes) {
        if (selectedSet.has(s.id)) boxes.push(getStrokeBBox(s));
      }
      for (const t of texts) {
        if (selectedSet.has(t.id)) boxes.push(getTextBBox(t));
      }
      for (const img of images) {
        if (selectedSet.has(img.id)) boxes.push(getImageBBox(img));
      }
      return unionBBoxes(boxes);
    }, [selectedIds, selectedSet, strokes, texts, images]);

    // Bind Konva Transformer to the selection bounding rect whenever selection changes
    useEffect(() => {
      const tr = transformerRef.current;
      const rectNode = selectionRectRef.current;
      if (!tr) return;
      if (activeTool === 'lasso' && rectNode && selectionBBox) {
        rectNode.position({ x: selectionBBox.minX, y: selectionBBox.minY });
        rectNode.size({
          width: Math.max(12, selectionBBox.maxX - selectionBBox.minX),
          height: Math.max(12, selectionBBox.maxY - selectionBBox.minY),
        });
        rectNode.scale({ x: 1, y: 1 });
        rectNode.rotation(0);
        tr.nodes([rectNode]);
        tr.getLayer()?.batchDraw();
      } else {
        tr.nodes([]);
        tr.getLayer()?.batchDraw();
      }
    }, [activeTool, selectionBBox, selectedIds]);

    const activeStrokesRef = useRef<Map<string, { data: ActiveStrokeRenderData; points: InkPoint[] }>>(
      new Map(),
    );
    const remoteCursorsRef = useRef<Map<string, RemoteCursor>>(new Map());
    const lassoPtsRef = useRef<Point2D[]>([]);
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
    const isLassoingRef = useRef(false);
    const lastAreaEraseMsRef = useRef(0);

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

      if (
        activeStrokesRef.current.size > 0 ||
        remoteCursorsRef.current.size > 0 ||
        lassoPtsRef.current.length > 1
      ) {
        ctx.save();
        ctx.translate(vp.x, vp.y);
        ctx.scale(vp.zoom, vp.zoom);
        for (const entry of activeStrokesRef.current.values()) {
          drawActiveStroke2D(ctx, { ...entry.data, points: entry.points });
        }
        if (lassoPtsRef.current.length > 1) {
          const pts = lassoPtsRef.current;
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i += 1) {
            ctx.lineTo(pts[i].x, pts[i].y);
          }
          ctx.closePath();
          ctx.fillStyle = 'rgba(37, 99, 235, 0.1)';
          ctx.fill();
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 1.6 / Math.max(0.25, vp.zoom);
          ctx.setLineDash([6 / Math.max(0.25, vp.zoom), 4 / Math.max(0.25, vp.zoom)]);
          ctx.stroke();
          ctx.restore();
        }
        for (const cursor of remoteCursorsRef.current.values()) {
          drawRemoteCursor2D(ctx, cursor, vp.zoom);
        }
        ctx.restore();
      }
      const elapsed = performance.now() - t0;
      if (activeStrokesRef.current.size > 0) {
        onActiveRenderTimeRef.current?.(elapsed);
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
            if (activeStrokesRef.current.delete(strokeId)) drawOverlayNow();
          });
        },
        clearStrokeNow(strokeId) {
          if (activeStrokesRef.current.delete(strokeId)) drawOverlayNow();
        },
        setRemoteCursor(cursor) {
          remoteCursorsRef.current.set(cursor.sessionId, cursor);
          scheduleOverlayDraw();
        },
        hideRemoteCursor(sessionId) {
          if (remoteCursorsRef.current.delete(sessionId)) scheduleOverlayDraw();
        },
        clearAll() {
          activeStrokesRef.current.clear();
          drawOverlayNow();
        },
      }),
      [drawOverlayNow, scheduleOverlayDraw],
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
        const radius = Math.max(14, size * 2) / viewportRef.current.zoom;
        if (activeTool === 'area-eraser') {
          const now = performance.now();
          if (now - lastAreaEraseMsRef.current < 24) return;
          lastAreaEraseMsRef.current = now;
          onLocalEraseArea(world.x, world.y, radius);
          return;
        }
        const hits: string[] = [];
        for (const s of strokes) {
          if (erasedThisDragRef.current.has(s.id)) continue;
          if (!editableLayerIds.has(s.layerId ?? layers[0]?.id ?? 'layer-notes')) continue;
          if (hitTestStroke(s, world.x, world.y, radius)) {
            erasedThisDragRef.current.add(s.id);
            hits.push(s.id);
          }
        }
        if (hits.length > 0) onLocalErase(hits);
      },
      [activeTool, size, strokes, editableLayerIds, layers, onLocalErase, onLocalEraseArea],
    );

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      // Let Konva Transformer handle drag/resize/rotate when interacting directly with selection box
      if (activeTool === 'lasso' && selectionBBox) {
        const rect = containerRef.current?.getBoundingClientRect();
        if (rect) {
          const w = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, viewport);
          const pad = 28 / viewport.zoom;
          if (
            w.x >= selectionBBox.minX - pad &&
            w.x <= selectionBBox.maxX + pad &&
            w.y >= selectionBBox.minY - pad &&
            w.y <= selectionBBox.maxY + pad
          ) {
            return;
          }
        }
      }

      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;

      if (activeTool === 'pan' || e.button === 1) {
        panStateRef.current = { startX: sx, startY: sy, vpX: viewport.x, vpY: viewport.y };
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }

      if (e.button !== 0 || activeTool === 'pointer') return;

      const world = screenToWorld(sx, sy, viewport);

      if (activeTool === 'text') {
        if (!isActiveLayerEditable) return;
        const hits = spatialIndex.queryPoint(world.x, world.y, 10 / viewport.zoom, editableLayerIds);
        const hitText = hits.find((h) => h.kind === 'text');
        const existing = hitText ? texts.find((t) => t.id === hitText.id) ?? null : null;
        onRequestTextEdit(existing, world.x, world.y);
        return;
      }

      if (activeTool === 'lasso') {
        isLassoingRef.current = true;
        lassoPtsRef.current = [{ x: world.x, y: world.y }];
        drawOverlayNow();
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }

      if (activeTool === 'eraser' || activeTool === 'area-eraser') {
        isErasingRef.current = true;
        erasedThisDragRef.current.clear();
        lastAreaEraseMsRef.current = 0;
        e.currentTarget.setPointerCapture(e.pointerId);
        eraseAtScreenPoint(sx, sy);
        return;
      }

      if (!isActiveLayerEditable) return;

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
          opacity: getToolDefaultOpacity(activeTool),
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
        onViewportChange({
          ...viewport,
          x: panStateRef.current.vpX + (sx - panStateRef.current.startX),
          y: panStateRef.current.vpY + (sy - panStateRef.current.startY),
        });
        return;
      }

      if (isLassoingRef.current) {
        const w = screenToWorld(sx, sy, viewportRef.current);
        lassoPtsRef.current.push(w);
        scheduleOverlayDraw();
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
      if (isLassoingRef.current) {
        isLassoingRef.current = false;
        const poly = lassoPtsRef.current;
        lassoPtsRef.current = [];
        drawOverlayNow();

        if (poly.length <= 4) {
          // Click selection via spatial index
          const p = poly[0];
          if (p) {
            const hits = spatialIndex.queryPoint(p.x, p.y, 10 / viewport.zoom, editableLayerIds);
            const hit = hits[hits.length - 1];
            if (hit) {
              if (e.shiftKey) {
                const next = selectedIds.includes(hit.id)
                  ? selectedIds.filter((id) => id !== hit.id)
                  : [...selectedIds, hit.id];
                onSelectionChange(next);
              } else {
                onSelectionChange([hit.id]);
              }
            } else if (!e.shiftKey) {
              onSelectionChange([]);
            }
          }
        } else {
          const hits = spatialIndex.queryLasso(poly, editableLayerIds);
          onSelectionChange(hits.map((h) => h.id));
        }
        return;
      }
      if (isErasingRef.current) {
        isErasingRef.current = false;
        erasedThisDragRef.current.clear();
        return;
      }
      const id = activeStrokeIdRef.current;
      if (!id) return;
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
        if (activeStrokesRef.current.delete(id)) drawOverlayNow();
      });
    };

    const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const w = screenToWorld(e.clientX - rect.left, e.clientY - rect.top, viewport);
      const hits = spatialIndex.queryPoint(w.x, w.y, 12 / viewport.zoom, editableLayerIds);
      const hitText = hits.find((h) => h.kind === 'text');
      if (hitText) {
        const existing = texts.find((t) => t.id === hitText.id);
        if (existing) onRequestTextEdit(existing, existing.x, existing.y);
      }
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

    const commitTransformerChange = () => {
      const node = selectionRectRef.current;
      if (!node || !selectionBBox || selectedIds.length === 0) return;
      const dx = node.x() - selectionBBox.minX;
      const dy = node.y() - selectionBBox.minY;
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();
      const rotationDeg = node.rotation();
      const tx: AffineTransform = {
        dx,
        dy,
        scaleX: Math.max(0.1, scaleX),
        scaleY: Math.max(0.1, scaleY),
        rotationDeg,
        anchorX: selectionBBox.minX,
        anchorY: selectionBBox.minY,
      };
      node.scale({ x: 1, y: 1 });
      node.rotation(0);
      if (
        Math.abs(dx) > 0.2 ||
        Math.abs(dy) > 0.2 ||
        Math.abs(scaleX - 1) > 0.01 ||
        Math.abs(scaleY - 1) > 0.01 ||
        Math.abs(rotationDeg) > 0.2
      ) {
        onTransformSelected(selectedIds, tx);
      }
    };

    // Screen position for floating selection action bar
    const selectionBarPos = useMemo(() => {
      if (!selectionBBox) return null;
      const screen = worldToScreen(
        (selectionBBox.minX + selectionBBox.maxX) * 0.5,
        selectionBBox.minY,
        viewport,
      );
      return { x: screen.x, y: Math.max(66, screen.y - 44) };
    }, [selectionBBox, viewport]);

    const cursorStyle =
      activeTool === 'pan'
        ? 'grab'
        : activeTool === 'eraser' || activeTool === 'area-eraser'
          ? 'cell'
          : activeTool === 'text'
            ? 'text'
            : activeTool === 'pointer' || activeTool === 'lasso'
              ? 'default'
              : 'crosshair';

    // Expose selection bar position through data attr? Better: rendered by parent? No, we can emit cleanly via CSS var or simply let parent render it with fixed bottom/top bar (or pass coords!).
    void selectionBarPos;

    const fallbackLayerId = layers[0]?.id ?? 'layer-notes';

    return (
      <div
        ref={containerRef}
        className="canvas-container"
        style={{ cursor: cursorStyle, touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onDoubleClick={handleDoubleClick}
        onWheel={handleWheel}
      >
        <Stage
          width={dims.width}
          height={dims.height}
          x={viewport.x}
          y={viewport.y}
          scaleX={viewport.zoom}
          scaleY={viewport.zoom}
        >
          <Layer listening={false}>
            <BackgroundGrid
              background={background}
              viewport={viewport}
              width={dims.width}
              height={dims.height}
            />
          </Layer>

          {/* Render visible layers in exact z-order: images below strokes & text per layer */}
          {sortedLayers.map((layer) => {
            if (!layer.visible) return null;
            const layerImages = images.filter((img) => img.layerId === layer.id);
            const layerStrokes = strokes.filter(
              (s) => (s.layerId ?? fallbackLayerId) === layer.id,
            );
            const layerTexts = texts.filter((t) => t.layerId === layer.id);
            return (
              <Layer key={layer.id} listening={false}>
                {layerImages.map((img) => (
                  <CanvasImageItem key={img.id} image={img} />
                ))}
                {layerStrokes.map((s) => (
                  <StrokeShape key={s.id} stroke={s} />
                ))}
                {layerTexts.map((t) => (
                  <Text
                    key={t.id}
                    x={t.x}
                    y={t.y}
                    width={t.width}
                    text={t.text}
                    fontSize={t.fontSize}
                    fill={t.color}
                    rotation={t.rotation}
                    fontFamily="'Segoe UI', system-ui, sans-serif"
                    lineHeight={1.32}
                    listening={false}
                  />
                ))}
              </Layer>
            );
          })}

          {/* Selection & Transform Layer (Konva Transformer: move, resize, rotate) */}
          <Layer>
            {activeTool === 'lasso' && selectionBBox && (
              <>
                <Rect
                  ref={selectionRectRef}
                  x={selectionBBox.minX}
                  y={selectionBBox.minY}
                  width={Math.max(12, selectionBBox.maxX - selectionBBox.minX)}
                  height={Math.max(12, selectionBBox.maxY - selectionBBox.minY)}
                  fill="rgba(37, 99, 235, 0.06)"
                  stroke="#2563eb"
                  strokeWidth={1.5 / viewport.zoom}
                  dash={[6 / viewport.zoom, 4 / viewport.zoom]}
                  draggable
                  onDragEnd={commitTransformerChange}
                  onTransformEnd={commitTransformerChange}
                />
                <Transformer
                  ref={transformerRef}
                  rotateEnabled
                  keepRatio={false}
                  borderStroke="#2563eb"
                  anchorStroke="#2563eb"
                  anchorFill="#ffffff"
                  anchorSize={9}
                />
              </>
            )}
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
                  fill="rgba(37, 99, 235, 0.02)"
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
