import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createOperationId, NotebookDocument } from '@smartnotebook/shared-protocol';
import { appendJournalLineSync, atomicWriteFileSync } from './atomicFs.js';
import { PairingManager } from './pairing.js';
import { NotebookStorage } from './storage.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

describe('NotebookStorage (SQLite + atomic package + crash recovery)', () => {
  it('creates, renames, lists, and switches notebooks with full versioned package layout', () => {
    const dir = makeTempDir('sn-storage-');
    try {
      const storage = new NotebookStorage(dir);
      const firstId = storage.getActiveNotebookId();
      const pkgDir = path.join(dir, 'notebooks', firstId);

      expect(fs.existsSync(path.join(pkgDir, 'manifest.json'))).toBe(true);
      expect(fs.existsSync(path.join(pkgDir, 'document.json'))).toBe(true);
      expect(fs.existsSync(path.join(pkgDir, 'assets'))).toBe(true);
      expect(fs.existsSync(path.join(pkgDir, 'previews'))).toBe(true);
      expect(fs.existsSync(path.join(dir, 'smartnotebook.sqlite'))).toBe(true);

      const second = storage.createNotebook('Calculus Notes', undefined, true);
      expect(storage.getActiveNotebookId()).toBe(second.id);

      const renamed = storage.renameNotebook(second.id, 'Linear Algebra');
      expect(renamed?.title).toBe('Linear Algebra');
      const manifest = JSON.parse(
        fs.readFileSync(path.join(dir, 'notebooks', second.id, 'manifest.json'), 'utf8'),
      ) as { title: string };
      expect(manifest.title).toBe('Linear Algebra');

      expect(storage.listNotebooks()).toHaveLength(2);
      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recovers uncompacted durable journal ops after a simulated crash / forced kill', () => {
    const dir = makeTempDir('sn-crash-');
    try {
      const storage1 = new NotebookStorage(dir);
      const doc1 = new NotebookDocument();
      const id = storage1.getActiveNotebookId();
      storage1.openNotebook(id, doc1);

      const strokeId = createOperationId();
      doc1.startStroke({
        strokeId,
        tool: 'pencil',
        style: 'crisp',
        color: '#0f172a',
        size: 4,
        opacity: 0.76,
        point: { x: 10, y: 20, p: 0.6, t: 100 },
        authorRole: 'phone',
        authorSessionId: 'p1',
        createdAtMs: 100,
      });
      const committed = doc1.commitStroke(strokeId, [{ x: 60, y: 80, p: 0.7, t: 120 }])!;

      // Simulate writing to journal.jsonl just before a forced process kill (no compaction!)
      storage1.recordDurableOp(doc1, {
        kind: 'commit-stroke',
        revision: doc1.revision,
        ts: Date.now(),
        stroke: committed,
      });
      // Append a torn trailing line simulating mid-write power loss
      appendJournalLineSync(path.join(dir, 'notebooks', id, 'journal.jsonl'), undefined);
      storage1.close();

      // Restart fresh storage + document -> MUST recover stroke & flag recoveredFromCrash
      const storage2 = new NotebookStorage(dir);
      const doc2 = new NotebookDocument();
      const reopened = storage2.openNotebook(id, doc2);
      expect(reopened?.recovered).toBe(true);
      expect(doc2.getCommittedStrokes()).toHaveLength(1);
      expect(doc2.getCommittedStrokes()[0].id).toBe(strokeId);
      expect(storage2.getStatusInfo().recoveredFromCrash).toBe(true);
      storage2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists remembered paired devices across restarts and enforces approval requests', () => {
    const dir = makeTempDir('sn-pair-');
    try {
      const storage1 = new NotebookStorage(dir);
      const pm1 = new PairingManager(60_000, Date.now(), storage1);
      const token = pm1.getActiveToken().token;

      const req = pm1.consumePairingTokenForApproval(
        token,
        'phone',
        'device-abc-123',
        'Moto Edge 60',
        '10.0.0.5',
      );
      expect(req.ok).toBe(true);
      if (!req.ok) return;
      expect(pm1.listPendingApprovals()).toHaveLength(1);

      const resolved = pm1.resolveApproval(req.request.requestId);
      expect(resolved?.deviceLabel).toBe('Moto Edge 60');
      const sessionToken = pm1.issueSession('phone', 'device-abc-123', 'Moto Edge 60', true);
      storage1.close();

      // Fresh server boot finds remembered device in SQLite
      const storage2 = new NotebookStorage(dir);
      const pm2 = new PairingManager(60_000, Date.now(), storage2);
      expect(pm2.validateSessionToken(sessionToken, 'phone')?.deviceLabel).toBe('Moto Edge 60');
      expect(pm2.findRememberedDevice('device-abc-123', 'phone')?.remembered).toBe(true);
      storage2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('atomicWriteFileSync replaces target cleanly without leaving .tmp files', () => {
    const dir = makeTempDir('sn-atomic-');
    try {
      const target = path.join(dir, 'manifest.json');
      atomicWriteFileSync(target, '{"v":1}');
      atomicWriteFileSync(target, '{"v":2}');
      expect(fs.readFileSync(target, 'utf8')).toBe('{"v":2}');
      expect(fs.readdirSync(dir)).toEqual(['manifest.json']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
