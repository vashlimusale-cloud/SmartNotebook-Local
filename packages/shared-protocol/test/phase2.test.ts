import { describe, expect, it } from 'vitest';
import {
  createOperationId,
  DOCUMENT_SCHEMA_VERSION,
  migrateDocumentState,
  NotebookDocument,
  SpatialIndex,
  type ImageObject,
  type TextObject,
} from '../src/index.js';

describe('Phase 2: lasso, transforms, duplicate, text, images, layers, migration, compaction', () => {
  it('selects matching unlocked objects via rbush SpatialIndex lasso query', () => {
    const doc = new NotebookDocument();
    const sIn = createOperationId();
    const sOut = createOperationId();
    const textLayer = doc.createLayer('Diagrams');

    doc.startStroke({
      strokeId: sIn,
      tool: 'pen',
      color: '#0f172a',
      size: 4,
      opacity: 1,
      point: { x: 40, y: 40, p: 0.5 },
      authorRole: 'desktop',
      authorSessionId: 'd1',
      createdAtMs: 1,
      layerId: textLayer.id,
    });
    doc.commitStroke(sIn, [{ x: 60, y: 60, p: 0.5 }]);

    doc.startStroke({
      strokeId: sOut,
      tool: 'pen',
      color: '#0f172a',
      size: 4,
      opacity: 1,
      point: { x: 500, y: 500, p: 0.5 },
      authorRole: 'desktop',
      authorSessionId: 'd1',
      createdAtMs: 2,
      layerId: textLayer.id,
    });
    doc.commitStroke(sOut, [{ x: 520, y: 520, p: 0.5 }]);

    const txt: TextObject = {
      id: createOperationId(),
      kind: 'text',
      text: 'Force = ma',
      x: 50,
      y: 50,
      width: 120,
      fontSize: 20,
      color: '#1d4ed8',
      rotation: 0,
      layerId: textLayer.id,
      createdAtMs: 3,
    };
    doc.upsertText(txt);

    const img: ImageObject = {
      id: createOperationId(),
      kind: 'image',
      assetId: 'img-abc',
      notebookId: 'nb-1',
      mimeType: 'image/png',
      x: 20,
      y: 20,
      width: 80,
      height: 80,
      rotation: 0,
      layerId: textLayer.id,
      createdAtMs: 4,
    };
    doc.addImage(img);

    const idx = new SpatialIndex();
    idx.rebuild(doc.getCommittedStrokes(), doc.getTexts(), doc.getImages());

    const square = [
      { x: 0, y: 0 },
      { x: 150, y: 0 },
      { x: 150, y: 150 },
      { x: 0, y: 150 },
    ];
    const hits = idx.queryLasso(square, doc.getEditableLayerIds());
    const hitIds = new Set(hits.map((h) => h.id));
    expect(hitIds.has(sIn)).toBe(true);
    expect(hitIds.has(txt.id)).toBe(true);
    expect(hitIds.has(img.id)).toBe(true);
    expect(hitIds.has(sOut)).toBe(false);

    // Locking the layer hides its objects from editable lasso queries
    doc.updateLayer(textLayer.id, { locked: true });
    expect(idx.queryLasso(square, doc.getEditableLayerIds())).toHaveLength(0);
  });

  it('transforms, duplicates, and deletes mixed objects with full Undo/Redo', () => {
    const doc = new NotebookDocument();
    const sid = createOperationId();
    doc.startStroke({
      strokeId: sid,
      tool: 'pen',
      color: '#0f172a',
      size: 4,
      opacity: 1,
      point: { x: 10, y: 10, p: 0.5 },
      authorRole: 'phone',
      authorSessionId: 'p1',
      createdAtMs: 1,
    });
    doc.commitStroke(sid, [{ x: 30, y: 10, p: 0.5 }]);

    const txtId = createOperationId();
    doc.upsertText({
      id: txtId,
      kind: 'text',
      text: 'Hello',
      x: 10,
      y: 40,
      width: 100,
      fontSize: 20,
      color: '#0f172a',
      rotation: 0,
      layerId: doc.getActiveLayerId(),
      createdAtMs: 2,
    });

    // Move + scale + rotate
    expect(
      doc.transformObjects([sid, txtId], {
        dx: 50,
        dy: 20,
        scaleX: 2,
        scaleY: 2,
        rotationDeg: 90,
        anchorX: 10,
        anchorY: 10,
      }),
    ).toBe(true);
    expect(doc.getTexts()[0].rotation).toBe(90);
    expect(doc.getCommittedStrokes()[0].size).toBeCloseTo(8, 3);
    expect(doc.getCommittedStrokes()[0].points[0].x).toBeCloseTo(60, 3);

    // Undo transform restores exact original
    expect(doc.undo()).toBe(true);
    expect(doc.getTexts()[0].rotation).toBe(0);
    expect(doc.getCommittedStrokes()[0].size).toBeCloseTo(4, 3);
    expect(doc.redo()).toBe(true);
    expect(doc.getTexts()[0].rotation).toBe(90);

    // Duplicate offsets clones cleanly
    const dupIds = doc.duplicateObjects([sid, txtId], 25, 25);
    expect(dupIds).toHaveLength(2);
    expect(doc.getCommittedStrokes()).toHaveLength(2);
    expect(doc.getTexts()).toHaveLength(2);

    // Delete & undo delete
    expect(doc.deleteObjects(dupIds)).toBe(true);
    expect(doc.getCommittedStrokes()).toHaveLength(1);
    expect(doc.undo()).toBe(true);
    expect(doc.getCommittedStrokes()).toHaveLength(2);
  });

  it('migrates Phase 1 schema v1 notebooks cleanly to schema v2 without data loss', () => {
    const legacyStrokeId = createOperationId();
    const v1State = {
      revision: 12,
      background: 'ruled' as const,
      strokes: [
        {
          id: legacyStrokeId,
          tool: 'pen' as const,
          color: '#0f172a',
          size: 4,
          opacity: 1,
          points: [{ x: 1, y: 2, p: 0.5 }],
          authorRole: 'phone' as const,
          authorSessionId: 'p1',
          createdAtMs: 10,
          committed: true,
        },
      ],
      undoStack: [],
      redoStack: [],
    };

    const migrated = migrateDocumentState(v1State);
    expect(migrated.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(migrated.layers).toHaveLength(1);
    expect(migrated.strokes[0].id).toBe(legacyStrokeId);
    expect(migrated.strokes[0].layerId).toBe(migrated.layers[0].id);
    expect(migrated.texts).toEqual([]);
    expect(migrated.images).toEqual([]);
  });

  it('compacts long undo history without losing committed document state', () => {
    const doc = new NotebookDocument();
    for (let i = 0; i < 180; i += 1) {
      const id = createOperationId();
      doc.startStroke({
        strokeId: id,
        tool: 'pen',
        color: '#0f172a',
        size: 3,
        opacity: 1,
        point: { x: i, y: i, p: 0.5 },
        authorRole: 'desktop',
        authorSessionId: 'd1',
        createdAtMs: i,
      });
      doc.commitStroke(id, [{ x: i + 5, y: i + 5, p: 0.5 }]);
    }

    // All 180 committed strokes survive!
    expect(doc.getCommittedStrokes()).toHaveLength(180);
    // History stack is safely bounded
    expect(doc.getHistoryLength()).toBeLessThanOrEqual(150);
    // Undo/Redo still works cleanly on recent strokes
    expect(doc.undo()).toBe(true);
    expect(doc.getCommittedStrokes()).toHaveLength(179);
    expect(doc.redo()).toBe(true);
    expect(doc.getCommittedStrokes()).toHaveLength(180);
  });

  it('handles layer creation, visibility, lock, and reordering', () => {
    const doc = new NotebookDocument();
    const baseId = doc.getActiveLayerId();
    const top = doc.createLayer('Highlights');
    expect(doc.getActiveLayerId()).toBe(top.id);
    expect(doc.getLayers().map((l) => l.id)).toEqual([baseId, top.id]);

    doc.reorderLayers([top.id, baseId]);
    expect(doc.getLayers().map((l) => l.id)).toEqual([top.id, baseId]);

    doc.updateLayer(top.id, { visible: false, locked: true });
    expect(doc.isLayerEditable(top.id)).toBe(false);
    expect(doc.undo()).toBe(true);
    expect(doc.isLayerEditable(top.id)).toBe(true);
  });
});
