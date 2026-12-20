import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import {
  createOperationId,
  DOCUMENT_SCHEMA_VERSION,
  NotebookDocument,
  PAGE_SIZE_PRESETS,
  type FrameObject,
} from '@smartnotebook/shared-protocol';
import { NotebookStorage } from './storage.js';
import { exportNotebookToVectorPdf, getPdfPageDimensionsPt } from '../src/lib/pdfExport.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Phase 4 — WAL Restart Durability & Offline Vector Multi-Page PDF Export', () => {
  it('persists frames, mixed per-page templates, and Focus Mask across WAL restart', () => {
    const dir = makeTempDir('sn-p4-');
    try {
      const s1 = new NotebookStorage(dir);
      const doc1 = new NotebookDocument();
      const nbId = s1.getActiveNotebookId();
      s1.openNotebook(nbId, doc1);

      const f1: FrameObject = {
        id: createOperationId(),
        kind: 'frame',
        title: 'Page 1 — Ruled A4',
        order: 0,
        x: 0,
        y: 0,
        width: PAGE_SIZE_PRESETS.a4.width,
        height: PAGE_SIZE_PRESETS.a4.height,
        sizePreset: 'a4',
        background: 'ruled',
        createdAtMs: 1000,
      };
      const f2: FrameObject = {
        id: createOperationId(),
        kind: 'frame',
        title: 'Page 2 — Graph A5',
        order: 1,
        x: 1200,
        y: 0,
        width: PAGE_SIZE_PRESETS.a5.width,
        height: PAGE_SIZE_PRESETS.a5.height,
        sizePreset: 'a5',
        background: 'grid',
        createdAtMs: 1001,
      };

      doc1.upsertFrame(f1);
      doc1.upsertFrame(f2);
      doc1.setFocusState(f2.id, true);

      s1.recordDurableOp(doc1, {
        kind: 'snapshot',
        revision: doc1.revision,
        atMs: Date.now(),
        state: doc1.serialize(),
      });
      s1.close();

      // Reopen fresh storage instance (simulates crash / restart recovery from WAL journal)
      const s2 = new NotebookStorage(dir);
      const doc2 = new NotebookDocument();
      s2.openNotebook(nbId, doc2);

      expect(doc2.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
      expect(doc2.getFrames()).toHaveLength(2);
      expect(doc2.getFrames()[0].title).toBe('Page 1 — Ruled A4');
      expect(doc2.getFrames()[0].background).toBe('ruled');
      expect(doc2.getFrames()[1].title).toBe('Page 2 — Graph A5');
      expect(doc2.getFrames()[1].background).toBe('grid');
      expect(doc2.getActiveFrameId()).toBe(f2.id);
      expect(doc2.isFocusMaskEnabled()).toBe(true);

      s2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exports multi-page vector PDF with exact A4/A5/Custom sizes, All & Selected Pages, zero duplicates', async () => {
    const doc = new NotebookDocument();
    const layerId = doc.getActiveLayerId();

    const p1: FrameObject = {
      id: createOperationId(),
      kind: 'frame',
      title: 'Page 1 — A4 Ruled',
      order: 0,
      x: 0,
      y: 0,
      width: PAGE_SIZE_PRESETS.a4.width,
      height: PAGE_SIZE_PRESETS.a4.height,
      sizePreset: 'a4',
      background: 'ruled',
      createdAtMs: 1000,
    };
    const p2: FrameObject = {
      id: createOperationId(),
      kind: 'frame',
      title: 'Page 2 — A5 Graph',
      order: 1,
      x: 1200,
      y: 0,
      width: PAGE_SIZE_PRESETS.a5.width,
      height: PAGE_SIZE_PRESETS.a5.height,
      sizePreset: 'a5',
      background: 'grid',
      createdAtMs: 1001,
    };
    const p3: FrameObject = {
      id: createOperationId(),
      kind: 'frame',
      title: 'Page 3 — Custom Wide',
      order: 2,
      x: 2200,
      y: 0,
      width: 1200,
      height: 800,
      sizePreset: 'custom',
      background: 'plain',
      createdAtMs: 1002,
    };

    doc.upsertFrame(p1);
    doc.upsertFrame(p2);
    doc.upsertFrame(p3);

    // Add stroke, shape with pinned measurement, and text across pages
    const strokeId = createOperationId();
    doc.startStroke({
      strokeId,
      tool: 'pen',
      color: '#111827',
      size: 4,
      opacity: 1,
      point: { x: 100, y: 120, p: 0.6 },
      authorRole: 'phone',
      authorSessionId: 'p1',
      createdAtMs: 1003,
    });
    doc.commitStroke(strokeId, [
      { x: 220, y: 180, p: 0.6 },
      { x: 340, y: 150, p: 0.5 },
    ]);

    doc.upsertShape({
      id: createOperationId(),
      kind: 'shape',
      shapeType: 'rectangle',
      x: 1300,
      y: 120,
      width: 250,
      height: 150,
      color: '#2563eb',
      strokeWidth: 3,
      fillColor: null,
      opacity: 1,
      rotation: 0,
      showMeasurement: true,
      layerId,
      createdAtMs: 1004,
    });

    doc.upsertText({
      id: createOperationId(),
      kind: 'text',
      x: 2300,
      y: 100,
      width: 300,
      text: 'Summary Notes',
      fontSize: 22,
      color: '#111827',
      rotation: 0,
      layerId,
      createdAtMs: 1005,
    });

    // 1. Export All Pages
    const allBytes = await exportNotebookToVectorPdf({
      notebookTitle: 'Maths 1',
      frames: doc.getFrames(),
      strokes: doc.getCommittedStrokes(),
      shapes: doc.getShapes(),
      texts: doc.getTexts(),
      images: doc.getImages(),
      layers: doc.getLayers(),
      includeBackgrounds: true,
      includeMeasurements: true,
    });

    expect(allBytes.byteLength).toBeGreaterThan(500);
    expect(new TextDecoder().decode(allBytes.slice(0, 5))).toBe('%PDF-');

    const loadedAll = await PDFDocument.load(allBytes);
    expect(loadedAll.getPageCount()).toBe(3);

    const d1 = getPdfPageDimensionsPt(p1);
    const d2 = getPdfPageDimensionsPt(p2);
    const d3 = getPdfPageDimensionsPt(p3);
    expect(loadedAll.getPage(0).getWidth()).toBeCloseTo(d1.widthPt, 1);
    expect(loadedAll.getPage(0).getHeight()).toBeCloseTo(d1.heightPt, 1);
    expect(loadedAll.getPage(1).getWidth()).toBeCloseTo(d2.widthPt, 1);
    expect(loadedAll.getPage(1).getHeight()).toBeCloseTo(d2.heightPt, 1);
    expect(loadedAll.getPage(2).getWidth()).toBeCloseTo(d3.widthPt, 1);
    expect(loadedAll.getPage(2).getHeight()).toBeCloseTo(d3.heightPt, 1);
    expect(loadedAll.getPage(2).getWidth()).toBeGreaterThan(loadedAll.getPage(2).getHeight());

    // 2. Export Selected Pages only (Page 1 & Page 3)
    const selectedBytes = await exportNotebookToVectorPdf({
      notebookTitle: 'Maths 1 Selected',
      frames: doc.getFrames(),
      selectedFrameIds: [p1.id, p3.id],
      strokes: doc.getCommittedStrokes(),
      shapes: doc.getShapes(),
      texts: doc.getTexts(),
      images: doc.getImages(),
      layers: doc.getLayers(),
      includeBackgrounds: false,
      includeMeasurements: false,
    });

    const loadedSelected = await PDFDocument.load(selectedBytes);
    expect(loadedSelected.getPageCount()).toBe(2);
    expect(loadedSelected.getPage(0).getWidth()).toBeCloseTo(d1.widthPt, 1);
    expect(loadedSelected.getPage(1).getWidth()).toBeCloseTo(d3.widthPt, 1);
  });
});
