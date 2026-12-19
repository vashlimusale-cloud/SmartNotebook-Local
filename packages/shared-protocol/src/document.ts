import { splitStrokeByCircle } from './areaErase.js';
import {
  createOperationId,
  type CanvasBackground,
  type ClientRole,
  type DocumentSnapshot,
  type DrawingTool,
  type InkPoint,
  type InkStyle,
  type StrokeRecord,
} from './schemas.js';

export type HistoryEntry =
  | { kind: 'add'; stroke: StrokeRecord }
  | { kind: 'erase'; strokes: Array<{ index: number; stroke: StrokeRecord }> }
  | {
      kind: 'area-erase';
      removed: Array<{ index: number; stroke: StrokeRecord }>;
      added: StrokeRecord[];
    }
  | { kind: 'background'; from: CanvasBackground; to: CanvasBackground };

export interface SerializedNotebookState {
  revision: number;
  background: CanvasBackground;
  strokes: StrokeRecord[];
  undoStack: HistoryEntry[];
  redoStack: HistoryEntry[];
}

export interface AreaEraseResult {
  removedStrokeIds: string[];
  addedStrokes: StrokeRecord[];
}

const MAX_HISTORY_ENTRIES = 250;

function cloneStroke(stroke: StrokeRecord): StrokeRecord {
  return {
    ...stroke,
    points: stroke.points.map((p) => ({ ...p })),
  };
}

/**
 * Authoritative document model (Phase 1).
 * Maintains committed strokes, active strokes, background mode,
 * and deterministic semantic undo/redo stacks (including area-erase splits).
 */
export class NotebookDocument {
  public revision = 0;
  public background: CanvasBackground = 'graph';

  private strokes: StrokeRecord[] = [];
  private activeStrokes = new Map<string, StrokeRecord>();
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];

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

  eraseStrokes(strokeIds: readonly string[]): StrokeRecord[] {
    if (strokeIds.length === 0) return [];
    const targetSet = new Set(strokeIds);
    const removed: Array<{ index: number; stroke: StrokeRecord }> = [];
    const nextStrokes: StrokeRecord[] = [];

    for (let i = 0; i < this.strokes.length; i += 1) {
      const s = this.strokes[i];
      if (targetSet.has(s.id)) {
        removed.push({ index: i, stroke: cloneStroke(s) });
      } else {
        nextStrokes.push(s);
      }
    }

    for (const id of targetSet) {
      this.activeStrokes.delete(id);
    }

    if (removed.length === 0) return [];

    this.strokes = nextStrokes;
    this.pushUndo({ kind: 'erase', strokes: removed });
    this.redoStack.length = 0;
    this.revision += 1;
    return removed.map((r) => r.stroke);
  }

  /**
   * Splits or deletes any committed stroke intersecting the circular area eraser.
   * Recorded as a single atomic history entry so one Undo restores the exact originals.
   */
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

    if (removed.length === 0) {
      return { removedStrokeIds: [], addedStrokes: [] };
    }

    this.strokes = nextStrokes;
    this.pushUndo({ kind: 'area-erase', removed, added: added.map(cloneStroke) });
    this.redoStack.length = 0;
    this.revision += 1;
    return {
      removedStrokeIds: removed.map((r) => r.stroke.id),
      addedStrokes: added,
    };
  }

  /**
   * Applies an authoritative area-erase delta received from the host server.
   */
  applyAreaEraseDelta(removedStrokeIds: readonly string[], addedStrokes: readonly StrokeRecord[]): void {
    const removedSet = new Set(removedStrokeIds);
    this.strokes = this.strokes.filter((s) => !removedSet.has(s.id));
    for (const piece of addedStrokes) {
      this.strokes.push(cloneStroke(piece));
    }
    this.revision += 1;
  }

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

    if (entry.kind === 'add') {
      this.strokes = this.strokes.filter((s) => s.id !== entry.stroke.id);
    } else if (entry.kind === 'erase') {
      const sorted = [...entry.strokes].sort((a, b) => a.index - b.index);
      for (const item of sorted) {
        const idx = Math.min(item.index, this.strokes.length);
        this.strokes.splice(idx, 0, cloneStroke(item.stroke));
      }
    } else if (entry.kind === 'area-erase') {
      const addedIds = new Set(entry.added.map((s) => s.id));
      this.strokes = this.strokes.filter((s) => !addedIds.has(s.id));
      const sorted = [...entry.removed].sort((a, b) => a.index - b.index);
      for (const item of sorted) {
        const idx = Math.min(item.index, this.strokes.length);
        this.strokes.splice(idx, 0, cloneStroke(item.stroke));
      }
    } else if (entry.kind === 'background') {
      this.background = entry.from;
    }

    this.redoStack.push(entry);
    this.revision += 1;
    return true;
  }

  redo(): boolean {
    const entry = this.redoStack.pop();
    if (!entry) return false;

    if (entry.kind === 'add') {
      if (!this.strokes.some((s) => s.id === entry.stroke.id)) {
        this.strokes.push(cloneStroke(entry.stroke));
      }
    } else if (entry.kind === 'erase') {
      const ids = new Set(entry.strokes.map((s) => s.stroke.id));
      this.strokes = this.strokes.filter((s) => !ids.has(s.id));
    } else if (entry.kind === 'area-erase') {
      const removedIds = new Set(entry.removed.map((r) => r.stroke.id));
      this.strokes = this.strokes.filter((s) => !removedIds.has(s.id));
      for (const piece of entry.added) {
        this.strokes.push(cloneStroke(piece));
      }
    } else if (entry.kind === 'background') {
      this.background = entry.to;
    }

    this.undoStack.push(entry);
    this.revision += 1;
    return true;
  }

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

  getSnapshot(): DocumentSnapshot {
    return {
      revision: this.revision,
      background: this.background,
      strokes: this.getAllStrokes(),
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
    };
  }

  loadSnapshot(snapshot: DocumentSnapshot): void {
    this.revision = snapshot.revision;
    this.background = snapshot.background;
    this.strokes = snapshot.strokes.filter((s) => s.committed).map(cloneStroke);
    this.activeStrokes.clear();
    for (const s of snapshot.strokes) {
      if (!s.committed) {
        this.activeStrokes.set(s.id, cloneStroke(s));
      }
    }
  }

  serialize(): SerializedNotebookState {
    return {
      revision: this.revision,
      background: this.background,
      strokes: this.strokes.map(cloneStroke),
      undoStack: this.undoStack,
      redoStack: this.redoStack,
    };
  }

  hydrate(state: SerializedNotebookState): void {
    this.revision = state.revision;
    this.background = state.background;
    this.strokes = state.strokes.map((s) => ({ ...cloneStroke(s), committed: true }));
    this.activeStrokes.clear();
    this.undoStack = state.undoStack ?? [];
    this.redoStack = state.redoStack ?? [];
  }

  private pushUndo(entry: HistoryEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > MAX_HISTORY_ENTRIES) {
      this.undoStack.shift();
    }
  }
}
