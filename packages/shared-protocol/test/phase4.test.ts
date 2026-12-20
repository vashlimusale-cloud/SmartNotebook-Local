import { describe, expect, it } from 'vitest';
import {
  ClientMessageSchema,
  createOperationId,
  DEFAULT_LAYER_ID,
  DOCUMENT_SCHEMA_VERSION,
  isLargeBoxForPageSuggestion,
  migrateDocumentState,
  NotebookDocument,
  PAGE_SIZE_PRESETS,
  ServerMessageSchema,
  type FrameObject,
  type ShapeObject,
  type StrokeRecord,
} from '../src/index.js';

function makeStroke(id: string, x: number, y: number): StrokeRecord {
  return {
    id,
    tool: 'pen',
    color: '#111827',
    size: 3,
    opacity: 1,
    points: [
      { x, y, p: 0.5 },
      { x: x + 80, y: y + 40, p: 0.5 },
    ],
    authorRole: 'phone',
    authorSessionId: 'phone-1',
    createdAtMs: 1000,
    layerId: DEFAULT_LAYER_ID,
  };
}

function makeShape(
  id: string,
  shapeType: ShapeObject['shapeType'],
  x: number,
  y: number,
  width: number,
  height: number,
): ShapeObject {
  return {
    id,
    kind: 'shape',
    shapeType,
    x,
    y,
    width,
    height,
    color: '#1d4ed8',
    strokeWidth: 2.5,
    fillColor: null,
    opacity: 1,
    rotation: 0,
    layerId: DEFAULT_LAYER_ID,
    createdAtMs: 1000,
  };
}

function makeFrame(
  id: string,
  title: string,
  order: number,
  sizePreset: FrameObject['sizePreset'],
  background: FrameObject['background'],
  x: number,
  y: number,
): FrameObject {
  const preset = PAGE_SIZE_PRESETS[sizePreset];
  return {
    id,
    kind: 'frame',
    title,
    order,
    x,
    y,
    width: preset.width,
    height: preset.height,
    sizePreset,
    background,
    createdAtMs: 1000,
  };
}

describe('Phase 4 — Schema v4 Migration, Page Frames, Focus Mask & Protocol', () => {
  it('migrates v1, v2, and v3 notebooks losslessly to schema v4', () => {
    const strokeId = createOperationId();
    const shapeId = createOperationId();
    const textId = createOperationId();
    const stroke = makeStroke(strokeId, 120, 140);
    const shape = makeShape(shapeId, 'rectangle', 200, 200, 180, 120);

    const v1Migrated = migrateDocumentState({
      schemaVersion: 1,
      background: 'ruled',
      strokes: [stroke],
    });
    expect(v1Migrated.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(v1Migrated.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(v1Migrated.strokes).toHaveLength(1);
    expect(v1Migrated.strokes[0].id).toBe(strokeId);
    expect(v1Migrated.frames).toEqual([]);
    expect(v1Migrated.activeFrameId).toBeNull();
    expect(v1Migrated.focusMaskEnabled).toBe(false);

    const v2Migrated = migrateDocumentState({
      schemaVersion: 2,
      background: 'grid',
      strokes: [stroke],
      texts: [
        {
          id: textId,
          kind: 'text',
          x: 50,
          y: 50,
          width: 240,
          text: 'Chapter 1',
          fontSize: 20,
          color: '#111827',
          rotation: 0,
          layerId: DEFAULT_LAYER_ID,
          createdAtMs: 1000,
        },
      ],
    });
    expect(v2Migrated.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(v2Migrated.texts).toHaveLength(1);
    expect(v2Migrated.texts[0].text).toBe('Chapter 1');
    expect(v2Migrated.frames).toEqual([]);

    const v3Migrated = migrateDocumentState({
      schemaVersion: 3,
      background: 'plain',
      strokes: [stroke],
      shapes: [shape],
    });
    expect(v3Migrated.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(v3Migrated.shapes).toHaveLength(1);
    expect(v3Migrated.shapes[0].id).toBe(shapeId);
    expect(v3Migrated.strokes).toHaveLength(1);
    expect(v3Migrated.frames).toEqual([]);
  });

  it('supports mixed A4/A5/Custom frames, per-page templates, reorder, duplicate, delete, and Undo/Redo', () => {
    const doc = new NotebookDocument();

    const f1Id = createOperationId();
    const f2Id = createOperationId();
    const f3Id = createOperationId();
    const p1 = makeFrame(f1Id, 'Page 1 — Algebra', 0, 'a4', 'ruled', 0, 0);
    const p2 = makeFrame(f2Id, 'Page 2 — Graph', 1, 'a5', 'grid', 1200, 0);
    const p3 = makeFrame(f3Id, 'Page 3 — Sketch', 2, 'custom', 'plain', 2100, 0);

    doc.upsertFrame(p1);
    doc.upsertFrame(p2);
    doc.upsertFrame(p3);
    expect(doc.getFrames().map((f) => f.id)).toEqual([f1Id, f2Id, f3Id]);
    expect(doc.getFrames().map((f) => f.background)).toEqual(['ruled', 'grid', 'plain']);

    // Add ink inside Page 1 and outside Page 1
    const sInId = createOperationId();
    const sOutId = createOperationId();
    doc.startStroke({
      strokeId: sInId,
      tool: 'pen',
      color: '#111827',
      size: 3,
      opacity: 1,
      point: { x: 100, y: 120, p: 0.5 },
      authorRole: 'phone',
      authorSessionId: 'p1',
      createdAtMs: 1001,
    });
    doc.commitStroke(sInId, [{ x: 200, y: 160, p: 0.5 }]);

    doc.startStroke({
      strokeId: sOutId,
      tool: 'pen',
      color: '#111827',
      size: 3,
      opacity: 1,
      point: { x: 5000, y: 5000, p: 0.5 },
      authorRole: 'phone',
      authorSessionId: 'p1',
      createdAtMs: 1002,
    });
    doc.commitStroke(sOutId, [{ x: 5100, y: 5060, p: 0.5 }]);

    const shInId = createOperationId();
    doc.upsertShape(makeShape(shInId, 'circle', 300, 300, 120, 120));

    // Reorder: move f3 to front
    doc.reorderFrames([f3Id, f1Id, f2Id]);
    expect(doc.getFrames().map((f) => f.id)).toEqual([f3Id, f1Id, f2Id]);
    expect(doc.getFrames().map((f) => f.order)).toEqual([0, 1, 2]);

    // Undo reorder
    expect(doc.undo()).toBe(true);
    expect(doc.getFrames().map((f) => f.id)).toEqual([f1Id, f2Id, f3Id]);
    // Redo reorder
    expect(doc.redo()).toBe(true);
    expect(doc.getFrames().map((f) => f.id)).toEqual([f3Id, f1Id, f2Id]);

    // Duplicate Page 1 — should clone f1 + contained stroke & shape, NOT sOutId
    const cloned = doc.duplicateFrame(f1Id, 120, 120);
    expect(cloned).not.toBeNull();
    expect(cloned?.frame.title).toBe('Page 1 — Algebra Copy');
    expect(doc.getFrames()).toHaveLength(4);
    expect(doc.getCommittedStrokes()).toHaveLength(3); // sInId, sOutId, + cloned stroke
    expect(doc.getShapes()).toHaveLength(2); // shInId + cloned shape

    // Undo duplicate removes cloned frame & cloned ink
    expect(doc.undo()).toBe(true);
    expect(doc.getFrames()).toHaveLength(3);
    expect(doc.getCommittedStrokes()).toHaveLength(2);
    expect(doc.getShapes()).toHaveLength(1);

    // Delete frame preserves canvas ink inside it
    expect(doc.deleteFrame(f1Id)?.id).toBe(f1Id);
    expect(doc.getFrames().map((f) => f.id)).toEqual([f3Id, f2Id]);
    expect(doc.getCommittedStrokes().some((s) => s.id === sInId)).toBe(true);
    expect(doc.getShapes().some((s) => s.id === shInId)).toBe(true);

    // Undo delete restores f1
    expect(doc.undo()).toBe(true);
    expect(doc.getFrames().some((f) => f.id === f1Id)).toBe(true);
  });

  it('persists Focus Mask and activeFrameId through serialize/hydrate', () => {
    const doc = new NotebookDocument();
    const f1Id = createOperationId();
    const p1 = makeFrame(f1Id, 'Page 1', 0, 'a4', 'plain', 0, 0);
    doc.upsertFrame(p1);
    doc.setFocusState(f1Id, true);

    expect(doc.getActiveFrameId()).toBe(f1Id);
    expect(doc.isFocusMaskEnabled()).toBe(true);

    const hydrated = new NotebookDocument();
    hydrated.hydrate(doc.serialize());
    expect(hydrated.getActiveFrameId()).toBe(f1Id);
    expect(hydrated.isFocusMaskEnabled()).toBe(true);
    expect(hydrated.getFrames()).toHaveLength(1);
  });

  it('detects large rectangles/squares for Suggested Box-to-Page without false positives', () => {
    const largeRect = makeShape(createOperationId(), 'rectangle', 100, 100, 620, 480);
    const smallRect = makeShape(createOperationId(), 'rectangle', 100, 100, 180, 120);
    const largeCircle = makeShape(createOperationId(), 'circle', 100, 100, 620, 480);

    expect(isLargeBoxForPageSuggestion(largeRect, [])).toBe(true);
    expect(isLargeBoxForPageSuggestion(smallRect, [])).toBe(false);
    expect(isLargeBoxForPageSuggestion(largeCircle, [])).toBe(false);

    // If an existing frame already covers that region, do NOT nag again
    const existingFrame = makeFrame(createOperationId(), 'Page 1', 0, 'a4', 'plain', 50, 50);
    expect(isLargeBoxForPageSuggestion(largeRect, [existingFrame])).toBe(false);
  });

  it('validates Phase 4 frame WebSocket protocol messages with Zod', () => {
    const f1Id = createOperationId();
    const frame = makeFrame(f1Id, 'Page 1', 0, 'a4', 'ruled', 0, 0);

    expect(
      ClientMessageSchema.safeParse({
        type: 'frame:upsert',
        operationId: createOperationId(),
        sequence: 1,
        sentAtMs: 1000,
        frame,
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'frame:reorder',
        operationId: createOperationId(),
        sequence: 2,
        sentAtMs: 1000,
        orderedIds: [f1Id],
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'frame:duplicate',
        operationId: createOperationId(),
        sequence: 3,
        sentAtMs: 1000,
        frameId: f1Id,
        offsetX: 80,
        offsetY: 80,
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'frame:delete',
        operationId: createOperationId(),
        sequence: 4,
        sentAtMs: 1000,
        frameId: f1Id,
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'frame:focus',
        frameId: f1Id,
        focusMaskEnabled: true,
      }).success,
    ).toBe(true);

    expect(
      ServerMessageSchema.safeParse({
        type: 'frame:focus',
        frameId: f1Id,
        focusMaskEnabled: true,
      }).success,
    ).toBe(true);
  });
});
