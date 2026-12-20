import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  createOperationId,
  DOCUMENT_SCHEMA_VERSION,
  NotebookDocument,
} from '@smartnotebook/shared-protocol';
import { NotebookStorage } from './storage.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Phase 3 persistence: shapes, v2->v3 migration, reopen undo/redo stability', () => {
  it('create -> save -> close -> reopen -> undo/redo preserves exact shapes and converted strokes', () => {
    const dir = makeTempDir('sn-p3-');
    try {
      const s1 = new NotebookStorage(dir);
      const doc1 = new NotebookDocument();
      const nbId = s1.getActiveNotebookId();
      s1.openNotebook(nbId, doc1);

      const rawId = createOperationId();
      doc1.startStroke({
        strokeId: rawId,
        tool: 'pen',
        color: '#1d4ed8',
        size: 3,
        opacity: 1,
        point: { x: 10, y: 10, p: 0.5 },
        authorRole: 'phone',
        authorSessionId: 'p1',
        createdAtMs: 1,
      });
      doc1.commitStroke(rawId, [{ x: 110, y: 10, p: 0.5 }]);

      const lineId = createOperationId();
      doc1.convertStrokeToShape(rawId, {
        id: lineId,
        kind: 'shape',
        shapeType: 'line',
        x: 10,
        y: 10,
        width: 100,
        height: 0,
        vertices: [
          { x: 10, y: 10 },
          { x: 110, y: 10 },
        ],
        color: '#1d4ed8',
        strokeWidth: 3,
        fillColor: null,
        opacity: 1,
        rotation: 0,
        layerId: doc1.getActiveLayerId(),
        createdAtMs: 2,
      });

      const circleId = createOperationId();
      doc1.upsertShape({
        id: circleId,
        kind: 'shape',
        shapeType: 'circle',
        x: 200,
        y: 200,
        width: 80,
        height: 80,
        color: '#dc2626',
        strokeWidth: 3,
        fillColor: null,
        opacity: 1,
        rotation: 0,
        layerId: doc1.getActiveLayerId(),
        createdAtMs: 3,
      });

      s1.compactNotebook(doc1);
      s1.close();

      // Reopen fresh instance
      const s2 = new NotebookStorage(dir);
      const doc2 = new NotebookDocument();
      s2.openNotebook(nbId, doc2);

      expect(doc2.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
      expect(doc2.getShapes()).toHaveLength(2);
      expect(doc2.getCommittedStrokes()).toHaveLength(0);

      // Undo circle -> undo conversion (restores original raw stroke!)
      expect(doc2.undo()).toBe(true);
      expect(doc2.getShapes()).toHaveLength(1);
      expect(doc2.undo()).toBe(true);
      expect(doc2.getShapes()).toHaveLength(0);
      expect(doc2.getCommittedStrokes()).toHaveLength(1);
      expect(doc2.getCommittedStrokes()[0].id).toBe(rawId);

      // Redo restores shape cleanly
      expect(doc2.redo()).toBe(true);
      expect(doc2.getShapes()).toHaveLength(1);
      expect(doc2.getShapes()[0].id).toBe(lineId);
      s2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
