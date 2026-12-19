import { describe, expect, it } from 'vitest';
import { splitStrokeByCircle } from '../src/areaErase.js';
import { NotebookDocument } from '../src/document.js';
import { createOperationId, parseClientMessage, parseServerMessage } from '../src/schemas.js';
import { buildStrokeOutline, getToolDefaultOpacity } from '../src/stroke.js';

describe('Phase 1 protocol, pencil, area eraser, cursor, approval, and notebooks', () => {
  it('supports pencil tool preset with velocity-aware outline and softer opacity', () => {
    expect(getToolDefaultOpacity('pencil')).toBeLessThan(getToolDefaultOpacity('pen'));
    expect(getToolDefaultOpacity('pencil')).toBeGreaterThan(getToolDefaultOpacity('highlighter'));

    const outline = buildStrokeOutline(
      [
        { x: 0, y: 0, p: 0.6, t: 0 },
        { x: 10, y: 0, p: 0.6, t: 20 },
        { x: 100, y: 0, p: 0.6, t: 25 }, // fast segment
      ],
      'pencil',
      5,
      true,
      'crisp',
    );
    expect(outline.length).toBeGreaterThan(8);
  });

  it('area eraser splits a stroke cleanly into two pieces and supports semantic undo/redo', () => {
    const doc = new NotebookDocument();
    const id = createOperationId();
    doc.startStroke({
      strokeId: id,
      tool: 'pen',
      color: '#0f172a',
      size: 4,
      opacity: 1,
      point: { x: 0, y: 0, p: 0.5 },
      authorRole: 'phone',
      authorSessionId: 'p1',
      createdAtMs: 1,
    });
    doc.commitStroke(id, [{ x: 100, y: 0, p: 0.5 }]);
    expect(doc.getCommittedStrokes()).toHaveLength(1);

    const res = doc.eraseArea(50, 0, 12);
    expect(res.removedStrokeIds).toEqual([id]);
    expect(res.addedStrokes).toHaveLength(2);
    expect(doc.getCommittedStrokes()).toHaveLength(2);

    // Left piece ends near 50 - (12 + 2) = 36, right piece starts near 50 + 14 = 64
    const leftEnd = res.addedStrokes[0].points[res.addedStrokes[0].points.length - 1];
    const rightStart = res.addedStrokes[1].points[0];
    expect(leftEnd.x).toBeCloseTo(36, 0);
    expect(rightStart.x).toBeCloseTo(64, 0);

    // Single semantic Undo restores the exact original stroke
    expect(doc.undo()).toBe(true);
    expect(doc.getCommittedStrokes()).toHaveLength(1);
    expect(doc.getCommittedStrokes()[0].id).toBe(id);

    // Redo re-applies the split cleanly
    expect(doc.redo()).toBe(true);
    expect(doc.getCommittedStrokes()).toHaveLength(2);
  });

  it('splitStrokeByCircle leaves non-intersecting strokes untouched and deletes fully covered strokes', () => {
    const stroke = {
      id: createOperationId(),
      tool: 'pen' as const,
      color: '#000000',
      size: 4,
      opacity: 1,
      points: [
        { x: 0, y: 0, p: 0.5 },
        { x: 20, y: 0, p: 0.5 },
      ],
      authorRole: 'phone' as const,
      authorSessionId: 'p1',
      createdAtMs: 1,
      committed: true,
    };

    expect(splitStrokeByCircle(stroke, 200, 200, 10, createOperationId).changed).toBe(false);
    const full = splitStrokeByCircle(stroke, 10, 0, 30, createOperationId);
    expect(full.changed).toBe(true);
    expect(full.pieces).toHaveLength(0);
  });

  it('validates cursor:move, cursor:hide, pairing:decision, and notebook messages', () => {
    expect(
      parseClientMessage({
        type: 'cursor:move',
        x: 120,
        y: 80,
        tool: 'pointer',
        color: '#2563eb',
        size: 12,
      }),
    ).not.toBeNull();

    expect(parseClientMessage({ type: 'cursor:hide' })).not.toBeNull();

    expect(
      parseClientMessage({
        type: 'pairing:decision',
        requestId: 'req-1',
        approved: true,
        remember: true,
      }),
    ).not.toBeNull();

    expect(parseClientMessage({ type: 'notebook:create', title: 'Physics Ch. 3' })).not.toBeNull();
    expect(parseClientMessage({ type: 'notebook:rename', notebookId: 'nb-1', title: 'Algebra' })).not.toBeNull();
    expect(parseClientMessage({ type: 'notebook:open', notebookId: 'nb-1' })).not.toBeNull();

    expect(
      parseServerMessage({
        type: 'cursor:move',
        cursor: {
          sessionId: 'phone-1',
          deviceLabel: 'Moto Edge',
          x: 10,
          y: 20,
          tool: 'pencil',
          color: '#0f172a',
          size: 4,
        },
      }),
    ).not.toBeNull();
  });
});
