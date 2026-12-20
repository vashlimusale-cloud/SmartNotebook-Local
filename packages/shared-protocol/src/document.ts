import { splitStrokeByCircle } from './areaErase.js';
import { hitTestShape } from './geometry.js';
import {
  applyTransformToImage,
  applyTransformToShape,
  applyTransformToStroke,
  applyTransformToText,
} from './objectTransform.js';
import {
  createOperationId,
  DEFAULT_LAYER_ID,
  DOCUMENT_SCHEMA_VERSION,
  type AffineTransform,
  type CanvasBackground,
  type ClientRole,
  type DocumentSnapshot,
  type DrawingTool,
  type FrameObject,
  type ImageObject,
  type InkPoint,
  type InkStyle,
  type LayerRecord,
  type PdfImportedPage,
  type ShapeObject,
  type StrokeRecord,
  type TextObject,
} from './schemas.js';

export type HistoryEntry =
  | { kind: 'add'; stroke: StrokeRecord }
  | {
      kind: 'erase';
      strokes: Array<{ index: number; stroke: StrokeRecord }>;
      shapes?: Array<{ index: number; shape: ShapeObject }>;
    }
  | {
      kind: 'area-erase';
      removed: Array<{ index: number; stroke: StrokeRecord }>;
      added: StrokeRecord[];
      removedShapes?: Array<{ index: number; shape: ShapeObject }>;
    }
  | { kind: 'background'; from: CanvasBackground; to: CanvasBackground }
  | {
      kind: 'upsert-text';
      before: TextObject | null;
      after: TextObject;
    }
  | {
      kind: 'add-image';
      image: ImageObject;
    }
  | {
      kind: 'upsert-shape';
      before: ShapeObject | null;
      after: ShapeObject;
    }
  | {
      kind: 'convert-stroke';
      strokeIndex: number;
      stroke: StrokeRecord;
      shape: ShapeObject;
    }
  | {
      kind: 'delete-objects';
      strokes: Array<{ index: number; stroke: StrokeRecord }>;
      texts: Array<{ index: number; text: TextObject }>;
      images: Array<{ index: number; image: ImageObject }>;
      shapes?: Array<{ index: number; shape: ShapeObject }>;
    }
  | {
      kind: 'duplicate-objects';
      strokes: StrokeRecord[];
      texts: TextObject[];
      images: ImageObject[];
      shapes?: ShapeObject[];
    }
  | {
      kind: 'transform-objects';
      beforeStrokes: StrokeRecord[];
      afterStrokes: StrokeRecord[];
      beforeTexts: TextObject[];
      afterTexts: TextObject[];
      beforeImages: ImageObject[];
      afterImages: ImageObject[];
      beforeShapes?: ShapeObject[];
      afterShapes?: ShapeObject[];
    }
  | {
      kind: 'layers';
      beforeLayers: LayerRecord[];
      afterLayers: LayerRecord[];
      beforeActiveLayerId: string;
      afterActiveLayerId: string;
    }
  | {
      kind: 'upsert-frame';
      before: FrameObject | null;
      after: FrameObject;
    }
  | {
      kind: 'reorder-frames';
      beforeFrames: FrameObject[];
      afterFrames: FrameObject[];
    }
  | {
      kind: 'import-pdf';
      layer: LayerRecord;
      beforeLayers: LayerRecord[];
      afterLayers: LayerRecord[];
      frames: FrameObject[];
      beforeFrames: FrameObject[];
      afterFrames: FrameObject[];
      images: ImageObject[];
    }
  | {
      kind: 'delete-frame';
      frame: FrameObject;
      beforeFrames: FrameObject[];
      afterFrames: FrameObject[];
      beforeActiveFrameId: string | null;
      afterActiveFrameId: string | null;
    }
  | {
      kind: 'duplicate-frame';
      frame: FrameObject;
      beforeFrames: FrameObject[];
      afterFrames: FrameObject[];
      strokes: StrokeRecord[];
      texts: TextObject[];
      images: ImageObject[];
      shapes: ShapeObject[];
    };

export interface SerializedNotebookState {
  schemaVersion?: number;
  revision: number;
  background: CanvasBackground;
  strokes: StrokeRecord[];
  texts?: TextObject[];
  images?: ImageObject[];
  shapes?: ShapeObject[];
  frames?: FrameObject[];
  activeFrameId?: string | null;
  focusMaskEnabled?: boolean;
  layers?: LayerRecord[];
  activeLayerId?: string;
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
}

export interface AreaEraseResult {
  removedStrokeIds: string[];
  removedShapeIds: string[];
  addedStrokes: StrokeRecord[];
}

export interface EraseObjectsResult {
  removedStrokes: StrokeRecord[];
  removedShapes: ShapeObject[];
}

export interface CompactionResult {
  prunedCount: number;
  remainingEntries: number;
}

export const DEFAULT_HISTORY_ENTRY_LIMIT = 150;
export const DEFAULT_HISTORY_POINT_BUDGET = 25_000;

export function createDefaultLayer(): LayerRecord {
  return {
    id: DEFAULT_LAYER_ID,
    name: 'Notes',
    visible: true,
    locked: false,
    order: 0,
  };
}

function cloneStroke(stroke: StrokeRecord): StrokeRecord {
  return {
    ...stroke,
    points: stroke.points.map((p) => ({ ...p })),
  };
}

function cloneText(text: TextObject): TextObject {
  return { ...text };
}

function cloneImage(image: ImageObject): ImageObject {
  return { ...image };
}

function cloneShape(shape: ShapeObject): ShapeObject {
  return {
    ...shape,
    vertices: shape.vertices ? shape.vertices.map((v) => ({ ...v })) : undefined,
  };
}

function cloneLayer(layer: LayerRecord): LayerRecord {
  return { ...layer };
}

function cloneFrame(frame: FrameObject): FrameObject {
  return { ...frame };
}

function normalizeFrameOrder(frames: FrameObject[]): FrameObject[] {
  return [...frames]
    .sort((a, b) => a.order - b.order)
    .map((f, idx) => ({ ...cloneFrame(f), order: idx }));
}

function estimateHistoryEntryPoints(entry: HistoryEntry): number {
  switch (entry.kind) {
    case 'add':
      return entry.stroke.points.length;
    case 'erase':
      return (
        entry.strokes.reduce((sum, s) => sum + s.stroke.points.length, 0) +
        (entry.shapes?.length ?? 0)
      );
    case 'area-erase':
      return (
        entry.removed.reduce((sum, s) => sum + s.stroke.points.length, 0) +
        entry.added.reduce((sum, s) => sum + s.points.length, 0) +
        (entry.removedShapes?.length ?? 0)
      );
    case 'delete-objects':
      return (
        entry.strokes.reduce((sum, s) => sum + s.stroke.points.length, 0) +
        entry.texts.length +
        entry.images.length +
        (entry.shapes?.length ?? 0)
      );
    case 'duplicate-objects':
      return (
        entry.strokes.reduce((sum, s) => sum + s.points.length, 0) +
        entry.texts.length +
        entry.images.length +
        (entry.shapes?.length ?? 0)
      );
    case 'transform-objects':
      return (
        entry.beforeStrokes.reduce((sum, s) => sum + s.points.length, 0) +
        entry.afterStrokes.reduce((sum, s) => sum + s.points.length, 0) +
        entry.beforeTexts.length +
        entry.beforeImages.length +
        (entry.beforeShapes?.length ?? 0)
      );
    default:
      return 1;
  }
}

/**
 * Migrates any Phase 0 / Phase 1 serialized notebook state to schema v3 without data loss.
 */
export function migrateDocumentState(raw: SerializedNotebookState): Required<SerializedNotebookState> {
  const defaultLayer = createDefaultLayer();
  const layers =
    raw.layers && raw.layers.length > 0
      ? raw.layers.map(cloneLayer).sort((a, b) => a.order - b.order)
      : [defaultLayer];
  const fallbackLayerId = layers[0].id;
  const activeLayerId =
    raw.activeLayerId && layers.some((l) => l.id === raw.activeLayerId)
      ? raw.activeLayerId
      : fallbackLayerId;

  const strokes = (raw.strokes ?? []).map((s) => ({
    ...cloneStroke(s),
    layerId: s.layerId ?? fallbackLayerId,
    committed: true,
  }));

  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    revision: raw.revision ?? 0,
    background: raw.background ?? 'graph',
    strokes,
    texts: (raw.texts ?? []).map((t) => ({
      ...cloneText(t),
      rotation: t.rotation ?? 0,
      layerId: t.layerId || fallbackLayerId,
    })),
    images: (raw.images ?? []).map((img) => ({
      ...cloneImage(img),
      rotation: img.rotation ?? 0,
      layerId: img.layerId || fallbackLayerId,
    })),
    shapes: (raw.shapes ?? []).map((sh) => ({
      ...cloneShape(sh),
      rotation: sh.rotation ?? 0,
      opacity: sh.opacity ?? 1,
      layerId: sh.layerId || fallbackLayerId,
    })),
    frames: normalizeFrameOrder(
      (raw.frames ?? []).map((f, idx) => ({
        ...cloneFrame(f),
        order: typeof f.order === 'number' ? f.order : idx,
        sizePreset: f.sizePreset ?? 'a4',
        background: f.background ?? 'plain',
      })),
    ),
    activeFrameId:
      raw.activeFrameId && (raw.frames ?? []).some((f) => f.id === raw.activeFrameId)
        ? raw.activeFrameId
        : null,
    focusMaskEnabled: Boolean(raw.focusMaskEnabled),
    layers,
    activeLayerId,
    undoStack: raw.undoStack ?? [],
    redoStack: raw.redoStack ?? [],
  };
}

/**
 * Authoritative document model (schemaVersion 3).
 * Supports strokes, text boxes, imported images, geometric shapes, layers, affine transforms,
 * duplicate/delete, stroke & area erasing (for BOTH strokes and shapes), deterministic Undo/Redo,
 * and memory-bounded history compaction.
 */
export class NotebookDocument {
  public schemaVersion: number = DOCUMENT_SCHEMA_VERSION;
  public revision = 0;
  public background: CanvasBackground = 'graph';

  private strokes: StrokeRecord[] = [];
  private activeStrokes = new Map<string, StrokeRecord>();
  private texts: TextObject[] = [];
  private images: ImageObject[] = [];
  private shapes: ShapeObject[] = [];
  private frames: FrameObject[] = [];
  private activeFrameId: string | null = null;
  private focusMaskEnabled = false;
  private layers: LayerRecord[] = [createDefaultLayer()];
  private activeLayerId: string = DEFAULT_LAYER_ID;
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

  // ---------- Phase 4: Page Frames & Focus Mask ----------

  getFrames(): FrameObject[] {
    return this.frames.map(cloneFrame).sort((a, b) => a.order - b.order);
  }

  getActiveFrameId(): string | null {
    return this.activeFrameId;
  }

  isFocusMaskEnabled(): boolean {
    return this.focusMaskEnabled;
  }

  setFocusState(frameId: string | null, focusMaskEnabled?: boolean): void {
    if (frameId === null) {
      this.activeFrameId = null;
    } else if (this.frames.some((f) => f.id === frameId)) {
      this.activeFrameId = frameId;
    }
    if (typeof focusMaskEnabled === 'boolean') {
      this.focusMaskEnabled = focusMaskEnabled;
    }
  }

  upsertFrame(frame: FrameObject): FrameObject {
    const idx = this.frames.findIndex((f) => f.id === frame.id);
    const before = idx >= 0 ? cloneFrame(this.frames[idx]) : null;
    const nextFrame: FrameObject = {
      ...cloneFrame(frame),
      order: before ? frame.order : Math.min(frame.order, this.frames.length),
      sizePreset: frame.sizePreset ?? 'a4',
      background: frame.background ?? 'plain',
    };
    if (idx >= 0) {
      this.frames[idx] = nextFrame;
    } else {
      this.frames.push(nextFrame);
    }
    this.frames = normalizeFrameOrder(this.frames);
    const saved = this.frames.find((f) => f.id === frame.id) ?? nextFrame;
    this.pushUndo({
      kind: 'upsert-frame',
      before,
      after: cloneFrame(saved),
    });
    this.redoStack = [];
    this.revision += 1;
    return cloneFrame(saved);
  }

  reorderFrames(orderedIds: string[]): boolean {
    if (this.frames.length <= 1) return false;
    const beforeFrames = this.getFrames();
    const byId = new Map(this.frames.map((f) => [f.id, f]));
    const reordered: FrameObject[] = [];
    const seen = new Set<string>();
    for (const id of orderedIds) {
      const f = byId.get(id);
      if (f && !seen.has(id)) {
        seen.add(id);
        reordered.push(cloneFrame(f));
      }
    }
    for (const f of beforeFrames) {
      if (!seen.has(f.id)) reordered.push(cloneFrame(f));
    }
    const afterFrames = reordered.map((f, idx) => ({ ...f, order: idx }));
    const changed = afterFrames.some((f, i) => beforeFrames[i]?.id !== f.id);
    if (!changed) return false;
    this.frames = afterFrames;
    this.pushUndo({
      kind: 'reorder-frames',
      beforeFrames,
      afterFrames: afterFrames.map(cloneFrame),
    });
    this.redoStack = [];
    this.revision += 1;
    return true;
  }

  /**
   * Phase 6: Imports offline-rendered PDF pages onto a dedicated locked background layer
   * and creates ordered Phase 4 Page Frames matching each page's exact aspect ratio.
   */
  importPdfPages(
    pdfName: string,
    notebookId: string,
    pages: PdfImportedPage[],
    createId: () => string = createOperationId,
  ): { layer: LayerRecord; frames: FrameObject[]; images: ImageObject[] } {
    const beforeLayers = this.layers.map(cloneLayer);
    const beforeFrames = this.getFrames();

    const pdfLayerId = createId();
    const cleanName = `PDF: ${pdfName.replace(/\.pdf$/i, '').trim() || 'Document'}`.slice(0, 64);
    const pdfLayer: LayerRecord = {
      id: pdfLayerId,
      name: cleanName,
      visible: true,
      locked: true,
      order: 0,
    };
    const shifted = this.layers.map((l, idx) => ({ ...cloneLayer(l), order: idx + 1 }));
    this.layers = [pdfLayer, ...shifted];
    const afterLayers = this.layers.map(cloneLayer);

    let cursorX = 80;
    const cursorY = 80;
    if (this.frames.length > 0) {
      const maxRight = Math.max(...this.frames.map((f) => f.x + f.width));
      cursorX = maxRight + 100;
    }

    const now = Date.now();
    const baseOrder = this.frames.length;
    const createdFrames: FrameObject[] = [];
    const createdImages: ImageObject[] = [];

    for (let i = 0; i < pages.length; i += 1) {
      const pg = pages[i];
      const frameId = createId();
      const imageId = createId();
      const frame: FrameObject = {
        id: frameId,
        kind: 'frame',
        title: pg.title,
        order: baseOrder + i,
        x: cursorX,
        y: cursorY,
        width: pg.worldWidth,
        height: pg.worldHeight,
        sizePreset: 'custom',
        background: 'plain',
        createdAtMs: now + i,
      };
      const image: ImageObject = {
        id: imageId,
        kind: 'image',
        assetId: pg.assetId,
        notebookId,
        mimeType: 'image/png',
        x: cursorX,
        y: cursorY,
        width: pg.worldWidth,
        height: pg.worldHeight,
        rotation: 0,
        layerId: pdfLayerId,
        createdAtMs: now + i,
      };
      this.frames.push(frame);
      this.images.push(image);
      createdFrames.push(cloneFrame(frame));
      createdImages.push(cloneImage(image));
      cursorX += pg.worldWidth + 80;
    }

    this.frames = normalizeFrameOrder(this.frames);
    if (!this.activeFrameId && createdFrames.length > 0) {
      this.activeFrameId = createdFrames[0].id;
    }
    const afterFrames = this.getFrames();

    this.pushUndo({
      kind: 'import-pdf',
      layer: cloneLayer(pdfLayer),
      beforeLayers,
      afterLayers,
      frames: createdFrames,
      beforeFrames,
      afterFrames,
      images: createdImages,
    });
    this.revision += 1;

    return {
      layer: cloneLayer(pdfLayer),
      frames: createdFrames,
      images: createdImages,
    };
  }

  deleteFrame(frameId: string): FrameObject | null {
    const idx = this.frames.findIndex((f) => f.id === frameId);
    if (idx < 0) return null;
    const beforeFrames = this.getFrames();
    const beforeActiveFrameId = this.activeFrameId;
    const removed = cloneFrame(this.frames[idx]);
    const remaining = this.frames.filter((f) => f.id !== frameId);
    const afterFrames = normalizeFrameOrder(remaining);
    this.frames = afterFrames;
    if (this.activeFrameId === frameId) {
      this.activeFrameId = afterFrames[Math.min(idx, afterFrames.length - 1)]?.id ?? null;
    }
    this.pushUndo({
      kind: 'delete-frame',
      frame: removed,
      beforeFrames,
      afterFrames: afterFrames.map(cloneFrame),
      beforeActiveFrameId,
      afterActiveFrameId: this.activeFrameId,
    });
    this.redoStack = [];
    this.revision += 1;
    return removed;
  }

  duplicateFrame(
    frameId: string,
    offsetX?: number,
    offsetY = 0,
    createId: () => string = createOperationId,
  ): { frame: FrameObject; newObjectIds: string[] } | null {
    const src = this.frames.find((f) => f.id === frameId);
    if (!src) return null;
    const beforeFrames = this.getFrames();
    const dx = offsetX ?? src.width + 64;
    const dy = offsetY;

    const newFrame: FrameObject = {
      ...cloneFrame(src),
      id: createId(),
      title: `${src.title} Copy`.slice(0, 80),
      order: src.order + 1,
      x: src.x + dx,
      y: src.y + dy,
      createdAtMs: Date.now(),
    };

    const inFrame = (cx: number, cy: number) =>
      cx >= src.x && cx <= src.x + src.width && cy >= src.y && cy <= src.y + src.height;

    const newStrokes: StrokeRecord[] = [];
    const newTexts: TextObject[] = [];
    const newImages: ImageObject[] = [];
    const newShapes: ShapeObject[] = [];
    const newObjectIds: string[] = [newFrame.id];

    for (const s of this.strokes) {
      if (s.points.length === 0) continue;
      let sx = 0;
      let sy = 0;
      for (const pt of s.points) {
        sx += pt.x;
        sy += pt.y;
      }
      if (inFrame(sx / s.points.length, sy / s.points.length)) {
        const copy: StrokeRecord = {
          ...cloneStroke(s),
          id: createId(),
          points: s.points.map((pt) => ({ ...pt, x: pt.x + dx, y: pt.y + dy })),
          createdAtMs: Date.now(),
        };
        newStrokes.push(copy);
        newObjectIds.push(copy.id);
      }
    }

    for (const t of this.texts) {
      if (inFrame(t.x + t.width * 0.5, t.y + t.fontSize * 0.5)) {
        const copy: TextObject = {
          ...cloneText(t),
          id: createId(),
          x: t.x + dx,
          y: t.y + dy,
          createdAtMs: Date.now(),
        };
        newTexts.push(copy);
        newObjectIds.push(copy.id);
      }
    }

    for (const img of this.images) {
      if (inFrame(img.x + img.width * 0.5, img.y + img.height * 0.5)) {
        const copy: ImageObject = {
          ...cloneImage(img),
          id: createId(),
          x: img.x + dx,
          y: img.y + dy,
          createdAtMs: Date.now(),
        };
        newImages.push(copy);
        newObjectIds.push(copy.id);
      }
    }

    for (const sh of this.shapes) {
      if (inFrame(sh.x + sh.width * 0.5, sh.y + sh.height * 0.5)) {
        const copy: ShapeObject = {
          ...cloneShape(sh),
          id: createId(),
          x: sh.x + dx,
          y: sh.y + dy,
          vertices: sh.vertices?.map((v) => ({ x: v.x + dx, y: v.y + dy })),
          createdAtMs: Date.now(),
        };
        newShapes.push(copy);
        newObjectIds.push(copy.id);
      }
    }

    // Insert newFrame right after src in order
    const nextList = beforeFrames.slice();
    const insertAt = nextList.findIndex((f) => f.id === src.id) + 1;
    nextList.splice(insertAt, 0, newFrame);
    const afterFrames = nextList.map((f, idx) => ({ ...cloneFrame(f), order: idx }));
    const savedFrame = afterFrames.find((f) => f.id === newFrame.id)!;

    this.frames = afterFrames;
    this.strokes.push(...newStrokes);
    this.texts.push(...newTexts);
    this.images.push(...newImages);
    this.shapes.push(...newShapes);
    this.activeFrameId = savedFrame.id;

    this.pushUndo({
      kind: 'duplicate-frame',
      frame: cloneFrame(savedFrame),
      beforeFrames,
      afterFrames: afterFrames.map(cloneFrame),
      strokes: newStrokes.map(cloneStroke),
      texts: newTexts.map(cloneText),
      images: newImages.map(cloneImage),
      shapes: newShapes.map(cloneShape),
    });
    this.redoStack = [];
    this.revision += 1;
    return { frame: cloneFrame(savedFrame), newObjectIds };
  }

  // ---------- Layers ----------

  getLayers(): LayerRecord[] {
    return this.layers.map(cloneLayer).sort((a, b) => a.order - b.order);
  }

  getActiveLayerId(): string {
    return this.activeLayerId;
  }

  getEditableLayerIds(): Set<string> {
    return new Set(this.layers.filter((l) => l.visible && !l.locked).map((l) => l.id));
  }

  getVisibleLayerIds(): Set<string> {
    return new Set(this.layers.filter((l) => l.visible).map((l) => l.id));
  }

  isLayerEditable(layerId: string | undefined): boolean {
    const id = layerId ?? this.activeLayerId;
    const layer = this.layers.find((l) => l.id === id);
    if (!layer) return true;
    return layer.visible && !layer.locked;
  }

  createLayer(name: string, id = `layer-${createOperationId().slice(0, 8)}`): LayerRecord {
    const beforeLayers = this.getLayers();
    const beforeActive = this.activeLayerId;
    const nextOrder =
      this.layers.length > 0 ? Math.max(...this.layers.map((l) => l.order)) + 1 : 0;
    const created: LayerRecord = {
      id,
      name: name.trim() || `Layer ${nextOrder + 1}`,
      visible: true,
      locked: false,
      order: nextOrder,
    };
    this.layers.push(created);
    this.activeLayerId = created.id;
    this.pushUndo({
      kind: 'layers',
      beforeLayers,
      afterLayers: this.getLayers(),
      beforeActiveLayerId: beforeActive,
      afterActiveLayerId: this.activeLayerId,
    });
    this.redoStack.length = 0;
    this.revision += 1;
    return cloneLayer(created);
  }

  updateLayer(
    layerId: string,
    patch: Partial<Pick<LayerRecord, 'name' | 'visible' | 'locked'>>,
  ): LayerRecord | null {
    const target = this.layers.find((l) => l.id === layerId);
    if (!target) return null;
    const beforeLayers = this.getLayers();
    const beforeActive = this.activeLayerId;
    if (patch.name !== undefined && patch.name.trim()) target.name = patch.name.trim();
    if (patch.visible !== undefined) target.visible = patch.visible;
    if (patch.locked !== undefined) target.locked = patch.locked;
    this.pushUndo({
      kind: 'layers',
      beforeLayers,
      afterLayers: this.getLayers(),
      beforeActiveLayerId: beforeActive,
      afterActiveLayerId: this.activeLayerId,
    });
    this.redoStack.length = 0;
    this.revision += 1;
    return cloneLayer(target);
  }

  reorderLayers(orderedIds: readonly string[]): boolean {
    const beforeLayers = this.getLayers();
    const beforeActive = this.activeLayerId;
    const map = new Map(this.layers.map((l) => [l.id, l]));
    const next: LayerRecord[] = [];
    let order = 0;
    for (const id of orderedIds) {
      const l = map.get(id);
      if (l) {
        next.push({ ...l, order });
        order += 1;
        map.delete(id);
      }
    }
    for (const remaining of map.values()) {
      next.push({ ...remaining, order });
      order += 1;
    }
    if (next.length === 0) return false;
    this.layers = next;
    this.pushUndo({
      kind: 'layers',
      beforeLayers,
      afterLayers: this.getLayers(),
      beforeActiveLayerId: beforeActive,
      afterActiveLayerId: this.activeLayerId,
    });
    this.redoStack.length = 0;
    this.revision += 1;
    return true;
  }

  setActiveLayer(layerId: string): boolean {
    if (!this.layers.some((l) => l.id === layerId)) return false;
    this.activeLayerId = layerId;
    this.revision += 1;
    return true;
  }

  // ---------- Strokes & Shape Erasing ----------

  startStroke(params: {
    strokeId: string;
    tool: DrawingTool;
    style?: InkStyle;
    color: string;
    size: number;
    opacity: number;
    point: InkPoint;
    authorRole: ClientRole;
    authorSessionId: string;
    createdAtMs: number;
    layerId?: string;
  }): StrokeRecord {
    const stroke: StrokeRecord = {
      id: params.strokeId,
      tool: params.tool,
      style: params.style,
      color: params.color,
      size: params.size,
      opacity: params.opacity,
      points: [{ ...params.point }],
      authorRole: params.authorRole,
      authorSessionId: params.authorSessionId,
      createdAtMs: params.createdAtMs,
      committed: false,
      layerId: params.layerId ?? this.activeLayerId,
    };
    this.activeStrokes.set(stroke.id, stroke);
    this.revision += 1;
    return stroke;
  }

  appendStroke(strokeId: string, points: readonly InkPoint[]): StrokeRecord | null {
    const active = this.activeStrokes.get(strokeId);
    if (!active) return null;
    for (const pt of points) {
      active.points.push({ ...pt });
    }
    this.revision += 1;
    return active;
  }

  commitStroke(strokeId: string, finalPoints?: readonly InkPoint[]): StrokeRecord | null {
    const active = this.activeStrokes.get(strokeId);
    if (!active) return null;
    if (finalPoints && finalPoints.length > 0) {
      for (const pt of finalPoints) {
        active.points.push({ ...pt });
      }
    }
    active.committed = true;
    this.activeStrokes.delete(strokeId);
    this.strokes.push(active);
    this.pushUndo({ kind: 'add', stroke: cloneStroke(active) });
    this.redoStack.length = 0;
    this.revision += 1;
    return active;
  }

  eraseObjects(
    strokeIds: readonly string[],
    shapeIds: readonly string[] = [],
  ): EraseObjectsResult {
    if (strokeIds.length === 0 && shapeIds.length === 0) {
      return { removedStrokes: [], removedShapes: [] };
    }

    const strokeSet = new Set(strokeIds);
    const shapeSet = new Set(shapeIds);
    const removedStrokes: Array<{ index: number; stroke: StrokeRecord }> = [];
    const nextStrokes: StrokeRecord[] = [];

    for (let i = 0; i < this.strokes.length; i += 1) {
      const s = this.strokes[i];
      if (strokeSet.has(s.id) && this.isLayerEditable(s.layerId)) {
        removedStrokes.push({ index: i, stroke: cloneStroke(s) });
      } else {
        nextStrokes.push(s);
      }
    }

    for (const id of strokeSet) {
      this.activeStrokes.delete(id);
    }

    const removedShapes: Array<{ index: number; shape: ShapeObject }> = [];
    const nextShapes: ShapeObject[] = [];

    for (let i = 0; i < this.shapes.length; i += 1) {
      const sh = this.shapes[i];
      if (shapeSet.has(sh.id) && this.isLayerEditable(sh.layerId)) {
        removedShapes.push({ index: i, shape: cloneShape(sh) });
      } else {
        nextShapes.push(sh);
      }
    }

    if (removedStrokes.length === 0 && removedShapes.length === 0) {
      return { removedStrokes: [], removedShapes: [] };
    }

    this.strokes = nextStrokes;
    this.shapes = nextShapes;
    this.pushUndo({
      kind: 'erase',
      strokes: removedStrokes,
      shapes: removedShapes.length > 0 ? removedShapes : undefined,
    });
    this.redoStack.length = 0;
    this.revision += 1;
    return {
      removedStrokes: removedStrokes.map((r) => r.stroke),
      removedShapes: removedShapes.map((r) => r.shape),
    };
  }

  eraseStrokes(strokeIds: readonly string[], shapeIds: readonly string[] = []): StrokeRecord[] {
    return this.eraseObjects(strokeIds, shapeIds).removedStrokes;
  }

  eraseArea(
    cx: number,
    cy: number,
    radius: number,
    createId: () => string = createOperationId,
  ): AreaEraseResult {
    const removed: Array<{ index: number; stroke: StrokeRecord }> = [];
    const added: StrokeRecord[] = [];
    const nextStrokes: StrokeRecord[] = [];

    for (let i = 0; i < this.strokes.length; i += 1) {
      const s = this.strokes[i];
      if (!this.isLayerEditable(s.layerId)) {
        nextStrokes.push(s);
        continue;
      }
      const res = splitStrokeByCircle(s, cx, cy, radius, createId);
      if (!res.changed) {
        nextStrokes.push(s);
      } else {
        removed.push({ index: i, stroke: cloneStroke(s) });
        for (const piece of res.pieces) {
          const cloned = cloneStroke(piece);
          added.push(cloned);
          nextStrokes.push(cloned);
        }
      }
    }

    const removedShapes: Array<{ index: number; shape: ShapeObject }> = [];
    const nextShapes: ShapeObject[] = [];
    for (let i = 0; i < this.shapes.length; i += 1) {
      const sh = this.shapes[i];
      if (this.isLayerEditable(sh.layerId) && hitTestShape(sh, cx, cy, radius)) {
        removedShapes.push({ index: i, shape: cloneShape(sh) });
      } else {
        nextShapes.push(sh);
      }
    }

    if (removed.length === 0 && removedShapes.length === 0) {
      return { removedStrokeIds: [], removedShapeIds: [], addedStrokes: [] };
    }

    this.strokes = nextStrokes;
    this.shapes = nextShapes;
    this.pushUndo({
      kind: 'area-erase',
      removed,
      added: added.map(cloneStroke),
      removedShapes: removedShapes.length > 0 ? removedShapes : undefined,
    });
    this.redoStack.length = 0;
    this.revision += 1;
    return {
      removedStrokeIds: removed.map((r) => r.stroke.id),
      removedShapeIds: removedShapes.map((r) => r.shape.id),
      addedStrokes: added,
    };
  }

  applyAreaEraseDelta(
    removedStrokeIds: readonly string[],
    addedStrokes: readonly StrokeRecord[],
    removedShapeIds: readonly string[] = [],
  ): void {
    const removedSet = new Set(removedStrokeIds);
    this.strokes = this.strokes.filter((s) => !removedSet.has(s.id));
    for (const piece of addedStrokes) {
      this.strokes.push(cloneStroke(piece));
    }
    if (removedShapeIds.length > 0) {
      const removedShapeSet = new Set(removedShapeIds);
      this.shapes = this.shapes.filter((sh) => !removedShapeSet.has(sh.id));
    }
    this.revision += 1;
  }

  // ---------- Text & Images ----------

  upsertText(text: TextObject): TextObject {
    const idx = this.texts.findIndex((t) => t.id === text.id);
    const before = idx >= 0 ? cloneText(this.texts[idx]) : null;
    const after = cloneText({
      ...text,
      layerId: text.layerId || this.activeLayerId,
    });
    if (idx >= 0) {
      this.texts[idx] = after;
    } else {
      this.texts.push(after);
    }
    this.pushUndo({ kind: 'upsert-text', before, after: cloneText(after) });
    this.redoStack.length = 0;
    this.revision += 1;
    return cloneText(after);
  }

  addImage(image: ImageObject): ImageObject {
    const next = cloneImage({
      ...image,
      layerId: image.layerId || this.activeLayerId,
    });
    this.images.push(next);
    this.pushUndo({ kind: 'add-image', image: cloneImage(next) });
    this.redoStack.length = 0;
    this.revision += 1;
    return cloneImage(next);
  }

  // ---------- Exact Geometric Shapes ----------

  upsertShape(shape: ShapeObject): ShapeObject {
    const idx = this.shapes.findIndex((s) => s.id === shape.id);
    const before = idx >= 0 ? cloneShape(this.shapes[idx]) : null;
    const after = cloneShape({
      ...shape,
      layerId: shape.layerId || this.activeLayerId,
    });
    if (idx >= 0) this.shapes[idx] = after;
    else this.shapes.push(after);
    this.pushUndo({ kind: 'upsert-shape', before, after: cloneShape(after) });
    this.redoStack.length = 0;
    this.revision += 1;
    return cloneShape(after);
  }

  /**
   * Atomically converts a raw stroke into an exact shape upon explicit user confirmation.
   * One Undo restores the exact original raw stroke!
   */
  convertStrokeToShape(strokeId: string, shape: ShapeObject): boolean {
    const idx = this.strokes.findIndex((s) => s.id === strokeId);
    if (idx < 0) return false;
    const original = cloneStroke(this.strokes[idx]);
    if (!this.isLayerEditable(original.layerId)) return false;

    const nextShape = cloneShape({
      ...shape,
      layerId: original.layerId ?? this.activeLayerId,
    });
    this.strokes.splice(idx, 1);
    this.shapes.push(nextShape);
    this.pushUndo({
      kind: 'convert-stroke',
      strokeIndex: idx,
      stroke: original,
      shape: cloneShape(nextShape),
    });
    this.redoStack.length = 0;
    this.revision += 1;
    return true;
  }

  // ---------- Multi-Object Transform, Delete, Duplicate ----------

  transformObjects(ids: readonly string[], tx: AffineTransform): boolean {
    const idSet = new Set(ids);
    const beforeStrokes: StrokeRecord[] = [];
    const afterStrokes: StrokeRecord[] = [];
    const beforeTexts: TextObject[] = [];
    const afterTexts: TextObject[] = [];
    const beforeImages: ImageObject[] = [];
    const afterImages: ImageObject[] = [];
    const beforeShapes: ShapeObject[] = [];
    const afterShapes: ShapeObject[] = [];

    this.strokes = this.strokes.map((s) => {
      if (!idSet.has(s.id) || !this.isLayerEditable(s.layerId)) return s;
      beforeStrokes.push(cloneStroke(s));
      const updated = applyTransformToStroke(s, tx);
      afterStrokes.push(cloneStroke(updated));
      return updated;
    });

    this.texts = this.texts.map((t) => {
      if (!idSet.has(t.id) || !this.isLayerEditable(t.layerId)) return t;
      beforeTexts.push(cloneText(t));
      const updated = applyTransformToText(t, tx);
      afterTexts.push(cloneText(updated));
      return updated;
    });

    this.images = this.images.map((img) => {
      if (!idSet.has(img.id) || !this.isLayerEditable(img.layerId)) return img;
      beforeImages.push(cloneImage(img));
      const updated = applyTransformToImage(img, tx);
      afterImages.push(cloneImage(updated));
      return updated;
    });

    this.shapes = this.shapes.map((sh) => {
      if (!idSet.has(sh.id) || !this.isLayerEditable(sh.layerId)) return sh;
      beforeShapes.push(cloneShape(sh));
      const updated = applyTransformToShape(sh, tx);
      afterShapes.push(cloneShape(updated));
      return updated;
    });

    if (
      beforeStrokes.length === 0 &&
      beforeTexts.length === 0 &&
      beforeImages.length === 0 &&
      beforeShapes.length === 0
    ) {
      return false;
    }

    this.pushUndo({
      kind: 'transform-objects',
      beforeStrokes,
      afterStrokes,
      beforeTexts,
      afterTexts,
      beforeImages,
      afterImages,
      beforeShapes,
      afterShapes,
    });
    this.redoStack.length = 0;
    this.revision += 1;
    return true;
  }

  deleteObjects(ids: readonly string[]): boolean {
    const idSet = new Set(ids);
    const strokes: Array<{ index: number; stroke: StrokeRecord }> = [];
    const texts: Array<{ index: number; text: TextObject }> = [];
    const images: Array<{ index: number; image: ImageObject }> = [];
    const shapes: Array<{ index: number; shape: ShapeObject }> = [];

    this.strokes = this.strokes.filter((s, i) => {
      if (idSet.has(s.id) && this.isLayerEditable(s.layerId)) {
        strokes.push({ index: i, stroke: cloneStroke(s) });
        return false;
      }
      return true;
    });
    this.texts = this.texts.filter((t, i) => {
      if (idSet.has(t.id) && this.isLayerEditable(t.layerId)) {
        texts.push({ index: i, text: cloneText(t) });
        return false;
      }
      return true;
    });
    this.images = this.images.filter((img, i) => {
      if (idSet.has(img.id) && this.isLayerEditable(img.layerId)) {
        images.push({ index: i, image: cloneImage(img) });
        return false;
      }
      return true;
    });
    this.shapes = this.shapes.filter((sh, i) => {
      if (idSet.has(sh.id) && this.isLayerEditable(sh.layerId)) {
        shapes.push({ index: i, shape: cloneShape(sh) });
        return false;
      }
      return true;
    });

    if (
      strokes.length === 0 &&
      texts.length === 0 &&
      images.length === 0 &&
      shapes.length === 0
    ) {
      return false;
    }

    this.pushUndo({ kind: 'delete-objects', strokes, texts, images, shapes });
    this.redoStack.length = 0;
    this.revision += 1;
    return true;
  }

  duplicateObjects(
    ids: readonly string[],
    offsetX: number,
    offsetY: number,
    createId: () => string = createOperationId,
  ): string[] {
    const idSet = new Set(ids);
    const newStrokes: StrokeRecord[] = [];
    const newTexts: TextObject[] = [];
    const newImages: ImageObject[] = [];
    const newShapes: ShapeObject[] = [];
    const newIds: string[] = [];
    const now = Date.now();

    for (const s of this.strokes) {
      if (!idSet.has(s.id)) continue;
      const copy: StrokeRecord = {
        ...cloneStroke(s),
        id: createId(),
        points: s.points.map((p) => ({ ...p, x: p.x + offsetX, y: p.y + offsetY })),
        createdAtMs: now,
        committed: true,
      };
      newStrokes.push(copy);
      newIds.push(copy.id);
    }

    for (const t of this.texts) {
      if (!idSet.has(t.id)) continue;
      const copy: TextObject = {
        ...cloneText(t),
        id: createId(),
        x: t.x + offsetX,
        y: t.y + offsetY,
        createdAtMs: now,
      };
      newTexts.push(copy);
      newIds.push(copy.id);
    }

    for (const img of this.images) {
      if (!idSet.has(img.id)) continue;
      const copy: ImageObject = {
        ...cloneImage(img),
        id: createId(),
        x: img.x + offsetX,
        y: img.y + offsetY,
        createdAtMs: now,
      };
      newImages.push(copy);
      newIds.push(copy.id);
    }

    for (const sh of this.shapes) {
      if (!idSet.has(sh.id)) continue;
      const copy: ShapeObject = {
        ...cloneShape(sh),
        id: createId(),
        x: sh.x + offsetX,
        y: sh.y + offsetY,
        vertices: sh.vertices?.map((v) => ({ x: v.x + offsetX, y: v.y + offsetY })),
        createdAtMs: now,
      };
      newShapes.push(copy);
      newIds.push(copy.id);
    }

    if (newIds.length === 0) return [];

    this.strokes.push(...newStrokes);
    this.texts.push(...newTexts);
    this.images.push(...newImages);
    this.shapes.push(...newShapes);
    this.pushUndo({
      kind: 'duplicate-objects',
      strokes: newStrokes.map(cloneStroke),
      texts: newTexts.map(cloneText),
      images: newImages.map(cloneImage),
      shapes: newShapes.map(cloneShape),
    });
    this.redoStack.length = 0;
    this.revision += 1;
    return newIds;
  }

  // ---------- Background & History ----------

  setBackground(background: CanvasBackground): boolean {
    if (this.background === background) return false;
    const from = this.background;
    this.background = background;
    this.pushUndo({ kind: 'background', from, to: background });
    this.redoStack.length = 0;
    this.revision += 1;
    return true;
  }

  undo(): boolean {
    const entry = this.undoStack.pop();
    if (!entry) return false;

    switch (entry.kind) {
      case 'add':
        this.strokes = this.strokes.filter((s) => s.id !== entry.stroke.id);
        break;
      case 'erase': {
        const sorted = [...entry.strokes].sort((a, b) => a.index - b.index);
        for (const item of sorted) {
          this.strokes.splice(Math.min(item.index, this.strokes.length), 0, cloneStroke(item.stroke));
        }
        for (const item of [...(entry.shapes ?? [])].sort((a, b) => a.index - b.index)) {
          this.shapes.splice(Math.min(item.index, this.shapes.length), 0, cloneShape(item.shape));
        }
        break;
      }
      case 'area-erase': {
        const addedIds = new Set(entry.added.map((s) => s.id));
        this.strokes = this.strokes.filter((s) => !addedIds.has(s.id));
        const sorted = [...entry.removed].sort((a, b) => a.index - b.index);
        for (const item of sorted) {
          this.strokes.splice(Math.min(item.index, this.strokes.length), 0, cloneStroke(item.stroke));
        }
        for (const item of [...(entry.removedShapes ?? [])].sort((a, b) => a.index - b.index)) {
          this.shapes.splice(Math.min(item.index, this.shapes.length), 0, cloneShape(item.shape));
        }
        break;
      }
      case 'background':
        this.background = entry.from;
        break;
      case 'upsert-text':
        if (entry.before === null) {
          this.texts = this.texts.filter((t) => t.id !== entry.after.id);
        } else {
          const idx = this.texts.findIndex((t) => t.id === entry.before!.id);
          if (idx >= 0) this.texts[idx] = cloneText(entry.before);
          else this.texts.push(cloneText(entry.before));
        }
        break;
      case 'add-image':
        this.images = this.images.filter((img) => img.id !== entry.image.id);
        break;
      case 'upsert-shape':
        if (entry.before === null) {
          this.shapes = this.shapes.filter((s) => s.id !== entry.after.id);
        } else {
          const idx = this.shapes.findIndex((s) => s.id === entry.before!.id);
          if (idx >= 0) this.shapes[idx] = cloneShape(entry.before);
          else this.shapes.push(cloneShape(entry.before));
        }
        break;
      case 'convert-stroke':
        this.shapes = this.shapes.filter((s) => s.id !== entry.shape.id);
        this.strokes.splice(
          Math.min(entry.strokeIndex, this.strokes.length),
          0,
          cloneStroke(entry.stroke),
        );
        break;
      case 'delete-objects': {
        for (const item of [...entry.strokes].sort((a, b) => a.index - b.index)) {
          this.strokes.splice(Math.min(item.index, this.strokes.length), 0, cloneStroke(item.stroke));
        }
        for (const item of [...entry.texts].sort((a, b) => a.index - b.index)) {
          this.texts.splice(Math.min(item.index, this.texts.length), 0, cloneText(item.text));
        }
        for (const item of [...entry.images].sort((a, b) => a.index - b.index)) {
          this.images.splice(Math.min(item.index, this.images.length), 0, cloneImage(item.image));
        }
        for (const item of [...(entry.shapes ?? [])].sort((a, b) => a.index - b.index)) {
          this.shapes.splice(Math.min(item.index, this.shapes.length), 0, cloneShape(item.shape));
        }
        break;
      }
      case 'duplicate-objects': {
        const sIds = new Set(entry.strokes.map((s) => s.id));
        const tIds = new Set(entry.texts.map((t) => t.id));
        const iIds = new Set(entry.images.map((i) => i.id));
        const shIds = new Set((entry.shapes ?? []).map((sh) => sh.id));
        this.strokes = this.strokes.filter((s) => !sIds.has(s.id));
        this.texts = this.texts.filter((t) => !tIds.has(t.id));
        this.images = this.images.filter((i) => !iIds.has(i.id));
        this.shapes = this.shapes.filter((sh) => !shIds.has(sh.id));
        break;
      }
      case 'transform-objects': {
        const sMap = new Map(entry.beforeStrokes.map((s) => [s.id, s]));
        const tMap = new Map(entry.beforeTexts.map((t) => [t.id, t]));
        const iMap = new Map(entry.beforeImages.map((i) => [i.id, i]));
        const shMap = new Map((entry.beforeShapes ?? []).map((sh) => [sh.id, sh]));
        this.strokes = this.strokes.map((s) => (sMap.has(s.id) ? cloneStroke(sMap.get(s.id)!) : s));
        this.texts = this.texts.map((t) => (tMap.has(t.id) ? cloneText(tMap.get(t.id)!) : t));
        this.images = this.images.map((i) => (iMap.has(i.id) ? cloneImage(iMap.get(i.id)!) : i));
        this.shapes = this.shapes.map((sh) => (shMap.has(sh.id) ? cloneShape(shMap.get(sh.id)!) : sh));
        break;
      }
      case 'layers':
        this.layers = entry.beforeLayers.map(cloneLayer);
        this.activeLayerId = entry.beforeActiveLayerId;
        break;
      case 'upsert-frame':
        if (entry.before) {
          const idx = this.frames.findIndex((f) => f.id === entry.after.id);
          if (idx >= 0) this.frames[idx] = cloneFrame(entry.before);
          else this.frames.push(cloneFrame(entry.before));
          this.frames = normalizeFrameOrder(this.frames);
        } else {
          this.frames = normalizeFrameOrder(this.frames.filter((f) => f.id !== entry.after.id));
          if (this.activeFrameId === entry.after.id) this.activeFrameId = null;
        }
        break;
      case 'reorder-frames':
        this.frames = entry.beforeFrames.map(cloneFrame);
        break;
      case 'delete-frame':
        this.frames = entry.beforeFrames.map(cloneFrame);
        this.activeFrameId = entry.beforeActiveFrameId;
        break;
      case 'import-pdf': {
        this.layers = entry.beforeLayers.map(cloneLayer);
        this.frames = entry.beforeFrames.map(cloneFrame);
        const rmIds = new Set(entry.images.map((im) => im.id));
        this.images = this.images.filter((im) => !rmIds.has(im.id));
        if (this.activeFrameId && !this.frames.some((f) => f.id === this.activeFrameId)) {
          this.activeFrameId = this.frames[0]?.id ?? null;
        }
        break;
      }
      case 'duplicate-frame': {
        this.frames = entry.beforeFrames.map(cloneFrame);
        const sIds = new Set(entry.strokes.map((st) => st.id));
        const tIds = new Set(entry.texts.map((t) => t.id));
        const iIds = new Set(entry.images.map((i) => i.id));
        const shIds = new Set(entry.shapes.map((sh) => sh.id));
        this.strokes = this.strokes.filter((st) => !sIds.has(st.id));
        this.texts = this.texts.filter((t) => !tIds.has(t.id));
        this.images = this.images.filter((i) => !iIds.has(i.id));
        this.shapes = this.shapes.filter((sh) => !shIds.has(sh.id));
        if (this.activeFrameId === entry.frame.id) this.activeFrameId = null;
        break;
      }
    }

    this.redoStack.push(entry);
    this.revision += 1;
    return true;
  }

  redo(): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;

    switch (entry.kind) {
      case 'add':
        if (!this.strokes.some((s) => s.id === entry.stroke.id)) {
          this.strokes.push(cloneStroke(entry.stroke));
        }
        break;
      case 'erase': {
        const ids = new Set(entry.strokes.map((s) => s.stroke.id));
        this.strokes = this.strokes.filter((s) => !ids.has(s.id));
        if (entry.shapes && entry.shapes.length > 0) {
          const shIds = new Set(entry.shapes.map((s) => s.shape.id));
          this.shapes = this.shapes.filter((sh) => !shIds.has(sh.id));
        }
        break;
      }
      case 'area-erase': {
        const removedIds = new Set(entry.removed.map((r) => r.stroke.id));
        this.strokes = this.strokes.filter((s) => !removedIds.has(s.id));
        for (const piece of entry.added) this.strokes.push(cloneStroke(piece));
        if (entry.removedShapes && entry.removedShapes.length > 0) {
          const shIds = new Set(entry.removedShapes.map((s) => s.shape.id));
          this.shapes = this.shapes.filter((sh) => !shIds.has(sh.id));
        }
        break;
      }
      case 'background':
        this.background = entry.to;
        break;
      case 'upsert-text': {
        const idx = this.texts.findIndex((t) => t.id === entry.after.id);
        if (idx >= 0) this.texts[idx] = cloneText(entry.after);
        else this.texts.push(cloneText(entry.after));
        break;
      }
      case 'add-image':
        if (!this.images.some((i) => i.id === entry.image.id)) {
          this.images.push(cloneImage(entry.image));
        }
        break;
      case 'upsert-shape': {
        const idx = this.shapes.findIndex((s) => s.id === entry.after.id);
        if (idx >= 0) this.shapes[idx] = cloneShape(entry.after);
        else this.shapes.push(cloneShape(entry.after));
        break;
      }
      case 'convert-stroke':
        this.strokes = this.strokes.filter((s) => s.id !== entry.stroke.id);
        if (!this.shapes.some((s) => s.id === entry.shape.id)) {
          this.shapes.push(cloneShape(entry.shape));
        }
        break;
      case 'delete-objects': {
        const sIds = new Set(entry.strokes.map((s) => s.stroke.id));
        const tIds = new Set(entry.texts.map((t) => t.text.id));
        const iIds = new Set(entry.images.map((i) => i.image.id));
        const shIds = new Set((entry.shapes ?? []).map((sh) => sh.shape.id));
        this.strokes = this.strokes.filter((s) => !sIds.has(s.id));
        this.texts = this.texts.filter((t) => !tIds.has(t.id));
        this.images = this.images.filter((i) => !iIds.has(i.id));
        this.shapes = this.shapes.filter((sh) => !shIds.has(sh.id));
        break;
      }
      case 'duplicate-objects':
        this.strokes.push(...entry.strokes.map(cloneStroke));
        this.texts.push(...entry.texts.map(cloneText));
        this.images.push(...entry.images.map(cloneImage));
        this.shapes.push(...(entry.shapes ?? []).map(cloneShape));
        break;
      case 'transform-objects': {
        const sMap = new Map(entry.afterStrokes.map((s) => [s.id, s]));
        const tMap = new Map(entry.afterTexts.map((t) => [t.id, t]));
        const iMap = new Map(entry.afterImages.map((i) => [i.id, i]));
        const shMap = new Map((entry.afterShapes ?? []).map((sh) => [sh.id, sh]));
        this.strokes = this.strokes.map((s) => (sMap.has(s.id) ? cloneStroke(sMap.get(s.id)!) : s));
        this.texts = this.texts.map((t) => (tMap.has(t.id) ? cloneText(tMap.get(t.id)!) : t));
        this.images = this.images.map((i) => (iMap.has(i.id) ? cloneImage(iMap.get(i.id)!) : i));
        this.shapes = this.shapes.map((sh) => (shMap.has(sh.id) ? cloneShape(shMap.get(sh.id)!) : sh));
        break;
      }
      case 'layers':
        this.layers = entry.afterLayers.map(cloneLayer);
        this.activeLayerId = entry.afterActiveLayerId;
        break;
      case 'upsert-frame': {
        const idx = this.frames.findIndex((f) => f.id === entry.after.id);
        if (idx >= 0) this.frames[idx] = cloneFrame(entry.after);
        else this.frames.push(cloneFrame(entry.after));
        this.frames = normalizeFrameOrder(this.frames);
        break;
      }
      case 'reorder-frames':
        this.frames = entry.afterFrames.map(cloneFrame);
        break;
      case 'delete-frame':
        this.frames = entry.afterFrames.map(cloneFrame);
        this.activeFrameId = entry.afterActiveFrameId;
        break;
      case 'import-pdf': {
        this.layers = entry.afterLayers.map(cloneLayer);
        this.frames = entry.afterFrames.map(cloneFrame);
        for (const img of entry.images) this.images.push(cloneImage(img));
        break;
      }
      case 'duplicate-frame':
        this.frames = entry.afterFrames.map(cloneFrame);
        this.strokes.push(...entry.strokes.map(cloneStroke));
        this.texts.push(...entry.texts.map(cloneText));
        this.images.push(...entry.images.map(cloneImage));
        this.shapes.push(...entry.shapes.map(cloneShape));
        break;
    }

    this.undoStack.push(entry);
    this.revision += 1;
    return true;
  }

  /**
   * Bounds memory usage during long sessions by pruning oldest history entries
   * beyond count or point budget without touching committed document state.
   */
  compactHistory(
    maxEntries = DEFAULT_HISTORY_ENTRY_LIMIT,
    maxPoints = DEFAULT_HISTORY_POINT_BUDGET,
  ): CompactionResult {
    let pruned = 0;
    while (this.undoStack.length > maxEntries) {
      this.undoStack.shift();
      pruned += 1;
    }

    let totalPoints = this.undoStack.reduce((sum, e) => sum + estimateHistoryEntryPoints(e), 0);
    while (totalPoints > maxPoints && this.undoStack.length > 1) {
      const oldest = this.undoStack.shift();
      if (oldest) {
        totalPoints -= estimateHistoryEntryPoints(oldest);
        pruned += 1;
      }
    }

    return { prunedCount: pruned, remainingEntries: this.undoStack.length };
  }

  // ---------- Accessors & Serialization ----------

  getCommittedCount(): number {
    return this.strokes.length;
  }

  getAllStrokes(): StrokeRecord[] {
    return [
      ...this.strokes.map(cloneStroke),
      ...Array.from(this.activeStrokes.values(), cloneStroke),
    ];
  }

  getCommittedStrokes(): StrokeRecord[] {
    return this.strokes.map(cloneStroke);
  }

  getTexts(): TextObject[] {
    return this.texts.map(cloneText);
  }

  getImages(): ImageObject[] {
    return this.images.map(cloneImage);
  }

  getShapes(): ShapeObject[] {
    return this.shapes.map(cloneShape);
  }

  getHistoryLength(): number {
    return this.undoStack.length;
  }

  getSnapshot(): DocumentSnapshot {
    return {
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      revision: this.revision,
      background: this.background,
      strokes: this.getAllStrokes(),
      texts: this.getTexts(),
      images: this.getImages(),
      shapes: this.getShapes(),
      frames: this.getFrames(),
      activeFrameId: this.activeFrameId,
      focusMaskEnabled: this.focusMaskEnabled,
      layers: this.getLayers(),
      activeLayerId: this.activeLayerId,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    };
  }

  loadSnapshot(snapshot: DocumentSnapshot): void {
    const defaultLayer = createDefaultLayer();
    this.schemaVersion = snapshot.schemaVersion ?? DOCUMENT_SCHEMA_VERSION;
    this.revision = snapshot.revision;
    this.background = snapshot.background;
    this.layers =
      snapshot.layers && snapshot.layers.length > 0
        ? snapshot.layers.map(cloneLayer).sort((a, b) => a.order - b.order)
        : [defaultLayer];
    const fallbackLayerId = this.layers[0].id;
    this.activeLayerId =
      snapshot.activeLayerId && this.layers.some((l) => l.id === snapshot.activeLayerId)
        ? snapshot.activeLayerId
        : fallbackLayerId;
    this.strokes = snapshot.strokes
      .filter((s) => s.committed)
      .map((s) => ({ ...cloneStroke(s), layerId: s.layerId ?? fallbackLayerId }));
    this.activeStrokes.clear();
    for (const s of snapshot.strokes) {
      if (!s.committed) {
        this.activeStrokes.set(s.id, { ...cloneStroke(s), layerId: s.layerId ?? fallbackLayerId });
      }
    }
    this.texts = (snapshot.texts ?? []).map((t) => ({
      ...cloneText(t),
      layerId: t.layerId || fallbackLayerId,
    }));
    this.images = (snapshot.images ?? []).map((i) => ({
      ...cloneImage(i),
      layerId: i.layerId || fallbackLayerId,
    }));
    this.shapes = (snapshot.shapes ?? []).map((sh) => ({
      ...cloneShape(sh),
      layerId: sh.layerId || fallbackLayerId,
    }));
    this.frames = normalizeFrameOrder(snapshot.frames ?? []);
    this.activeFrameId =
      snapshot.activeFrameId && this.frames.some((f) => f.id === snapshot.activeFrameId)
        ? snapshot.activeFrameId
        : null;
    this.focusMaskEnabled = Boolean(snapshot.focusMaskEnabled);
  }

  serialize(): SerializedNotebookState {
    return {
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      revision: this.revision,
      background: this.background,
      strokes: this.strokes.map(cloneStroke),
      texts: this.texts.map(cloneText),
      images: this.images.map(cloneImage),
      shapes: this.shapes.map(cloneShape),
      frames: this.getFrames(),
      activeFrameId: this.activeFrameId,
      focusMaskEnabled: this.focusMaskEnabled,
      layers: this.getLayers(),
      activeLayerId: this.activeLayerId,
      undoStack: this.undoStack,
      redoStack: this.redoStack,
    };
  }

  hydrate(state: SerializedNotebookState): void {
    const migrated = migrateDocumentState(state);
    this.schemaVersion = migrated.schemaVersion;
    this.revision = migrated.revision;
    this.background = migrated.background;
    this.strokes = migrated.strokes;
    this.activeStrokes.clear();
    this.texts = migrated.texts;
    this.images = migrated.images;
    this.shapes = migrated.shapes;
    this.frames = migrated.frames;
    this.activeFrameId = migrated.activeFrameId;
    this.focusMaskEnabled = migrated.focusMaskEnabled;
    this.layers = migrated.layers;
    this.activeLayerId = migrated.activeLayerId;
    this.undoStack = migrated.undoStack;
    this.redoStack = migrated.redoStack;
  }

  private pushUndo(entry: HistoryEntry): void {
    this.undoStack.push(entry);
    this.compactHistory();
  }
}
