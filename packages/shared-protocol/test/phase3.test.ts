import { describe, expect, it } from 'vitest';
import {
  createDefaultInstrumentsState,
  createOperationId,
  DEFAULT_SNAPPING_SETTINGS,
  DOCUMENT_SCHEMA_VERSION,
  migrateDocumentState,
  NotebookDocument,
  recognizeShape,
  SHAPE_CONFIDENCE_THRESHOLD,
  snapAngleDeg,
  snapLineEndpoint,
  snapPointToGrid,
  snapPointToInstruments,
  SpatialIndex,
} from '../src/index.js';

describe('Phase 3: geometry instruments, snapping, smart shape recognition, schema v3', () => {
  it('snapping is a strict no-op when disabled and snaps accurately when enabled', () => {
    expect(snapPointToGrid(19, 46, { gridSnap: false, gridStep: 32 })).toEqual({ x: 19, y: 46 });
    expect(snapPointToGrid(19, 46, { gridSnap: true, gridStep: 32 })).toEqual({ x: 32, y: 32 });

    expect(snapAngleDeg(19, { angleSnap: false, angleStepDeg: 15 })).toBe(19);
    expect(snapAngleDeg(19, { angleSnap: true, angleStepDeg: 15 })).toBe(15);

    const end = snapLineEndpoint(0, 0, 100, 12, {
      ...DEFAULT_SNAPPING_SETTINGS,
      angleSnap: true,
      angleStepDeg: 15,
      gridSnap: false,
    });
    expect(end.y).toBeCloseTo(0, 1);
  });

  it('snaps drawn points onto visible ruler edge and compass circumference within tolerance', () => {
    const inst = createDefaultInstrumentsState();
    inst.ruler = { visible: true, x: 100, y: 200, size: 300, angleDeg: 0 };
    // Top edge of ruler is at y = 200 - 26 = 174
    const onRuler = snapPointToInstruments(220, 179, inst, 18);
    expect(onRuler.snappedTo).toBe('ruler');
    expect(onRuler.y).toBeCloseTo(174, 4);

    // Outside tolerance stays untouched
    const far = snapPointToInstruments(220, 120, inst, 18);
    expect(far.snappedTo).toBeNull();
    expect(far.y).toBe(120);

    // Compass arc circumference at radius 100
    inst.ruler.visible = false;
    inst.compass = { visible: true, x: 300, y: 300, size: 100, angleDeg: 0 };
    const onArc = snapPointToInstruments(406, 300, inst, 18);
    expect(onArc.snappedTo).toBe('compass');
    expect(onArc.x).toBeCloseTo(400, 4);
  });

  it('recognizes line, circle, ellipse, square, rectangle, and triangle with high confidence', () => {
    const style = { color: '#0f172a', strokeWidth: 3, layerId: 'layer-notes' };

    // Straight line
    const linePts = Array.from({ length: 12 }, (_, i) => ({
      x: i * 15,
      y: i * 2 + (i % 2 === 0 ? 1 : -1),
      p: 0.5,
    }));
    const lineRec = recognizeShape(linePts, style);
    expect(lineRec.kind).toBe('line');
    expect(lineRec.confidence).toBeGreaterThanOrEqual(SHAPE_CONFIDENCE_THRESHOLD);

    // Circle
    const circlePts = Array.from({ length: 36 }, (_, i) => {
      const a = (i / 35) * Math.PI * 2;
      return { x: 200 + Math.cos(a) * 60, y: 200 + Math.sin(a) * 60, p: 0.5 };
    });
    const circleRec = recognizeShape(circlePts, style);
    expect(circleRec.kind).toBe('circle');
    expect(circleRec.confidence).toBeGreaterThanOrEqual(SHAPE_CONFIDENCE_THRESHOLD);

    // Ellipse
    const ellipsePts = Array.from({ length: 36 }, (_, i) => {
      const a = (i / 35) * Math.PI * 2;
      return { x: 200 + Math.cos(a) * 110, y: 200 + Math.sin(a) * 55, p: 0.5 };
    });
    const ellipseRec = recognizeShape(ellipsePts, style);
    expect(ellipseRec.kind).toBe('ellipse');

    // Rectangle
    const sampleSeg = (ax: number, ay: number, bx: number, by: number) =>
      Array.from({ length: 6 }, (_, i) => ({
        x: ax + ((bx - ax) * i) / 6,
        y: ay + ((by - ay) * i) / 6,
        p: 0.5,
      }));
    const rectPts = [
      ...sampleSeg(0, 0, 160, 0),
      ...sampleSeg(160, 0, 160, 90),
      ...sampleSeg(160, 90, 0, 90),
      ...sampleSeg(0, 90, 0, 0),
      { x: 0, y: 0, p: 0.5 },
    ];
    expect(recognizeShape(rectPts, style).kind).toBe('rectangle');

    // Square
    const sqPts = [
      ...sampleSeg(0, 0, 100, 0),
      ...sampleSeg(100, 0, 100, 100),
      ...sampleSeg(100, 100, 0, 100),
      ...sampleSeg(0, 100, 0, 0),
      { x: 0, y: 0, p: 0.5 },
    ];
    expect(recognizeShape(sqPts, style).kind).toBe('square');

    // Triangle polygon
    const triPts = [
      ...sampleSeg(0, 100, 120, 100),
      ...sampleSeg(120, 100, 60, 0),
      ...sampleSeg(60, 0, 0, 100),
      { x: 0, y: 100, p: 0.5 },
    ];
    const triRec = recognizeShape(triPts, style);
    expect(triRec.kind).toBe('triangle');
    expect(triRec.shape?.vertices?.length).toBe(3);
  });

  it('CRITICAL FALLBACK: preserves raw ink on low-confidence cursive scribbles', () => {
    const wave = Array.from({ length: 40 }, (_, i) => ({
      x: i * 8,
      y: 100 + Math.sin(i * 0.9) * 35 + Math.cos(i * 1.7) * 18,
      p: 0.5,
    }));
    const rec = recognizeShape(wave, { color: '#0f172a', strokeWidth: 3, layerId: 'layer-notes' });
    expect(rec.kind).toBe('none');
    expect(rec.shape).toBeNull();
  });

  it('supports atomic convertStrokeToShape with Undo restoring exact raw stroke and SpatialIndex lasso', () => {
    const doc = new NotebookDocument();
    const sid = createOperationId();
    doc.startStroke({
      strokeId: sid,
      tool: 'pen',
      color: '#0f172a',
      size: 4,
      opacity: 1,
      point: { x: 0, y: 0, p: 0.5 },
      authorRole: 'phone',
      authorSessionId: 'p1',
      createdAtMs: 1,
    });
    doc.commitStroke(sid, [{ x: 100, y: 0, p: 0.5 }]);

    const shapeId = createOperationId();
    expect(
      doc.convertStrokeToShape(sid, {
        id: shapeId,
        kind: 'shape',
        shapeType: 'line',
        x: 0,
        y: 0,
        width: 100,
        height: 0,
        vertices: [
          { x: 0, y: 0 },
          { x: 100, y: 0 },
        ],
        color: '#0f172a',
        strokeWidth: 4,
        fillColor: null,
        opacity: 1,
        rotation: 0,
        layerId: doc.getActiveLayerId(),
        createdAtMs: 2,
      }),
    ).toBe(true);

    expect(doc.getCommittedStrokes()).toHaveLength(0);
    expect(doc.getShapes()).toHaveLength(1);

    // SpatialIndex finds the converted shape via lasso
    const idx = new SpatialIndex();
    idx.rebuild([], [], [], 'layer-notes', doc.getShapes());
    const hits = idx.queryLasso([
      { x: -10, y: -10 },
      { x: 120, y: -10 },
      { x: 120, y: 20 },
      { x: -10, y: 20 },
    ]);
    expect(hits.map((h) => h.id)).toEqual([shapeId]);

    // Single Undo restores exact original raw stroke!
    expect(doc.undo()).toBe(true);
    expect(doc.getShapes()).toHaveLength(0);
    expect(doc.getCommittedStrokes()).toHaveLength(1);
    expect(doc.getCommittedStrokes()[0].id).toBe(sid);

    // Schema v2 -> v3 migration preserves shapes cleanly
    const migrated = migrateDocumentState({
      schemaVersion: 2,
      revision: 5,
      background: 'graph',
      strokes: [],
      undoStack: [],
      redoStack: [],
    });
    expect(migrated.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(migrated.shapes).toEqual([]);
  });
});
