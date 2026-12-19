import { describe, expect, it } from 'vitest';
import { NotebookDocument } from '../src/document.js';
import { createOperationId } from '../src/schemas.js';
import { hitTestStroke } from '../src/stroke.js';

describe('NotebookDocument & stroke hit-testing', () => {
  it('supports start/append/commit, erase, undo, and redo', () => {
    const doc = new NotebookDocument();
    const id = createOperationId();

    doc.startStroke({
      strokeId: id,
      tool: 'pen',
      color: '#111827',
      size: 4,
      opacity: 1,
      point: { x: 0, y: 0, p: 0.5 },
      authorRole: 'phone',
      authorSessionId: 'p1',
      createdAtMs: 100,
    });
    expect(doc.getCommittedStrokes()).toHaveLength(0);
    expect(doc.getAllStrokes()).toHaveLength(1);

    doc.appendStroke(id, [
      { x: 10, y: 10, p: 0.6 },
      { x: 20, y: 20, p: 0.7 },
    ]);
    doc.commitStroke(id, [{ x: 30, y: 30, p: 0.5 }]);
    expect(doc.getCommittedStrokes()).toHaveLength(1);
    expect(doc.getCommittedStrokes()[0].points).toHaveLength(4);

    expect(doc.undo()).toBe(true);
    expect(doc.getCommittedStrokes()).toHaveLength(0);

    expect(doc.redo()).toBe(true);
    expect(doc.getCommittedStrokes()).toHaveLength(1);

    const erased = doc.eraseStrokes([id]);
    expect(erased).toHaveLength(1);
    expect(doc.getCommittedStrokes()).toHaveLength(0);

    expect(doc.undo()).toBe(true);
    expect(doc.getCommittedStrokes()).toHaveLength(1);

    // Serialize + hydrate round-trip preserves committed strokes and history
    const raw = doc.serialize();
    const doc2 = new NotebookDocument();
    doc2.hydrate(raw);
    expect(doc2.getCommittedStrokes()).toHaveLength(1);
    expect(doc2.undo()).toBe(true);
    expect(doc2.getCommittedStrokes()).toHaveLength(0);
  });

  it('hit-tests stroke segments accurately for the stroke eraser', () => {
    const stroke = {
      tool: 'pen' as const,
      size: 4,
      points: [
        { x: 0, y: 0, p: 0.5 },
        { x: 100, y: 0, p: 0.5 },
      ],
    };

    expect(hitTestStroke(stroke, 50, 5, 10)).toBe(true);
    expect(hitTestStroke(stroke, 50, 40, 10)).toBe(false);
    expect(hitTestStroke(stroke, 106, 0, 10)).toBe(true);
    expect(hitTestStroke(stroke, 130, 0, 10)).toBe(false);
  });
});
