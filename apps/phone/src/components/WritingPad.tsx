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
import { Arc, Ellipse, Group, Image as KonvaImage, Label, Layer, Line, Rect, Stage, Tag, Text } from 'react-konva';
import {
  buildSquareBounds,
  buildStrokeOutline,
  buildTriangleVertices,
  createOperationId,
  drawActiveStroke2D,
  drawRemoteCursor2D,
  extractCoalescedSamples,
  formatShapeMeasurement,
  getArrowHeadPoints,
  getImageBBox,
  getShapeBBox,
  getStrokeBBox,
  getTextBBox,
  getToolDefaultOpacity,
  getVisibleWorldRect,
  hitTestShape,
  hitTestStroke,
  isDuplicateSample,
  screenToWorld,
  snapLineEndpoint,
  snapPointToGrid,
  snapPointToInstruments,
  SpatialIndex,
  unionBBoxes,
  zoomAroundScreenPoint,
  type ActiveStrokeRenderData,
  type ActiveTool,
  type AffineTransform,
  type CanvasBackground,
  type DrawingTool,
  type FrameObject,
  type ImageObject,
  type InkPoint,
  type InkStyle,
  type InstrumentsState,
  type LayerRecord,
  type Point2D,
  type RemoteCursor,
  type ShapeObject,
  type SnapGuide,
  type SnappingSettings,
  type StrokeRecord,
  type TextObject,
  type ViewportState,
} from '@smartnotebook/shared-protocol';
import { FocusMaskOverlayLayer, FramesUnderlayLayer } from './FramesLayer';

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

const GeometricShapeItem = memo(function GeometricShapeItem({ shape }: { shape: ShapeObject }) {
  const measurement = shape.showMeasurements ? formatShapeMeasurement(shape) : null;
  const renderLabel = () =>
    measurement ? (
      <Label x={measurement.anchorX} y={measurement.anchorY} listening={false}>
        <Tag
          fill="rgba(15, 23, 42, 0.84)"
          cornerRadius={6}
          pointerDirection="down"
          pointerWidth={6}
          pointerHeight={4}
        />
        <Text
          text={measurement.label}
          fontSize={11}
          fontStyle="600"
          fill="#f8fafc"
          padding={5}
          listening={false}
        />
      </Label>
    ) : null;

  let body: React.ReactNode;
  if (shape.shapeType === 'line' && shape.vertices && shape.vertices.length >= 2) {
    body = (
      <Line
        points={shape.vertices.flatMap((v) => [v.x, v.y])}
        stroke={shape.color}
        strokeWidth={shape.strokeWidth}
        opacity={shape.opacity ?? 1}
        lineCap="round"
        lineJoin="round"
        listening={false}
      />
    );
  } else if (shape.shapeType === 'arrow' && shape.vertices && shape.vertices.length >= 2) {
    const [a, b] = shape.vertices;
    const head = getArrowHeadPoints(a.x, a.y, b.x, b.y, shape.strokeWidth);
    body = (
      <Group listening={false}>
        <Line
          points={[a.x, a.y, b.x, b.y]}
          stroke={shape.color}
          strokeWidth={shape.strokeWidth}
          opacity={shape.opacity ?? 1}
          lineCap="round"
          lineJoin="round"
          listening={false}
        />
        <Line
          points={[head.left.x, head.left.y, b.x, b.y, head.right.x, head.right.y]}
          stroke={shape.color}
          strokeWidth={shape.strokeWidth}
          opacity={shape.opacity ?? 1}
          lineCap="round"
          lineJoin="round"
          listening={false}
        />
      </Group>
    );
  } else if (
    (shape.shapeType === 'polygon' || shape.shapeType === 'triangle') &&
    shape.vertices &&
    shape.vertices.length >= 3
  ) {
    body = (
      <Line
        points={shape.vertices.flatMap((v) => [v.x, v.y])}
        closed
        stroke={shape.color}
        strokeWidth={shape.strokeWidth}
        fill={shape.fillColor ?? undefined}
        opacity={shape.opacity ?? 1}
        lineCap="round"
        lineJoin="round"
        listening={false}
      />
    );
  } else if (shape.shapeType === 'arc') {
    const r = Math.max(1, Math.max(shape.width, shape.height) * 0.5);
    const startDeg = shape.startAngleDeg ?? 0;
    const endDeg = shape.endAngleDeg ?? 90;
    const sweep = endDeg - startDeg;
    const angle = Math.abs(sweep);
    const rot = sweep >= 0 ? startDeg : endDeg;
    body = (
      <Arc
        x={shape.x + shape.width * 0.5}
        y={shape.y + shape.height * 0.5}
        innerRadius={r}
        outerRadius={r}
        angle={Math.min(359.9, Math.max(1, angle))}
        rotation={rot + (shape.rotation ?? 0)}
        stroke={shape.color}
        strokeWidth={shape.strokeWidth}
        opacity={shape.opacity ?? 1}
        lineCap="round"
        listening={false}
      />
    );
  } else if (shape.shapeType === 'circle' || shape.shapeType === 'ellipse') {
    const rx = Math.max(1, shape.width * 0.5);
    const ry = Math.max(1, shape.height * 0.5);
    body = (
      <Ellipse
        x={shape.x + rx}
        y={shape.y + ry}
        radiusX={rx}
        radiusY={ry}
        rotation={shape.rotation ?? 0}
        stroke={shape.color}
        strokeWidth={shape.strokeWidth}
        fill={shape.fillColor ?? undefined}
        opacity={shape.opacity ?? 1}
        listening={false}
      />
    );
  } else {
    body = (
      <Rect
        x={shape.x}
        y={shape.y}
        width={Math.max(1, shape.width)}
        height={Math.max(1, shape.height)}
        rotation={shape.rotation ?? 0}
        stroke={shape.color}
        strokeWidth={shape.strokeWidth}
        fill={shape.fillColor ?? undefined}
        opacity={shape.opacity ?? 1}
        listening={false}
      />
    );
  }

  return (
    <Group listening={false}>
      {body}
      {renderLabel()}
    </Group>
  );
});

const PadImageItem = memo(function PadImageItem({ image }: { image: ImageObject }) {
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const src = `/api/assets/${image.notebookId}/${image.assetId}`;

  useEffect(() => {
    const el = new window.Image();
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
  } else {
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

export interface PadActiveInkHandle {
  startRemoteStroke: (strokeId: string, stroke: ActiveStrokeRenderData) => void;
  appendRemotePoints: (strokeId: string, points: readonly InkPoint[]) => void;
  removeStrokeDeferred: (strokeId: string) => void;
  clearStrokeNow: (strokeId: string) => void;
  clearAll: () => void;
}

export interface WritingPadProps {
  strokes: StrokeRecord[];
  texts: TextObject[];
  images: ImageObject[];
  shapes: ShapeObject[];
  frames?: FrameObject[];
  activeFrameId?: string | null;
  focusMaskEnabled?: boolean;
  layers: LayerRecord[];
  activeLayerId: string;
  background: CanvasBackground;
  viewport: ViewportState;
  onViewportChange: (vp: ViewportState) => void;
  onVisibleRectChange: (rect: { x: number; y: number; width: number; height: number }) => void;
  activeTool: ActiveTool;
  inkStyle: InkStyle;
  color: string;
  size: number;
  selectedIds: string[];
  onSelectionChange: (ids: string[]) => void;
  instruments: InstrumentsState;
  snapping: SnappingSettings;
  doubleTapPanEnabled: boolean;
  fullBoardView?: boolean;
  onDoubleTapToggleTool: () => void;
  onStrokeStart: (
    tool: DrawingTool,
    style: InkStyle,
    color: string,
    size: number,
    point: InkPoint,
  ) => string;
  onStrokeAppend: (strokeId: string, points: InkPoint[]) => void;
  onStrokeCommit: (strokeId: string, finalPoints: InkPoint[], allPoints: InkPoint[]) => void;
  onShapeCreate: (shape: ShapeObject) => void;
  onErase: (strokeIds: string[], shapeIds?: string[]) => void;
  onCanvasInteract?: () => void;
  overlayChildren?: React.ReactNode;
  onEraseArea: (cx: number, cy: number, radius: number) => void;
  onTransformSelected: (ids: string[], tx: AffineTransform) => void;
  onRequestTextAt: (worldX: number, worldY: number) => void;
  onCursorMove: (x: number, y: number, tool: ActiveTool, color: string, size: number) => void;
  onCursorHide: () => void;
}

interface PointerPos {
  x: number;
  y: number;
}

export const WritingPad = forwardRef<PadActiveInkHandle, WritingPadProps>(function WritingPad(
  {
    strokes,
    texts,
    images,
    shapes,
    frames = [],
    activeFrameId = null,
    focusMaskEnabled = false,
    layers,
    activeLayerId,
    background,
    viewport,
    onViewportChange,
    onVisibleRectChange,
    activeTool,
    inkStyle,
    color,
    size,
    selectedIds,
    onSelectionChange,
    instruments,
    snapping,
    doubleTapPanEnabled,
    fullBoardView = false,
    onDoubleTapToggleTool,
    onStrokeStart,
    onStrokeAppend,
    onStrokeCommit,
    onShapeCreate,
    onErase,
    onCanvasInteract,
    overlayChildren,
    onEraseArea,
    onTransformSelected,
    onRequestTextAt,
    onCursorMove,
    onCursorHide,
  },
  ref,
) {
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);
  const [dims, setDims] = useState({ width: window.innerWidth, height: window.innerHeight - 96 });

  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const dimsRef = useRef(dims);
  dimsRef.current = dims;
  const instrumentsRef = useRef(instruments);
  instrumentsRef.current = instruments;
  const snappingRef = useRef(snapping);
  snappingRef.current = snapping;

  const spatialIndex = useMemo(() => {
    const idx = new SpatialIndex();
    idx.rebuild(strokes, texts, images, layers[0]?.id ?? 'layer-notes', shapes);
    return idx;
  }, [strokes, texts, images, shapes, layers]);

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
    for (const sh of shapes) {
      if (selectedSet.has(sh.id)) boxes.push(getShapeBBox(sh));
    }
    return unionBBoxes(boxes);
  }, [selectedIds, selectedSet, strokes, texts, images, shapes]);

  const activeStrokesRef = useRef<Map<string, { data: ActiveStrokeRenderData; points: InkPoint[] }>>(
    new Map(),
  );
  const localPointerRef = useRef<RemoteCursor | null>(null);
  const lassoPtsRef = useRef<Point2D[]>([]);
  const shapeDraftRef = useRef<{ tool: ActiveTool; start: Point2D; end: Point2D } | null>(null);
  const polygonVertsRef = useRef<Point2D[]>([]);
  const activeSnapGuideRef = useRef<SnapGuide | null>(null);

  const buildDraftShape = useCallback(
    (tool: ActiveTool, start: Point2D, end: Point2D, showMeasurements?: boolean): ShapeObject | null => {
      const now = Date.now();
      if (tool === 'shape-line' || tool === 'shape-arrow') {
        return {
          id: createOperationId(),
          kind: 'shape',
          shapeType: tool === 'shape-arrow' ? 'arrow' : 'line',
          x: Math.min(start.x, end.x),
          y: Math.min(start.y, end.y),
          width: Math.abs(end.x - start.x),
          height: Math.abs(end.y - start.y),
          vertices: [start, end],
          color,
          strokeWidth: size,
          fillColor: null,
          opacity: 1,
          rotation: 0,
          showMeasurements,
          layerId: activeLayerId,
          createdAtMs: now,
        };
      }
      if (tool === 'shape-square') {
        const b = buildSquareBounds(start.x, start.y, end.x, end.y);
        return {
          id: createOperationId(),
          kind: 'shape',
          shapeType: 'square',
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          color,
          strokeWidth: size,
          fillColor: null,
          opacity: 1,
          rotation: 0,
          showMeasurements,
          layerId: activeLayerId,
          createdAtMs: now,
        };
      }
      if (tool === 'shape-rect') {
        return {
          id: createOperationId(),
          kind: 'shape',
          shapeType: 'rectangle',
          x: Math.min(start.x, end.x),
          y: Math.min(start.y, end.y),
          width: Math.abs(end.x - start.x),
          height: Math.abs(end.y - start.y),
          color,
          strokeWidth: size,
          fillColor: null,
          opacity: 1,
          rotation: 0,
          showMeasurements,
          layerId: activeLayerId,
          createdAtMs: now,
        };
      }
      if (tool === 'shape-triangle') {
        const verts = buildTriangleVertices(start.x, start.y, end.x, end.y);
        return {
          id: createOperationId(),
          kind: 'shape',
          shapeType: 'triangle',
          x: Math.min(start.x, end.x),
          y: Math.min(start.y, end.y),
          width: Math.abs(end.x - start.x),
          height: Math.abs(end.y - start.y),
          vertices: verts,
          color,
          strokeWidth: size,
          fillColor: null,
          opacity: 1,
          rotation: 0,
          showMeasurements,
          layerId: activeLayerId,
          createdAtMs: now,
        };
      }
      if (tool === 'shape-circle') {
        const r = Math.hypot(end.x - start.x, end.y - start.y);
        return {
          id: createOperationId(),
          kind: 'shape',
          shapeType: 'circle',
          x: start.x - r,
          y: start.y - r,
          width: r * 2,
          height: r * 2,
          color,
          strokeWidth: size,
          fillColor: null,
          opacity: 1,
          rotation: 0,
          showMeasurements,
          layerId: activeLayerId,
          createdAtMs: now,
        };
      }
      if (tool === 'shape-ellipse') {
        return {
          id: createOperationId(),
          kind: 'shape',
          shapeType: 'ellipse',
          x: Math.min(start.x, end.x),
          y: Math.min(start.y, end.y),
          width: Math.abs(end.x - start.x),
          height: Math.abs(end.y - start.y),
          color,
          strokeWidth: size,
          fillColor: null,
          opacity: 1,
          rotation: 0,
          showMeasurements,
          layerId: activeLayerId,
          createdAtMs: now,
        };
      }
      return null;
    },
    [color, size, activeLayerId],
  );
  const dragSelRef = useRef<{ startWorldX: number; startWorldY: number; dx: number; dy: number } | null>(
    null,
  );
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null);
  const overlayRafRef = useRef<number | null>(null);

  const pointersRef = useRef<Map<number, PointerPos>>(new Map());
  const pinchRef = useRef<{ dist: number; midX: number; midY: number; vp: ViewportState } | null>(
    null,
  );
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
  const isPointingRef = useRef(false);
  const isLassoingRef = useRef(false);
  const lastAreaEraseMsRef = useRef(0);

  const pendingCursorRef = useRef<{
    x: number;
    y: number;
    tool: ActiveTool;
    color: string;
    size: number;
  } | null>(null);
  const cursorRafRef = useRef<number | null>(null);

  const emitCursorThrottled = useCallback(
    (x: number, y: number, tool: ActiveTool, curColor: string, curSize: number) => {
      pendingCursorRef.current = { x, y, tool, color: curColor, size: curSize };
      if (cursorRafRef.current !== null) return;
      cursorRafRef.current = requestAnimationFrame(() => {
        cursorRafRef.current = null;
        const c = pendingCursorRef.current;
        if (c) onCursorMove(c.x, c.y, c.tool, c.color, c.size);
      });
    },
    [onCursorMove],
  );

  const drawOverlayNow = useCallback(() => {
    overlayRafRef.current = null;
    const canvas = overlayCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Cap backing-store DPR in lightweight pad mode so Android Chrome "Desktop site" never spikes latency
    const dpr = fullBoardView
      ? window.devicePixelRatio || 1
      : Math.min(window.devicePixelRatio || 1, 1.75);
    const { width, height } = dimsRef.current;
    const vp = viewportRef.current;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    if (
      activeStrokesRef.current.size > 0 ||
      localPointerRef.current ||
      lassoPtsRef.current.length > 1 ||
      shapeDraftRef.current ||
      polygonVertsRef.current.length > 0 ||
      activeSnapGuideRef.current ||
      (activeTool === 'lasso' && selectionBBox)
    ) {
      ctx.save();
      ctx.translate(vp.x, vp.y);
      ctx.scale(vp.zoom, vp.zoom);
      for (const entry of activeStrokesRef.current.values()) {
        drawActiveStroke2D(ctx, { ...entry.data, points: entry.points });
      }
      const drawPill = (px: number, py: number, text: string, bg = 'rgba(15, 23, 42, 0.88)') => {
        const sc = 1 / Math.max(0.35, vp.zoom);
        ctx.save();
        ctx.translate(px, py);
        ctx.scale(sc, sc);
        ctx.font = '600 11px Inter, system-ui, sans-serif';
        const m = ctx.measureText(text);
        const w = m.width + 16;
        const h = 22;
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.roundRect(-w * 0.5, -h * 0.5, w, h, 11);
        ctx.fill();
        ctx.fillStyle = '#f8fafc';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, 0, 0.5);
        ctx.restore();
      };

      if (activeSnapGuideRef.current) {
        const g = activeSnapGuideRef.current;
        ctx.save();
        ctx.strokeStyle = 'rgba(37, 99, 235, 0.72)';
        ctx.lineWidth = 2 / Math.max(0.25, vp.zoom);
        ctx.setLineDash([6 / Math.max(0.25, vp.zoom), 4 / Math.max(0.25, vp.zoom)]);
        ctx.beginPath();
        if (g.kind === 'line' && g.x2 !== undefined && g.y2 !== undefined) {
          ctx.moveTo(g.x1, g.y1);
          ctx.lineTo(g.x2, g.y2);
        } else if (g.kind === 'circle' && g.radius) {
          ctx.arc(g.x1, g.y1, g.radius, 0, Math.PI * 2);
        }
        ctx.stroke();
        if (g.label) {
          const lx = g.kind === 'line' && g.x2 !== undefined ? (g.x1 + g.x2) * 0.5 : g.x1;
          const ly =
            g.kind === 'line' && g.y2 !== undefined
              ? (g.y1 + g.y2) * 0.5 - 14 / Math.max(0.35, vp.zoom)
              : g.y1 - (g.radius ?? 0) - 16 / Math.max(0.35, vp.zoom);
          drawPill(lx, ly, g.label, 'rgba(37, 99, 235, 0.92)');
        }
        ctx.restore();
      }

      if (shapeDraftRef.current) {
        const { tool, start, end } = shapeDraftRef.current;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = size;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.setLineDash([6 / vp.zoom, 4 / vp.zoom]);
        ctx.beginPath();
        if (tool === 'shape-line') {
          ctx.moveTo(start.x, start.y);
          ctx.lineTo(end.x, end.y);
        } else if (tool === 'shape-arrow') {
          ctx.moveTo(start.x, start.y);
          ctx.lineTo(end.x, end.y);
          const head = getArrowHeadPoints(start.x, start.y, end.x, end.y, size);
          ctx.moveTo(head.left.x, head.left.y);
          ctx.lineTo(end.x, end.y);
          ctx.lineTo(head.right.x, head.right.y);
        } else if (tool === 'shape-square') {
          const b = buildSquareBounds(start.x, start.y, end.x, end.y);
          ctx.rect(b.x, b.y, b.width, b.height);
        } else if (tool === 'shape-rect') {
          ctx.rect(Math.min(start.x, end.x), Math.min(start.y, end.y), Math.abs(end.x - start.x), Math.abs(end.y - start.y));
        } else if (tool === 'shape-triangle') {
          const verts = buildTriangleVertices(start.x, start.y, end.x, end.y);
          ctx.moveTo(verts[0].x, verts[0].y);
          ctx.lineTo(verts[1].x, verts[1].y);
          ctx.lineTo(verts[2].x, verts[2].y);
          ctx.closePath();
        } else if (tool === 'shape-circle') {
          ctx.arc(start.x, start.y, Math.max(1, Math.hypot(end.x - start.x, end.y - start.y)), 0, Math.PI * 2);
        } else if (tool === 'shape-ellipse') {
          ctx.ellipse((start.x + end.x) * 0.5, (start.y + end.y) * 0.5, Math.max(1, Math.abs(end.x - start.x) * 0.5), Math.max(1, Math.abs(end.y - start.y) * 0.5), 0, 0, Math.PI * 2);
        }
        ctx.stroke();
        ctx.restore();

        if (Math.hypot(end.x - start.x, end.y - start.y) >= 6) {
          const previewShape = buildDraftShape(tool, start, end);
          if (previewShape) {
            const m = formatShapeMeasurement(previewShape);
            drawPill(m.anchorX, m.anchorY, m.label);
          }
        }
      }

      if (polygonVertsRef.current.length > 0) {
        const pts = polygonVertsRef.current;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = size;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.stroke();
        for (let i = 0; i < pts.length; i += 1) {
          const v = pts[i];
          ctx.beginPath();
          ctx.arc(v.x, v.y, (i === 0 ? 6 : 4) / Math.max(0.25, vp.zoom), 0, Math.PI * 2);
          ctx.fillStyle = i === 0 ? '#10b981' : '#2563eb';
          ctx.fill();
        }
        ctx.restore();
      }
      if (activeTool === 'lasso' && selectionBBox) {
        const dx = dragSelRef.current?.dx ?? 0;
        const dy = dragSelRef.current?.dy ?? 0;
        ctx.save();
        ctx.strokeStyle = '#2563eb';
        ctx.fillStyle = 'rgba(37, 99, 235, 0.08)';
        ctx.lineWidth = 1.6 / vp.zoom;
        ctx.setLineDash([6 / vp.zoom, 4 / vp.zoom]);
        ctx.fillRect(
          selectionBBox.minX + dx,
          selectionBBox.minY + dy,
          selectionBBox.maxX - selectionBBox.minX,
          selectionBBox.maxY - selectionBBox.minY,
        );
        ctx.strokeRect(
          selectionBBox.minX + dx,
          selectionBBox.minY + dy,
          selectionBBox.maxX - selectionBBox.minX,
          selectionBBox.maxY - selectionBBox.minY,
        );
        ctx.restore();
      }
      if (lassoPtsRef.current.length > 1) {
        const pts = lassoPtsRef.current;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.closePath();
        ctx.fillStyle = 'rgba(37, 99, 235, 0.1)';
        ctx.fill();
        ctx.strokeStyle = '#2563eb';
        ctx.lineWidth = 1.6 / vp.zoom;
        ctx.setLineDash([6 / vp.zoom, 4 / vp.zoom]);
        ctx.stroke();
        ctx.restore();
      }
      if (localPointerRef.current) {
        drawRemoteCursor2D(ctx, localPointerRef.current, vp.zoom);
      }
      ctx.restore();
    }
  }, [activeTool, selectionBBox, color, size]);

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
      clearAll() {
        activeStrokesRef.current.clear();
        drawOverlayNow();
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
    const dpr = fullBoardView
      ? window.devicePixelRatio || 1
      : Math.min(window.devicePixelRatio || 1, 1.75);
    const targetW = Math.max(1, Math.floor(dims.width * dpr));
    const targetH = Math.max(1, Math.floor(dims.height * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    drawOverlayNow();
  }, [dims, viewport, selectionBBox, activeTool, fullBoardView, drawOverlayNow]);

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
    if (now - lastFlushMsRef.current >= 8) {
      flushBatch();
      return;
    }
    if (flushRafRef.current === null) flushRafRef.current = requestAnimationFrame(flushBatch);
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
      let latestPt: InkPoint | null = null;

      for (const ev of samples) {
        const sx = ev.clientX - rect.left;
        const sy = ev.clientY - rect.top;
        const cur = { x: sx, y: sy, t: ev.timeStamp };
        if (isDuplicateSample(lastSampleRef.current, cur)) continue;
        lastSampleRef.current = cur;

        const w = screenToWorld(sx, sy, viewportRef.current);
        const inst = snapPointToInstruments(w.x, w.y, instrumentsRef.current, 18 / viewportRef.current.zoom);
        activeSnapGuideRef.current = inst.snappedTo ? (inst.guide ?? null) : null;
        const snapped = inst.snappedTo ? { x: inst.x, y: inst.y } : snapPointToGrid(w.x, w.y, snappingRef.current);
        const pt: InkPoint = {
          x: snapped.x,
          y: snapped.y,
          p: ev.pressure > 0 ? Math.min(1, ev.pressure) : 0.5,
          t: Date.now(),
        };
        entry?.points.push(pt);
        batchRef.current.push(pt);
        latestPt = pt;
        added = true;
      }

      if (added) {
        scheduleOverlayDraw();
        scheduleFlush();
        if (latestPt && entry) {
          emitCursorThrottled(latestPt.x, latestPt.y, entry.data.tool, entry.data.color, entry.data.size);
        }
      }
    },
    [scheduleOverlayDraw, scheduleFlush, emitCursorThrottled],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !('onpointerrawupdate' in el)) return;
    const onRaw = (ev: Event) => captureDrawingEvent(ev as PointerEvent);
    el.addEventListener('pointerrawupdate', onRaw, { passive: true });
    return () => el.removeEventListener('pointerrawupdate', onRaw);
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
      const allPts = [...(activeStrokesRef.current.get(id)?.points ?? [])];
      const finalPts = batchRef.current;
      batchRef.current = [];
      activeStrokeIdRef.current = null;
      drawingPointerIdRef.current = null;
      lastSampleRef.current = null;
      onStrokeCommit(id, finalPts, allPts);
      requestAnimationFrame(() => {
        if (activeStrokesRef.current.delete(id)) drawOverlayNow();
      });
    }
  }, [onStrokeCommit, drawOverlayNow]);

  const eraseAt = useCallback(
    (sx: number, sy: number) => {
      const world = screenToWorld(sx, sy, viewportRef.current);
      const radius = Math.max(16, size * 2) / viewportRef.current.zoom;
      localPointerRef.current = {
        sessionId: 'local',
        deviceLabel: 'You',
        x: world.x,
        y: world.y,
        tool: activeTool,
        color,
        size: radius,
      };
      scheduleOverlayDraw();
      emitCursorThrottled(world.x, world.y, activeTool, color, radius);

      if (activeTool === 'area-eraser') {
        const now = performance.now();
        if (now - lastAreaEraseMsRef.current < 24) return;
        lastAreaEraseMsRef.current = now;
        onEraseArea(world.x, world.y, radius);
        return;
      }

      const strokeHits: string[] = [];
      for (const s of strokes) {
        if (erasedRef.current.has(s.id)) continue;
        if (!editableLayerIds.has(s.layerId ?? layers[0]?.id ?? 'layer-notes')) continue;
        if (hitTestStroke(s, world.x, world.y, radius)) {
          erasedRef.current.add(s.id);
          strokeHits.push(s.id);
        }
      }
      const shapeHits: string[] = [];
      for (const sh of shapes) {
        if (erasedRef.current.has(sh.id)) continue;
        if (!editableLayerIds.has(sh.layerId ?? layers[0]?.id ?? 'layer-notes')) continue;
        if (hitTestShape(sh, world.x, world.y, radius)) {
          erasedRef.current.add(sh.id);
          shapeHits.push(sh.id);
        }
      }
      if (strokeHits.length > 0 || shapeHits.length > 0) {
        onErase(strokeHits, shapeHits);
      }
    },
    [activeTool, color, size, strokes, shapes, editableLayerIds, layers, onErase, onEraseArea, scheduleOverlayDraw, emitCursorThrottled],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    onCanvasInteract?.();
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

    // Optional Double-Tap Toggle (Pen <-> Pan), default OFF
    if (doubleTapPanEnabled && pointersRef.current.size === 1) {
      const now = Date.now();
      const prev = lastTapRef.current;
      if (prev && now - prev.t < 260 && Math.hypot(sx - prev.x, sy - prev.y) < 28) {
        lastTapRef.current = null;
        cancelActiveStroke();
        onDoubleTapToggleTool();
        return;
      }
      lastTapRef.current = { t: now, x: sx, y: sy };
    }

    if (pointersRef.current.size === 2) {
      cancelActiveStroke();
      isErasingRef.current = false;
      isPointingRef.current = false;
      isLassoingRef.current = false;
      dragSelRef.current = null;
      panStartRef.current = null;
      localPointerRef.current = null;
      onCursorHide();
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

    const world = screenToWorld(sx, sy, viewport);

    if (activeTool === 'text') {
      if (isActiveLayerEditable) onRequestTextAt(world.x, world.y);
      return;
    }

    if (activeTool === 'shape-polygon') {
      if (!isActiveLayerEditable) return;
      const inst = snapPointToInstruments(world.x, world.y, instrumentsRef.current, 18 / viewport.zoom);
      const snapped = inst.snappedTo ? { x: inst.x, y: inst.y } : snapPointToGrid(world.x, world.y, snappingRef.current);
      const cur = polygonVertsRef.current;
      if (cur.length >= 3 && Math.hypot(snapped.x - cur[0].x, snapped.y - cur[0].y) < 22 / viewport.zoom) {
        const verts = [...cur];
        polygonVertsRef.current = [];
        drawOverlayNow();
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
        for (const v of verts) {
          if (v.x < minX) minX = v.x;
          if (v.y < minY) minY = v.y;
          if (v.x > maxX) maxX = v.x;
          if (v.y > maxY) maxY = v.y;
        }
        onShapeCreate({
          id: createOperationId(),
          kind: 'shape',
          shapeType: 'polygon',
          x: minX,
          y: minY,
          width: maxX - minX,
          height: maxY - minY,
          vertices: verts,
          color,
          strokeWidth: size,
          fillColor: null,
          opacity: 1,
          rotation: 0,
          showMeasurements: snappingRef.current.pinMeasurements,
          layerId: activeLayerId,
          createdAtMs: Date.now(),
        });
        return;
      }
      cur.push(snapped);
      drawOverlayNow();
      return;
    }

    if (activeTool.startsWith('shape-')) {
      if (!isActiveLayerEditable) return;
      const inst = snapPointToInstruments(world.x, world.y, instrumentsRef.current, 18 / viewport.zoom);
      const snapped = inst.snappedTo ? { x: inst.x, y: inst.y } : snapPointToGrid(world.x, world.y, snappingRef.current);
      shapeDraftRef.current = { tool: activeTool, start: snapped, end: snapped };
      drawOverlayNow();
      return;
    }

    if (activeTool === 'lasso') {
      // If tapping inside current selection box -> drag to move selected items!
      if (
        selectionBBox &&
        world.x >= selectionBBox.minX &&
        world.x <= selectionBBox.maxX &&
        world.y >= selectionBBox.minY &&
        world.y <= selectionBBox.maxY
      ) {
        dragSelRef.current = { startWorldX: world.x, startWorldY: world.y, dx: 0, dy: 0 };
        return;
      }
      isLassoingRef.current = true;
      lassoPtsRef.current = [{ x: world.x, y: world.y }];
      drawOverlayNow();
      return;
    }

    if (activeTool === 'pointer') {
      isPointingRef.current = true;
      localPointerRef.current = {
        sessionId: 'local',
        deviceLabel: 'You',
        x: world.x,
        y: world.y,
        tool: 'pointer',
        color,
        size: 14,
      };
      drawOverlayNow();
      emitCursorThrottled(world.x, world.y, 'pointer', color, 14);
      return;
    }

    if (activeTool === 'pan') {
      panStartRef.current = { sx, sy, vpX: viewport.x, vpY: viewport.y };
      return;
    }

    if (activeTool === 'eraser' || activeTool === 'area-eraser') {
      isErasingRef.current = true;
      erasedRef.current.clear();
      lastAreaEraseMsRef.current = 0;
      eraseAt(sx, sy);
      return;
    }

    if (!isActiveLayerEditable) return;
    if (activeTool !== 'pen' && activeTool !== 'pencil' && activeTool !== 'highlighter') return;

    drawingPointerIdRef.current = e.pointerId;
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
        opacity: getToolDefaultOpacity(activeTool),
        points: [point],
      },
      points: [point],
    });
    drawOverlayNow();
    emitCursorThrottled(world.x, world.y, activeTool, color, size);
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

    if (shapeDraftRef.current) {
      const w = screenToWorld(sx, sy, viewportRef.current);
      const snappedEnd =
        shapeDraftRef.current.tool === 'shape-line' ||
        shapeDraftRef.current.tool === 'shape-arrow'
          ? snapLineEndpoint(shapeDraftRef.current.start.x, shapeDraftRef.current.start.y, w.x, w.y, snappingRef.current)
          : snapPointToGrid(w.x, w.y, snappingRef.current);
      shapeDraftRef.current.end = snappedEnd;
      scheduleOverlayDraw();
      return;
    }

    if (dragSelRef.current) {
      const w = screenToWorld(sx, sy, viewportRef.current);
      dragSelRef.current.dx = w.x - dragSelRef.current.startWorldX;
      dragSelRef.current.dy = w.y - dragSelRef.current.startWorldY;
      scheduleOverlayDraw();
      return;
    }

    if (isLassoingRef.current) {
      const w = screenToWorld(sx, sy, viewportRef.current);
      lassoPtsRef.current.push(w);
      scheduleOverlayDraw();
      return;
    }

    if (isPointingRef.current) {
      const world = screenToWorld(sx, sy, viewportRef.current);
      localPointerRef.current = {
        sessionId: 'local',
        deviceLabel: 'You',
        x: world.x,
        y: world.y,
        tool: 'pointer',
        color,
        size: 14,
      };
      scheduleOverlayDraw();
      emitCursorThrottled(world.x, world.y, 'pointer', color, 14);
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

    if (pointersRef.current.size < 2) pinchRef.current = null;

    if (pointersRef.current.size === 0) {
      activeSnapGuideRef.current = null;
    }

    if (shapeDraftRef.current && pointersRef.current.size === 0) {
      const draft = shapeDraftRef.current;
      shapeDraftRef.current = null;
      drawOverlayNow();
      const { start, end, tool } = draft;
      if (Math.hypot(end.x - start.x, end.y - start.y) >= 4) {
        const created = buildDraftShape(
          tool,
          start,
          end,
          snappingRef.current.pinMeasurements,
        );
        if (created) onShapeCreate(created);
      }
      return;
    }

    if (dragSelRef.current && pointersRef.current.size === 0) {
      const drag = dragSelRef.current;
      dragSelRef.current = null;
      if (selectionBBox && (Math.abs(drag.dx) > 1 || Math.abs(drag.dy) > 1)) {
        onTransformSelected(selectedIds, {
          dx: drag.dx,
          dy: drag.dy,
          scaleX: 1,
          scaleY: 1,
          rotationDeg: 0,
          anchorX: selectionBBox.minX,
          anchorY: selectionBBox.minY,
        });
      }
      drawOverlayNow();
      return;
    }

    if (isLassoingRef.current && pointersRef.current.size === 0) {
      isLassoingRef.current = false;
      const poly = lassoPtsRef.current;
      lassoPtsRef.current = [];
      if (poly.length <= 4 && poly[0]) {
        const hits = spatialIndex.queryPoint(poly[0].x, poly[0].y, 14 / viewport.zoom, editableLayerIds);
        onSelectionChange(hits.length > 0 ? [hits[hits.length - 1].id] : []);
      } else {
        const hits = spatialIndex.queryLasso(poly, editableLayerIds);
        onSelectionChange(hits.map((h) => h.id));
      }
      drawOverlayNow();
      return;
    }

    if (isPointingRef.current && pointersRef.current.size === 0) {
      isPointingRef.current = false;
      localPointerRef.current = null;
      drawOverlayNow();
      onCursorHide();
    }

    if (panStartRef.current && pointersRef.current.size === 0) panStartRef.current = null;

    if (isErasingRef.current && pointersRef.current.size === 0) {
      isErasingRef.current = false;
      erasedRef.current.clear();
      localPointerRef.current = null;
      drawOverlayNow();
      onCursorHide();
    }

    if (activeStrokeIdRef.current && drawingPointerIdRef.current === e.pointerId) {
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
      const allPts = [...(activeStrokesRef.current.get(id)?.points ?? [])];
      const finalPts = batchRef.current;
      activeStrokeIdRef.current = null;
      drawingPointerIdRef.current = null;
      lastSampleRef.current = null;
      batchRef.current = [];
      onStrokeCommit(id, finalPts, allPts);
      onCursorHide();
      requestAnimationFrame(() => {
        if (activeStrokesRef.current.delete(id)) drawOverlayNow();
      });
    }
  };

  const fallbackLayerId = layers[0]?.id ?? 'layer-notes';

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
        <FramesUnderlayLayer
          frames={frames}
          activeFrameId={activeFrameId}
          focusMaskEnabled={focusMaskEnabled}
          interactive={false}
        />
        {sortedLayers.map((layer) => {
          if (!layer.visible) return null;
          const layerImages = images.filter((img) => img.layerId === layer.id);
          const layerShapes = shapes.filter((sh) => sh.layerId === layer.id);
          const layerStrokes = strokes.filter((s) => (s.layerId ?? fallbackLayerId) === layer.id);
          const layerTexts = texts.filter((t) => t.layerId === layer.id);
          return (
            <Layer key={layer.id} listening={false}>
              {layerImages.map((img) => (
                <PadImageItem key={img.id} image={img} />
              ))}
              {layerShapes.map((sh) => (
                <GeometricShapeItem key={sh.id} shape={sh} />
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
        <FocusMaskOverlayLayer
          frames={frames}
          activeFrameId={activeFrameId}
          focusMaskEnabled={focusMaskEnabled}
        />
      </Stage>
      <canvas
        ref={overlayCanvasRef}
        className="pad-active-overlay"
        style={{ width: dims.width, height: dims.height }}
      />
      {overlayChildren}
    </div>
  );
});
