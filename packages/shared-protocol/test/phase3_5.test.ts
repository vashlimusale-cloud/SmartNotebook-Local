import { describe, expect, it } from 'vitest';
import {
  buildCircleBounds,
  buildSquareBounds,
  buildTriangleVertices,
  computeCompassArcShape,
  createDefaultInstrumentsState,
  createOperationId,
  DEFAULT_LAYER_ID,
  formatShapeMeasurement,
  getArrowHeadPoints,
  hitTestShape,
  NotebookDocument,
  parseClientMessage,
  parseServerMessage,
  snapPointToInstruments,
  WORLD_UNITS_PER_CM,
  type ShapeObject,
} from '../src/index.js';

function makeShape(partial: Partial<ShapeObject> & Pick<ShapeObject, 'shapeType'>): ShapeObject {
  return {
    id: createOperationId(),
    kind: 'shape',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
    color: '#0f172a',
    strokeWidth: 4,
    opacity: 1,
    layerId: DEFAULT_LAYER_ID,
    createdAtMs: Date.now(),
    ...partial,
  };
}

describe('Phase 3.5 — Complete Shapes, Measurements & Erasable Shapes', () => {
  it('builds locked 1:1 Square and Circle bounds, Triangle vertices, and Arrow head points', () => {
    const sq = buildSquareBounds(100, 100, 180, 130);
    expect(sq.width).toBe(sq.height);
    expect(sq.width).toBe(80);
    expect(sq.x).toBe(100);
    expect(sq.y).toBe(100);

    const sqNeg = buildSquareBounds(100, 100, 40, 80);
    expect(sqNeg.width).toBe(60);
    expect(sqNeg.height).toBe(60);
    expect(sqNeg.x).toBe(40);
    expect(sqNeg.y).toBe(40);

    const circ = buildCircleBounds(100, 100, 200, 160);
    expect(circ.width).toBe(100);
    expect(circ.height).toBe(100);
    expect(circ.x).toBe(100);
    expect(circ.y).toBe(100);

    const tri = buildTriangleVertices(10, 20, 100, 80);
    expect(tri).toHaveLength(3);
    expect(tri[0]).toEqual({ x: 55, y: 20 });
    expect(tri[1]).toEqual({ x: 100, y: 80 });
    expect(tri[2]).toEqual({ x: 10, y: 80 });

    const head = getArrowHeadPoints(0, 0, 100, 0, 4);
    expect(head.left.x).toBeLessThan(100);
    expect(head.right.x).toBeLessThan(100);
    expect(head.left.y).toBeCloseTo(-head.right.y, 4);
  });

  it('formats accurate live measurement labels in cm / degrees for all shape types', () => {
    const line = makeShape({
      shapeType: 'line',
      x: 0,
      y: 0,
      width: WORLD_UNITS_PER_CM * 4,
      height: 0,
      vertices: [
        { x: 0, y: 0 },
        { x: WORLD_UNITS_PER_CM * 4, y: 0 },
      ],
    });
    expect(formatShapeMeasurement(line).label).toBe('4.0 cm · 0°');

    const arrow = makeShape({
      shapeType: 'arrow',
      x: 0,
      y: 0,
      width: 0,
      height: WORLD_UNITS_PER_CM * 3,
      vertices: [
        { x: 0, y: 0 },
        { x: 0, y: -WORLD_UNITS_PER_CM * 3 },
      ],
    });
    expect(formatShapeMeasurement(arrow).label).toBe('3.0 cm · 90°');

    const sq = makeShape({
      shapeType: 'square',
      width: WORLD_UNITS_PER_CM * 2,
      height: WORLD_UNITS_PER_CM * 2,
    });
    expect(formatShapeMeasurement(sq).label).toBe('2.0 cm × 2.0 cm');

    const circle = makeShape({
      shapeType: 'circle',
      width: WORLD_UNITS_PER_CM * 4,
      height: WORLD_UNITS_PER_CM * 4,
    });
    expect(formatShapeMeasurement(circle).label).toBe('r = 2.0 cm · d = 4.0 cm');

    const arc = makeShape({
      shapeType: 'arc',
      width: WORLD_UNITS_PER_CM * 4,
      height: WORLD_UNITS_PER_CM * 4,
      startAngleDeg: 0,
      endAngleDeg: 120,
    });
    expect(formatShapeMeasurement(arc).label).toBe('r = 2.0 cm · 120°');

    const tri = makeShape({
      shapeType: 'triangle',
      width: WORLD_UNITS_PER_CM * 3,
      height: WORLD_UNITS_PER_CM * 2,
      vertices: buildTriangleVertices(0, 0, WORLD_UNITS_PER_CM * 3, WORLD_UNITS_PER_CM * 2),
    });
    expect(formatShapeMeasurement(tri).label).toContain('b 3.0 cm × h 2.0 cm');
  });

  it('hit-tests all 9 shape types accurately for Stroke Eraser and Area Eraser', () => {
    const line = makeShape({
      shapeType: 'line',
      x: 0,
      y: 0,
      width: 100,
      height: 0,
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
    });
    expect(hitTestShape(line, 50, 3, 8)).toBe(true);
    expect(hitTestShape(line, 50, 30, 8)).toBe(false);

    const arrow = makeShape({
      shapeType: 'arrow',
      x: 0,
      y: 50,
      width: 120,
      height: 0,
      vertices: [
        { x: 0, y: 50 },
        { x: 120, y: 50 },
      ],
    });
    expect(hitTestShape(arrow, 60, 52, 8)).toBe(true);
    expect(hitTestShape(arrow, 60, 80, 8)).toBe(false);

    const rect = makeShape({ shapeType: 'rectangle', x: 10, y: 10, width: 100, height: 60 });
    expect(hitTestShape(rect, 10, 40, 8)).toBe(true); // left edge
    expect(hitTestShape(rect, 60, 40, 8)).toBe(false); // hollow interior

    const tri = makeShape({
      shapeType: 'triangle',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      vertices: [
        { x: 50, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
    });
    expect(hitTestShape(tri, 50, 100, 8)).toBe(true); // base edge
    expect(hitTestShape(tri, 50, 60, 8)).toBe(false); // hollow interior

    const circle = makeShape({ shapeType: 'circle', x: 0, y: 0, width: 100, height: 100 });
    expect(hitTestShape(circle, 100, 50, 8)).toBe(true); // on rim
    expect(hitTestShape(circle, 50, 50, 8)).toBe(false); // center

    const arc = makeShape({
      shapeType: 'arc',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      startAngleDeg: 0,
      endAngleDeg: 90,
    });
    expect(hitTestShape(arc, 50 + 50 * Math.SQRT1_2, 50 + 50 * Math.SQRT1_2, 8)).toBe(true); // 45° on arc
    expect(hitTestShape(arc, 50, 0, 8)).toBe(false); // 270° NOT on arc
  });

  it('erases shapes with both Stroke Eraser (eraseObjects) and Area Eraser (eraseArea) with full Undo/Redo and layer lock respect', () => {
    const doc = new NotebookDocument();
    const lockedLayer = doc.createLayer('Locked Geometry');
    doc.updateLayer(lockedLayer.id, { locked: true });

    const editableRect = makeShape({
      shapeType: 'rectangle',
      x: 0,
      y: 0,
      width: 100,
      height: 80,
      layerId: DEFAULT_LAYER_ID,
    });
    const editableCircle = makeShape({
      shapeType: 'circle',
      x: 200,
      y: 0,
      width: 100,
      height: 100,
      layerId: DEFAULT_LAYER_ID,
    });
    const lockedLine = makeShape({
      shapeType: 'line',
      x: 0,
      y: 0,
      width: 100,
      height: 0,
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
      ],
      layerId: lockedLayer.id,
    });

    doc.upsertShape(editableRect);
    doc.upsertShape(editableCircle);
    doc.upsertShape(lockedLine);
    expect(doc.getShapes()).toHaveLength(3);

    // 1. Stroke Eraser (eraseObjects) erases editableRect, ignores lockedLine
    const erased = doc.eraseObjects([], [editableRect.id, lockedLine.id]);
    expect(erased.removedShapes.map((s) => s.id)).toEqual([editableRect.id]);
    expect(doc.getShapes().map((s) => s.id)).toEqual([editableCircle.id, lockedLine.id]);

    // Undo restores editableRect
    expect(doc.undo()).toBe(true);
    expect(doc.getShapes().map((s) => s.id)).toContain(editableRect.id);

    // Redo removes editableRect again
    expect(doc.redo()).toBe(true);
    expect(doc.getShapes().map((s) => s.id)).not.toContain(editableRect.id);

    // 2. Area Eraser on circle rim erases editableCircle, while Area Eraser on lockedLine ignores it
    const areaRes = doc.eraseArea(300, 50, 12);
    expect(areaRes.removedShapeIds).toEqual([editableCircle.id]);
    expect(doc.getShapes().map((s) => s.id)).toEqual([lockedLine.id]);

    // Area Eraser on lockedLine does NOT erase it
    const lockedArea = doc.eraseArea(50, 0, 15);
    expect(lockedArea.removedShapeIds).toEqual([]);
    expect(doc.getShapes().map((s) => s.id)).toEqual([lockedLine.id]);

    // Undo restores editableCircle from area-erase
    expect(doc.undo()).toBe(true);
    expect(doc.getShapes().map((s) => s.id)).toContain(editableCircle.id);

    // Redo re-applies area-erase
    expect(doc.redo()).toBe(true);
    expect(doc.getShapes().map((s) => s.id)).toEqual([lockedLine.id]);
  });

  it('validates shape-only object:erase messages in protocol schemas', () => {
    const shapeUuid = createOperationId();
    const okClient = parseClientMessage({
      type: 'object:erase',
      operationId: createOperationId(),
      sequence: 1,
      sentAtMs: Date.now(),
      strokeIds: [],
      shapeIds: [shapeUuid],
    });
    expect(okClient).not.toBeNull();
    expect(okClient?.type).toBe('object:erase');

    const emptyClient = parseClientMessage({
      type: 'object:erase',
      operationId: createOperationId(),
      sequence: 2,
      sentAtMs: Date.now(),
      strokeIds: [],
      shapeIds: [],
    });
    expect(emptyClient).toBeNull();

    const okServer = parseServerMessage({
      type: 'object:erase-area-applied',
      operationId: createOperationId(),
      sequence: 3,
      sentAtMs: Date.now(),
      authorRole: 'phone',
      authorSessionId: 'sess-1',
      revision: 3,
      serverReceivedAtMs: Date.now(),
      serverSentAtMs: Date.now(),
      removedStrokeIds: [],
      removedShapeIds: [shapeUuid],
      addedStrokes: [],
    });
    expect(okServer).not.toBeNull();
  });
});

describe('Phase 3.5 — Drafting Compass & Geometry Instrument Snapping', () => {
  it('computes partial arcs and full 360° circles from the 2-leg Drafting Compass', () => {
    const arc = computeCompassArcShape({
      cx: 150,
      cy: 150,
      radius: 100,
      startAngleDeg: 15,
      sweepAngleDeg: 90,
      color: '#2563eb',
      strokeWidth: 4,
      layerId: DEFAULT_LAYER_ID,
      showMeasurements: true,
    });
    expect(arc.shapeType).toBe('arc');
    expect(arc.x).toBe(50);
    expect(arc.y).toBe(50);
    expect(arc.width).toBe(200);
    expect(arc.height).toBe(200);
    expect(arc.startAngleDeg).toBe(15);
    expect(arc.endAngleDeg).toBe(105);
    expect(arc.showMeasurements).toBe(true);

    const fullCircle = computeCompassArcShape({
      cx: 200,
      cy: 200,
      radius: 75,
      startAngleDeg: 0,
      sweepAngleDeg: 356,
      color: '#0f172a',
      strokeWidth: 3,
      layerId: DEFAULT_LAYER_ID,
    });
    expect(fullCircle.shapeType).toBe('circle');
    expect(fullCircle.width).toBe(150);
    expect(fullCircle.height).toBe(150);
  });

  it('snaps to Ruler edge and Protractor baseline, rim arc, and 5° angle rays with visual guide metadata', () => {
    const inst = createDefaultInstrumentsState();
    inst.ruler = { visible: true, x: 100, y: 200, angleDeg: 0, size: 420 };

    // Top ruler edge is at y = 200 - 26 = 174
    const rulerSnap = snapPointToInstruments(250, 178, inst, 18);
    expect(rulerSnap.snappedTo).toBe('ruler');
    expect(rulerSnap.y).toBeCloseTo(174, 2);
    expect(rulerSnap.guide?.kind).toBe('line');

    inst.ruler.visible = false;
    inst.protractor = { visible: true, x: 300, y: 300, angleDeg: 0, size: 150, mode360: false };

    // Protractor 5° angle ray at 90° (x=300, y=220)
    const raySnap = snapPointToInstruments(301, 220, inst, 18);
    expect(raySnap.snappedTo).toBe('protractor-ray');
    expect(raySnap.x).toBeCloseTo(300, 2);

    // Protractor rim arc (radius = 150) at ~92.5° (midway between 90° and 95° rays)
    const rad925 = (92.5 * Math.PI) / 180;
    const rimSnap = snapPointToInstruments(
      300 + Math.cos(rad925) * 151,
      300 - Math.sin(rad925) * 151,
      inst,
      18,
    );
    expect(rimSnap.snappedTo).toBe('protractor');
    expect(rimSnap.guide?.kind).toBe('circle');

    // Protractor baseline (y = 300, x in [150, 450])
    const baseSnap = snapPointToInstruments(380, 306, inst, 18);
    expect(baseSnap.snappedTo).toBe('protractor');
    expect(baseSnap.y).toBeCloseTo(300, 2);
  });
});
