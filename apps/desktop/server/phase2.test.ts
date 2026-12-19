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
import { PairingManager } from './pairing.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('Phase 2 persistence: image assets, schema v2 migration, reopen undo/redo stability', () => {
  it('stores and resolves image assets safely and blocks path traversal', () => {
    const dir = makeTempDir('sn-asset-');
    try {
      const storage = new NotebookStorage(dir);
      const nbId = storage.getActiveNotebookId();
      const pngBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

      const saved = storage.saveImageAsset(nbId, pngBytes, 'image/png');
      expect(fs.existsSync(saved.filePath)).toBe(true);
      expect(saved.filePath.includes(`${path.sep}assets${path.sep}`)).toBe(true);

      const resolved = storage.resolveImageAsset(nbId, saved.assetId);
      expect(resolved?.mimeType).toBe('image/png');
      expect(fs.readFileSync(resolved!.filePath).equals(pngBytes)).toBe(true);

      // Security check: path traversal must return null
      expect(storage.resolveImageAsset('../escape', saved.assetId)).toBeNull();
      expect(storage.resolveImageAsset(nbId, '../../secret')).toBeNull();
      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('edit -> save -> close -> reopen -> undo/redo preserves layers, text, image, and strokes', () => {
    const dir = makeTempDir('sn-roundtrip-');
    try {
      const storage1 = new NotebookStorage(dir);
      const doc1 = new NotebookDocument();
      const nbId = storage1.getActiveNotebookId();
      storage1.openNotebook(nbId, doc1);

      const bgLayer = doc1.createLayer('Diagrams');
      const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
      const asset = storage1.saveImageAsset(nbId, png, 'image/png');
      doc1.addImage({
        id: createOperationId(),
        kind: 'image',
        assetId: asset.assetId,
        notebookId: nbId,
        mimeType: 'image/png',
        x: 10,
        y: 20,
        width: 200,
        height: 150,
        rotation: 0,
        layerId: bgLayer.id,
        createdAtMs: 10,
      });

      const txtId = createOperationId();
      doc1.upsertText({
        id: txtId,
        kind: 'text',
        text: 'Diagram label',
        x: 30,
        y: 200,
        width: 180,
        fontSize: 22,
        color: '#1d4ed8',
        rotation: 0,
        layerId: bgLayer.id,
        createdAtMs: 20,
      });

      const sid = createOperationId();
      doc1.startStroke({
        strokeId: sid,
        tool: 'pen',
        color: '#0f172a',
        size: 4,
        opacity: 1,
        point: { x: 50, y: 50, p: 0.5 },
        authorRole: 'phone',
        authorSessionId: 'p1',
        createdAtMs: 30,
        layerId: bgLayer.id,
      });
      doc1.commitStroke(sid, [{ x: 150, y: 120, p: 0.7 }]);

      // Save durably & compact
      storage1.compactNotebook(doc1);
      storage1.close();

      // Reopen fresh instance
      const storage2 = new NotebookStorage(dir);
      const doc2 = new NotebookDocument();
      storage2.openNotebook(nbId, doc2);

      expect(doc2.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
      expect(doc2.getLayers()).toHaveLength(2);
      expect(doc2.getImages()).toHaveLength(1);
      expect(doc2.getTexts()).toHaveLength(1);
      expect(doc2.getCommittedStrokes()).toHaveLength(1);

      // Undo/redo stability after reopen!
      expect(doc2.undo()).toBe(true);
      expect(doc2.getCommittedStrokes()).toHaveLength(0);
      expect(doc2.redo()).toBe(true);
      expect(doc2.getCommittedStrokes()).toHaveLength(1);

      expect(doc2.undo()).toBe(true); // undo stroke
      expect(doc2.undo()).toBe(true); // undo text
      expect(doc2.getTexts()).toHaveLength(0);
      expect(doc2.redo()).toBe(true);
      expect(doc2.getTexts()[0].text).toBe('Diagram label');
      storage2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists and revokes trusted paired devices from SQLite cleanly', () => {
    const dir = makeTempDir('sn-revoke-');
    try {
      const storage = new NotebookStorage(dir);
      const pm = new PairingManager(60_000, Date.now(), storage);

      const tok1 = pm.issueSession('phone', 'dev-phone-1', 'Family Moto', true);
      pm.issueSession('phone', 'dev-phone-2', 'Guest Phone', false);

      expect(pm.listTrustedDevices('phone').map((d) => d.deviceId)).toEqual(['dev-phone-1']);
      expect(pm.validateSessionToken(tok1, 'phone')?.deviceLabel).toBe('Family Moto');

      expect(pm.revokeDevice('dev-phone-1')).toBe(true);
      expect(pm.listTrustedDevices('phone')).toHaveLength(0);
      expect(pm.validateSessionToken(tok1, 'phone')).toBeNull();
      expect(pm.findRememberedDevice('dev-phone-1', 'phone')).toBeNull();
      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
