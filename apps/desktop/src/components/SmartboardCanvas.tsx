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
  Arc,
  Ellipse,
  Group,
  Image as KonvaImage,
  Label,
  Layer,
  Line,
  Rect,
  Stage,
  Tag,
  Text,
  Transformer,
} from 'react-konva';
import type Konva from 'konva';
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
  type PhoneFrame,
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
    const flat = shape.vertices.flatMap((v) => [v.x, v.y]);
    body = (
      <Line
        points={flat}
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
    const flat = shape.vertices.flatMap((v) => [v.x, v.y]);
    body = (
      <Line
        points={flat}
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
  shapes: ShapeObject[];
  frames?: FrameObject[];
  activeFrameId?: string | null;
  focusMaskEnabled?: boolean;
  presentationMode?: boolean;
  onSelectFrame?: (frameId: string) => void;
  onUpdateFrame?: (frame: FrameObject) => void;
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
  instruments: InstrumentsState;
  snapping: SnappingSettings;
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
  onLocalStrokeCommit: (strokeId: string, finalPoints: InkPoint[], allPoints: InkPoint[]) => void;
  onLocalShapeCreate: (shape: ShapeObject) => void;
  onLocalErase: (strokeIds: string[], shapeIds?: string[]) => void;
  onCanvasInteract?: () => void;
  onLocalEraseArea: (cx: number, cy: number, radius: number) => void;
  onTransformSelected: (ids: string[], tx: AffineTransform) => void;
  onRequestTextEdit: (existing: TextObject | null, worldX: number, worldY: number) => void;
}

function isShapeTool(tool: ActiveTool): boolean {
  return tool.startsWith('shape-');
}

function buildDraftShapeObject(
  tool: ActiveTool,
  start: Point2D,
  end: Point2D,
  color: string,
  strokeWidth: number,
  layerId: string,
  showMeasurements?: boolean,
): ShapeObject | null {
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
      strokeWidth,
      fillColor: null,
      opacity: 1,
      rotation: 0,
      showMeasurements,
      layerId,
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
      strokeWidth,
      fillColor: null,
      opacity: 1,
      rotation: 0,
      showMeasurements,
      layerId,
      createdAtMs: now,
    };
  }
  if (tool === 'shape-rect') {
    const w = Math.abs(end.x - start.x);
    const h = Math.abs(end.y - start.y);
    return {
      id: createOperationId(),
      kind: 'shape',
      shapeType: 'rectangle',
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: w,
      height: h,
      color,
      strokeWidth,
      fillColor: null,
      opacity: 1,
      rotation: 0,
      showMeasurements,
      layerId,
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
      strokeWidth,
      fillColor: null,
      opacity: 1,
      rotation: 0,
      showMeasurements,
      layerId,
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
      strokeWidth,
      fillColor: null,
      opacity: 1,
      rotation: 0,
      showMeasurements,
      layerId,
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
      strokeWidth,
      fillColor: null,
      opacity: 1,
      rotation: 0,
      showMeasurements,
      layerId,
      createdAtMs: now,
    };
  }
  return null;
}

function drawPill2D(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  zoom: number,
  bg = 'rgba(15, 23, 42, 0.88)',
) {
  const scale = 1 / Math.max(0.35, zoom);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.font = '600 11px Inter, system-ui, sans-serif';
  const metrics = ctx.measureText(text);
  const padX = 8;
  const w = metrics.width + padX * 2;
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
}

export const SmartboardCanvas = forwardRef<ActiveInkHandle, SmartboardCanvasProps>(
  function SmartboardCanvas(
    {
      strokes,
      texts,
      images,
      shapes,
    frames = [],
    activeFrameId = null,
    focusMaskEnabled = false,
    presentationMode = false,
    onSelectFrame,
    onUpdateFrame,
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
      instruments,
      snapping,
      phoneFrames,
      onActiveRenderTime,
      onLocalStrokeStart,
      onLocalStrokeAppend,
      onLocalStrokeCommit,
      onLocalShapeCreate,
      onLocalErase,
      onCanvasInteract,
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
    const instrumentsRef = useRef(instruments);
    instrumentsRef.current = instruments;
    const snappingRef = useRef(snapping);
    snappingRef.current = snapping;
    const onActiveRenderTimeRef = useRef(onActiveRenderTime);
    onActiveRenderTimeRef.current = onActiveRenderTime;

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
      for (const s of strokes) if (selectedSet.has(s.id)) boxes.push(getStrokeBBox(s));
      for (const t of texts) if (selectedSet.has(t.id)) boxes.push(getTextBBox(t));
      for (const img of images) if (selectedSet.has(img.id)) boxes.push(getImageBBox(img));
      for (const sh of shapes) if (selectedSet.has(sh.id)) boxes.push(getShapeBBox(sh));
      return unionBBoxes(boxes);
    }, [selectedIds, selectedSet, strokes, texts, images, shapes]);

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
    const shapeDraftRef = useRef<{
      tool: ActiveTool;
      start: Point2D;
      end: Point2D;
    } | null>(null);
    const polygonVertsRef = useRef<Point2D[]>([]);
    const activeSnapGuideRef = useRef<SnapGuide | null>(null);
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
        lassoPtsRef.current.length > 1 ||
        shapeDraftRef.current ||
        polygonVertsRef.current.length > 0 ||
        activeSnapGuideRef.current
      ) {
        ctx.save();
        ctx.translate(vp.x, vp.y);
        ctx.scale(vp.zoom, vp.zoom);
        for (const entry of activeStrokesRef.current.values()) {
          drawActiveStroke2D(ctx, { ...entry.data, points: entry.points });
        }

        // Snap guide highlight (Ruler / Protractor ray / Compass / Set Square)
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
            drawPill2D(ctx, lx, ly, g.label, vp.zoom, 'rgba(37, 99, 235, 0.92)');
          }
          ctx.restore();
        }

        // Exact shape preview + live dimension readout
        if (shapeDraftRef.current) {
          const { tool, start, end } = shapeDraftRef.current;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = size;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.setLineDash([6 / Math.max(0.25, vp.zoom), 4 / Math.max(0.25, vp.zoom)]);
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
            ctx.rect(
              Math.min(start.x, end.x),
              Math.min(start.y, end.y),
              Math.abs(end.x - start.x),
              Math.abs(end.y - start.y),
            );
          } else if (tool === 'shape-triangle') {
            const verts = buildTriangleVertices(start.x, start.y, end.x, end.y);
            ctx.moveTo(verts[0].x, verts[0].y);
            ctx.lineTo(verts[1].x, verts[1].y);
            ctx.lineTo(verts[2].x, verts[2].y);
            ctx.closePath();
          } else if (tool === 'shape-circle') {
            const r = Math.hypot(end.x - start.x, end.y - start.y);
            ctx.arc(start.x, start.y, Math.max(1, r), 0, Math.PI * 2);
          } else if (tool === 'shape-ellipse') {
            const cx = (start.x + end.x) * 0.5;
            const cy = (start.y + end.y) * 0.5;
            ctx.ellipse(
              cx,
              cy,
              Math.max(1, Math.abs(end.x - start.x) * 0.5),
              Math.max(1, Math.abs(end.y - start.y) * 0.5),
              0,
              0,
              Math.PI * 2,
            );
          }
          ctx.stroke();
          ctx.restore();

          if (Math.hypot(end.x - start.x, end.y - start.y) >= 6) {
            const previewShape = buildDraftShapeObject(tool, start, end, color, size, activeLayerId);
            if (previewShape) {
              const m = formatShapeMeasurement(previewShape);
              drawPill2D(ctx, m.anchorX, m.anchorY, m.label, vp.zoom);
            }
          }
        }

        // Polygon in-progress vertices
        if (polygonVertsRef.current.length > 0) {
          const pts = polygonVertsRef.current;
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = size;
          ctx.beginPath();
          ctx.moveTo(pts[0].x, pts[0].y);
          for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i].x, pts[i].y);
          ctx.stroke();
          for (const v of pts) {
            ctx.beginPath();
            ctx.arc(v.x, v.y, 4 / Math.max(0.25, vp.zoom), 0, Math.PI * 2);
            ctx.fillStyle = '#2563eb';
            ctx.fill();
          }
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
      if (activeStrokesRef.current.size > 0) onActiveRenderTimeRef.current?.(elapsed);
    }, [color, size]);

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

    const applyDrawingSnaps = (wx: number, wy: number): { x: number; y: number } => {
      const inst = snapPointToInstruments(wx, wy, instrumentsRef.current, 18 / viewportRef.current.zoom);
      if (inst.snappedTo) {
        activeSnapGuideRef.current = inst.guide ?? null;
        return { x: inst.x, y: inst.y };
      }
      activeSnapGuideRef.current = null;
      return snapPointToGrid(wx, wy, snappingRef.current);
    };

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
        const strokeHits: string[] = [];
        for (const s of strokes) {
          if (erasedThisDragRef.current.has(s.id)) continue;
          if (!editableLayerIds.has(s.layerId ?? layers[0]?.id ?? 'layer-notes')) continue;
          if (hitTestStroke(s, world.x, world.y, radius)) {
            erasedThisDragRef.current.add(s.id);
            strokeHits.push(s.id);
          }
        }
        const shapeHits: string[] = [];
        for (const sh of shapes) {
          if (erasedThisDragRef.current.has(sh.id)) continue;
          if (!editableLayerIds.has(sh.layerId ?? layers[0]?.id ?? 'layer-notes')) continue;
          if (hitTestShape(sh, world.x, world.y, radius)) {
            erasedThisDragRef.current.add(sh.id);
            shapeHits.push(sh.id);
          }
        }
        if (strokeHits.length > 0 || shapeHits.length > 0) {
          onLocalErase(strokeHits, shapeHits);
        }
      },
      [activeTool, size, strokes, shapes, editableLayerIds, layers, onLocalErase, onLocalEraseArea],
    );

    const finalizePolygon = useCallback(() => {
      const verts = polygonVertsRef.current;
      polygonVertsRef.current = [];
      drawOverlayNow();
      if (verts.length < 3) return;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const v of verts) {
        if (v.x < minX) minX = v.x;
        if (v.y < minY) minY = v.y;
        if (v.x > maxX) maxX = v.x;
        if (v.y > maxY) maxY = v.y;
      }
      onLocalShapeCreate({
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
    }, [activeLayerId, color, size, onLocalShapeCreate, drawOverlayNow]);

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      onCanvasInteract?.();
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

      const rawWorld = screenToWorld(sx, sy, viewport);

      if (activeTool === 'text') {
        if (!isActiveLayerEditable) return;
        const hits = spatialIndex.queryPoint(rawWorld.x, rawWorld.y, 10 / viewport.zoom, editableLayerIds);
        const hitText = hits.find((h) => h.kind === 'text');
        const existing = hitText ? texts.find((t) => t.id === hitText.id) ?? null : null;
        onRequestTextEdit(existing, rawWorld.x, rawWorld.y);
        return;
      }

      if (activeTool === 'shape-polygon') {
        if (!isActiveLayerEditable) return;
        const snapped = applyDrawingSnaps(rawWorld.x, rawWorld.y);
        const cur = polygonVertsRef.current;
        if (cur.length >= 3 && Math.hypot(snapped.x - cur[0].x, snapped.y - cur[0].y) < 18 / viewport.zoom) {
          finalizePolygon();
          return;
        }
        cur.push(snapped);
        drawOverlayNow();
        return;
      }

      if (isShapeTool(activeTool)) {
        if (!isActiveLayerEditable) return;
        const snapped = applyDrawingSnaps(rawWorld.x, rawWorld.y);
        shapeDraftRef.current = { tool: activeTool, start: snapped, end: snapped };
        e.currentTarget.setPointerCapture(e.pointerId);
        drawOverlayNow();
        return;
      }

      if (activeTool === 'lasso') {
        isLassoingRef.current = true;
        lassoPtsRef.current = [{ x: rawWorld.x, y: rawWorld.y }];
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
      if (activeTool !== 'pen' && activeTool !== 'pencil' && activeTool !== 'highlighter') return;

      const snapped = applyDrawingSnaps(rawWorld.x, rawWorld.y);
      const point: InkPoint = {
        x: snapped.x,
        y: snapped.y,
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

      if (shapeDraftRef.current) {
        const w = screenToWorld(sx, sy, viewportRef.current);
        const snappedEnd =
          shapeDraftRef.current.tool === 'shape-line' ||
          shapeDraftRef.current.tool === 'shape-arrow'
            ? snapLineEndpoint(
                shapeDraftRef.current.start.x,
                shapeDraftRef.current.start.y,
                w.x,
                w.y,
                snappingRef.current,
              )
            : applyDrawingSnaps(w.x, w.y);
        shapeDraftRef.current.end = snappedEnd;
        scheduleOverlayDraw();
        return;
      }

      if (isLassoingRef.current) {
        lassoPtsRef.current.push(screenToWorld(sx, sy, viewportRef.current));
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

        const w = screenToWorld(ex, ey, viewportRef.current);
        const snapped = applyDrawingSnaps(w.x, w.y);
        const pt: InkPoint = {
          x: snapped.x,
          y: snapped.y,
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
      activeSnapGuideRef.current = null;
      if (shapeDraftRef.current) {
        const draft = shapeDraftRef.current;
        shapeDraftRef.current = null;
        drawOverlayNow();

        const { start, end, tool } = draft;
        if (Math.hypot(end.x - start.x, end.y - start.y) < 4) return;
        const created = buildDraftShapeObject(
          tool,
          start,
          end,
          color,
          size,
          activeLayerId,
          snappingRef.current.pinMeasurements,
        );
        if (created) onLocalShapeCreate(created);
        return;
      }
      if (isLassoingRef.current) {
        isLassoingRef.current = false;
        const poly = lassoPtsRef.current;
        lassoPtsRef.current = [];
        drawOverlayNow();

        if (poly.length <= 4) {
          const p = poly[0];
          if (p) {
            const hits = spatialIndex.queryPoint(p.x, p.y, 10 / viewport.zoom, editableLayerIds);
            const hit = hits[hits.length - 1];
            if (hit) {
              onSelectionChange(
                e.shiftKey
                  ? selectedIds.includes(hit.id)
                    ? selectedIds.filter((id) => id !== hit.id)
                    : [...selectedIds, hit.id]
                  : [hit.id],
              );
            } else if (!e.shiftKey) onSelectionChange([]);
          }
        } else {
          onSelectionChange(spatialIndex.queryLasso(poly, editableLayerIds).map((h) => h.id));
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
          const w = screenToWorld(sx, sy, viewportRef.current);
          const snapped = applyDrawingSnaps(w.x, w.y);
          const pt: InkPoint = {
            x: snapped.x,
            y: snapped.y,
            p: e.pressure > 0 ? Math.min(1, e.pressure) : 0.5,
            t: Date.now(),
          };
          activeStrokesRef.current.get(id)?.points.push(pt);
          batchRef.current.push(pt);
        }
      }
      const allPts = [...(activeStrokesRef.current.get(id)?.points ?? [])];
      activeStrokeIdRef.current = null;
      lastSampleRef.current = null;
      if (flushRafRef.current !== null) {
        cancelAnimationFrame(flushRafRef.current);
        flushRafRef.current = null;
      }
      const finalPts = batchRef.current;
      batchRef.current = [];
      onLocalStrokeCommit(id, finalPts, allPts);
      requestAnimationFrame(() => {
        if (activeStrokesRef.current.delete(id)) drawOverlayNow();
      });
    };

    const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      if (activeTool === 'shape-polygon' && polygonVertsRef.current.length >= 3) {
        finalizePolygon();
        return;
      }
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

    const fallbackLayerId = layers[0]?.id ?? 'layer-notes';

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

          <FramesUnderlayLayer
            frames={frames}
            activeFrameId={activeFrameId}
            focusMaskEnabled={focusMaskEnabled}
            presentationMode={presentationMode}
            interactive={!presentationMode}
            onSelectFrame={onSelectFrame}
            onUpdateFrame={onUpdateFrame}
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
                  <CanvasImageItem key={img.id} image={img} />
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

          <FocusMaskOverlayLayer
            frames={frames}
            activeFrameId={activeFrameId}
            focusMaskEnabled={focusMaskEnabled}
          />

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
