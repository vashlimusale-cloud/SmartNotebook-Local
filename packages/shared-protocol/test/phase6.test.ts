import { describe, expect, it } from 'vitest';
import {
  ClientMessageSchema,
  createOperationId,
  DEFAULT_LAYER_ID,
  DOCUMENT_SCHEMA_VERSION,
  migrateDocumentState,
  NotebookDocument,
  PAGE_SIZE_PRESETS,
} from '../src/index.js';

describe('Phase 6 — Schema v5 Migration, PDF Import Pipeline & Library Protocol Schemas', () => {
  it('migrates schema v4 notebooks losslessly to schema v5', () => {
    const f1Id = createOperationId();
    const migrated = migrateDocumentState({
      schemaVersion: 4,
      background: 'ruled',
      strokes: [],
      frames: [
        {
          id: f1Id,
          kind: 'frame',
          title: 'Page 1',
          order: 0,
          x: 0,
          y: 0,
          width: PAGE_SIZE_PRESETS.a4.width,
          height: PAGE_SIZE_PRESETS.a4.height,
          sizePreset: 'a4',
          background: 'ruled',
          createdAtMs: 1000,
        },
      ],
      activeFrameId: f1Id,
      focusMaskEnabled: true,
    });

    expect(migrated.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(migrated.schemaVersion).toBe(5);
    expect(migrated.frames).toHaveLength(1);
    expect(migrated.frames[0].id).toBe(f1Id);
    expect(migrated.activeFrameId).toBe(f1Id);
    expect(migrated.focusMaskEnabled).toBe(true);
  });

  it('imports PDF pages onto a locked background layer with ordered Page Frames and full Undo/Redo', () => {
    const doc = new NotebookDocument();
    const nbId = 'nb-pdf-test';

    const res = doc.importPdfPages('Physics_Ch1.pdf', nbId, [
      {
        assetId: 'asset-p1',
        url: `/api/assets/${nbId}/asset-p1`,
        widthPx: 1200,
        heightPx: 1600,
        worldWidth: 1050,
        worldHeight: 1400,
        title: 'Physics_Ch1 · p.1',
      },
      {
        assetId: 'asset-p2',
        url: `/api/assets/${nbId}/asset-p2`,
        widthPx: 1600,
        heightPx: 1200,
        worldWidth: 1050,
        worldHeight: 788,
        title: 'Physics_Ch1 · p.2',
      },
    ]);

    expect(res.layer.locked).toBe(true);
    expect(res.layer.order).toBe(0);
    expect(res.layer.name).toBe('PDF: Physics_Ch1');
    expect(doc.getLayers()).toHaveLength(2);
    expect(doc.getActiveLayerId()).toBe(DEFAULT_LAYER_ID); // User ink stays on unlocked top layer!
    expect(doc.getFrames()).toHaveLength(2);
    expect(doc.getFrames()[0].height).toBe(1400);
    expect(doc.getFrames()[1].height).toBe(788);
    expect(doc.getImages()).toHaveLength(2);
    expect(doc.getImages()[0].layerId).toBe(res.layer.id);

    // Single Undo removes imported PDF layer, frames & images cleanly
    expect(doc.undo()).toBe(true);
    expect(doc.getLayers()).toHaveLength(1);
    expect(doc.getFrames()).toHaveLength(0);
    expect(doc.getImages()).toHaveLength(0);

    // Redo restores them identically
    expect(doc.redo()).toBe(true);
    expect(doc.getLayers()).toHaveLength(2);
    expect(doc.getFrames()).toHaveLength(2);
    expect(doc.getImages()).toHaveLength(2);
  });

  it('validates all Phase 6 Library, Folder, Archive/Trash & PDF Import messages with Zod', () => {
    expect(
      ClientMessageSchema.safeParse({
        type: 'notebook:update-meta',
        operationId: createOperationId(),
        sequence: 1,
        sentAtMs: 1000,
        notebookId: 'nb-1',
        title: 'Calculus',
        folderId: 'fld-1',
        tags: ['maths', 'finals'],
        isFavorite: true,
        cover: { preset: 'emerald', pattern: 'grid', icon: '📐', customCoverAssetUrl: null },
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'notebook:archive',
        operationId: createOperationId(),
        sequence: 2,
        sentAtMs: 1001,
        notebookId: 'nb-1',
        archived: true,
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'notebook:trash',
        operationId: createOperationId(),
        sequence: 3,
        sentAtMs: 1002,
        notebookId: 'nb-1',
        trashed: true,
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'notebook:delete-permanent',
        operationId: createOperationId(),
        sequence: 4,
        sentAtMs: 1003,
        notebookId: 'nb-1',
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'folder:create',
        operationId: createOperationId(),
        sequence: 5,
        sentAtMs: 1004,
        name: 'Physics',
        color: '#2563eb',
        icon: '⚛️',
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'folder:delete',
        operationId: createOperationId(),
        sequence: 6,
        sentAtMs: 1005,
        folderId: 'fld-1',
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'pdf:import-pages',
        operationId: createOperationId(),
        sequence: 7,
        sentAtMs: 1006,
        pdfName: 'Worksheet.pdf',
        pages: [
          {
            assetId: 'a1',
            url: '/api/assets/nb-1/a1',
            widthPx: 1000,
            heightPx: 1400,
            worldWidth: 1050,
            worldHeight: 1470,
            title: 'Worksheet · p.1',
          },
        ],
      }).success,
    ).toBe(true);
  });
});
