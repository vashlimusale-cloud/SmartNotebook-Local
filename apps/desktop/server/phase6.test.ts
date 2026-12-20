import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  createOperationId,
  DOCUMENT_SCHEMA_VERSION,
  NotebookDocument,
  PAGE_SIZE_PRESETS,
} from '@smartnotebook/shared-protocol';
import { BackupEngine } from './backupEngine.js';
import { NotebookStorage } from './storage.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Phase 6 — Library Metadata, Archive/Trash, Instant Search, Pre-Migration Snapshot & PDF Import Persistence', () => {
  it('triggers Phase 5 automatic pre-migration safety snapshot on v4 -> v5 upgrade', () => {
    const dir = makeTempDir('sn-p6-mig-');
    try {
      const storage = new NotebookStorage(dir);
      const engine = new BackupEngine(storage, { allowOsDpapi: false });
      const nbId = storage.getActiveNotebookId();

      // Simulate an existing v4 document.json on disk
      const pkg = storage.getNotebookPackagePaths(nbId);
      const v4Doc = new NotebookDocument().serialize();
      (v4Doc as { schemaVersion: number }).schemaVersion = 4;
      fs.writeFileSync(pkg.document, JSON.stringify(v4Doc), 'utf8');

      // Opening the v4 notebook triggers onBeforeMigration -> captures pre-migration snapshot!
      const doc = new NotebookDocument();
      storage.openNotebook(nbId, doc);

      expect(doc.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
      expect(doc.schemaVersion).toBe(5);
      const snaps = engine.listSnapshots(nbId);
      expect(snaps.some((s) => s.reason === 'pre-migration')).toBe(true);

      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports folders, custom covers, tags, favorites, archive, trash, active switch safety, and permanent delete', () => {
    const dir = makeTempDir('sn-p6-lib-');
    try {
      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      const nb1 = storage.getActiveNotebookId();
      storage.openNotebook(nb1, doc);

      const folder = storage.createFolder('Physics', '#047857', '⚛️');
      expect(storage.listFolders()).toHaveLength(1);

      const nb2 = storage.createNotebook('Kinematics Notes', undefined, false);
      const updated = storage.updateNotebookMeta(nb2.id, {
        folderId: folder.id,
        tags: ['mechanics', 'exam'],
        isFavorite: true,
        cover: { preset: 'emerald', pattern: 'grid', icon: '⚛️', customCoverAssetUrl: null },
      });

      expect(updated?.folderId).toBe(folder.id);
      expect(updated?.tags).toEqual(['mechanics', 'exam']);
      expect(updated?.isFavorite).toBe(true);
      expect(updated?.cover?.preset).toBe('emerald');

      // Archive & unarchive
      const archived = storage.setNotebookArchived(nb2.id, true);
      expect(archived?.archivedAtMs).toBeTruthy();
      expect(storage.setNotebookArchived(nb2.id, false)?.archivedAtMs).toBeNull();

      // Trash active notebook -> automatically switches active notebook to nb2 without breaking!
      const trashRes = storage.setNotebookTrashed(nb1, true, doc);
      expect(trashRes.summary?.deletedAtMs).toBeTruthy();
      expect(trashRes.switchedActiveTo).toBe(nb2.id);
      expect(storage.getActiveNotebookId()).toBe(nb2.id);

      // Permanent delete of trashed nb1 succeeds cleanly
      const permDel = storage.permanentlyDeleteNotebook(nb1);
      expect(permDel.deleted).toBe(true);
      expect(storage.getNotebookSummary(nb1)).toBeNull();

      // Deleting folder clears folderId on nb2 cleanly
      expect(storage.deleteFolder(folder.id)).toBe(true);
      expect(storage.getNotebookSummary(nb2.id)?.folderId).toBeNull();

      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('indexes and searches across notebook titles, folders, tags, Phase 4 frame titles, and canvas text boxes', () => {
    const dir = makeTempDir('sn-p6-search-');
    try {
      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      const nbId = storage.getActiveNotebookId();
      storage.openNotebook(nbId, doc);

      const folder = storage.createFolder('Mathematics', '#1d4ed8', '📐');
      storage.updateNotebookMeta(nbId, {
        title: 'Quadratic Equations',
        folderId: folder.id,
        tags: ['algebra', 'class10'],
      });

      const frameId = createOperationId();
      doc.upsertFrame({
        id: frameId,
        kind: 'frame',
        title: 'Discriminant Formula Sheet',
        order: 0,
        x: 100,
        y: 120,
        width: PAGE_SIZE_PRESETS.a4.width,
        height: PAGE_SIZE_PRESETS.a4.height,
        sizePreset: 'a4',
        background: 'ruled',
        createdAtMs: 1000,
      });

      doc.upsertText({
        id: createOperationId(),
        kind: 'text',
        x: 340,
        y: 420,
        width: 260,
        text: 'Remember b^2 - 4ac determines real roots',
        fontSize: 18,
        color: '#111827',
        rotation: 0,
        layerId: doc.getActiveLayerId(),
        createdAtMs: 1001,
      });

      storage.compactNotebook(doc);

      // Search by tag / folder / title
      const nbHits = storage.searchAll('class10');
      expect(nbHits.some((h) => h.kind === 'notebook' && h.notebookId === nbId)).toBe(true);

      // Search by Phase 4 frame title -> returns exact frameId!
      const frameHits = storage.searchAll('Discriminant');
      expect(frameHits.some((h) => h.kind === 'frame' && h.frameId === frameId)).toBe(true);

      // Search by canvas text box -> returns exact coordinates!
      const textHits = storage.searchAll('4ac determines');
      const match = textHits.find((h) => h.kind === 'text');
      expect(match).toBeTruthy();
      expect(match?.x).toBe(340);
      expect(match?.y).toBe(420);

      // Archived notebook excluded by default, included when includeArchived=true
      storage.setNotebookArchived(nbId, true);
      expect(storage.searchAll('Discriminant')).toHaveLength(0);
      expect(storage.searchAll('Discriminant', { includeArchived: true })).toHaveLength(1);

      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists offline PDF imported pages (locked layer + ordered frames + assets) across restart', () => {
    const dir = makeTempDir('sn-p6-pdf-');
    try {
      const s1 = new NotebookStorage(dir);
      const doc1 = new NotebookDocument();
      const nbId = s1.getActiveNotebookId();
      s1.openNotebook(nbId, doc1);

      const saved1 = s1.saveImageAsset(nbId, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png');
      const saved2 = s1.saveImageAsset(nbId, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png');

      doc1.importPdfPages('Geometry_Workbook.pdf', nbId, [
        {
          assetId: saved1.assetId,
          url: `/api/assets/${nbId}/${saved1.assetId}`,
          widthPx: 1000,
          heightPx: 1414,
          worldWidth: 1050,
          worldHeight: 1485,
          title: 'Geometry_Workbook · p.1',
        },
        {
          assetId: saved2.assetId,
          url: `/api/assets/${nbId}/${saved2.assetId}`,
          widthPx: 1000,
          heightPx: 1414,
          worldWidth: 1050,
          worldHeight: 1485,
          title: 'Geometry_Workbook · p.2',
        },
      ]);

      s1.recordDurableOp(doc1, {
        kind: 'snapshot',
        revision: doc1.revision,
        ts: Date.now(),
        state: doc1.serialize(),
      });
      s1.close();

      // Reopen fresh instance & verify PDF frames, locked layer, and assets survive restart
      const s2 = new NotebookStorage(dir);
      const doc2 = new NotebookDocument();
      s2.openNotebook(nbId, doc2);

      expect(doc2.getFrames()).toHaveLength(2);
      expect(doc2.getFrames()[0].title).toBe('Geometry_Workbook · p.1');
      expect(doc2.getImages()).toHaveLength(2);
      const pdfLayer = doc2.getLayers().find((l) => l.name === 'PDF: Geometry_Workbook');
      expect(pdfLayer?.locked).toBe(true);
      expect(s2.resolveImageAsset(nbId, saved1.assetId)).not.toBeNull();

      s2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps search_index and frame_count in sync across create, rename, folder delete, and startup backfill', () => {
    const dir = makeTempDir('sn-p6-search-sync-');
    try {
      const s1 = new NotebookStorage(dir);
      const nb = s1.createNotebook('Quantum Mechanics', undefined, false);
      expect(s1.searchAll('Quantum').some((h) => h.notebookId === nb.id)).toBe(true);

      s1.renameNotebook(nb.id, 'Optics Notes');
      expect(s1.searchAll('Quantum')).toHaveLength(0);
      expect(s1.searchAll('Optics').some((h) => h.notebookId === nb.id)).toBe(true);

      const folder = s1.createFolder('ChemistryFolder', '#047857', '🧪');
      s1.updateNotebookMeta(nb.id, { folderId: folder.id });
      expect(s1.searchAll('ChemistryFolder').some((h) => h.notebookId === nb.id)).toBe(true);

      expect(s1.deleteFolder(folder.id)).toBe(true);
      expect(s1.searchAll('ChemistryFolder')).toHaveLength(0);
      expect(s1.searchAll('Optics').some((h) => h.notebookId === nb.id)).toBe(true);

      // Write a frame directly to nb's document.json and simulate a pre-Phase-6 DB missing search_index
      const pkg = s1.getNotebookPackagePaths(nb.id);
      const doc = new NotebookDocument();
      doc.upsertFrame({
        id: createOperationId(),
        kind: 'frame',
        title: 'Refraction Worksheet',
        order: 0,
        x: 0,
        y: 0,
        width: PAGE_SIZE_PRESETS.a4.width,
        height: PAGE_SIZE_PRESETS.a4.height,
        sizePreset: 'a4',
        background: 'plain',
        createdAtMs: Date.now(),
      });
      fs.writeFileSync(pkg.document, JSON.stringify(doc.serialize()), 'utf8');
      s1.close();

      // Reopen storage after clearing search_index & frame_count via direct sqlite check
      const rawDb = new DatabaseSync(path.join(dir, 'smartnotebook.sqlite'));
      rawDb.prepare('DELETE FROM search_index WHERE notebook_id = ?').run(nb.id);
      rawDb.prepare('UPDATE notebooks SET frame_count = 0 WHERE id = ?').run(nb.id);
      rawDb.close();

      const s2 = new NotebookStorage(dir);
      expect(s2.getNotebookSummary(nb.id)?.frameCount).toBe(1);
      expect(s2.searchAll('Refraction Worksheet').some((h) => h.kind === 'frame')).toBe(true);
      s2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
