import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createOperationId, NotebookDocument } from '@smartnotebook/shared-protocol';
import { BackupEngine } from './backupEngine.js';
import type { DriveOAuthCredentials } from './credentialVault.js';
import type { DriveTransport, RemoteDriveBackupItem } from './driveConnector.js';
import { NotebookStorage } from './storage.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

class MockDriveTransport implements DriveTransport {
  public online = true;
  public uploadCalls = 0;
  public files = new Map<string, { name: string; content: string; appProperties: Record<string, string> }>();

  async refreshAccessToken(_creds: DriveOAuthCredentials) {
    if (!this.online) throw new Error('Network offline');
    return { accessToken: 'mock-access-token', expiresInSec: 3600 };
  }

  async ensureBackupFolder(_accessToken: string, _folderName: string) {
    if (!this.online) throw new Error('Network offline');
    return 'mock-folder-id';
  }

  async uploadBundle(
    _accessToken: string,
    _folderId: string,
    fileName: string,
    bundleJson: string,
    appProperties: Record<string, string>,
  ) {
    this.uploadCalls += 1;
    if (!this.online) throw new Error('Network offline during upload');
    const driveFileId = `drive_file_${this.uploadCalls}`;
    this.files.set(driveFileId, { name: fileName, content: bundleJson, appProperties });
    return { driveFileId };
  }

  async listBackups(_accessToken: string, _folderId: string): Promise<RemoteDriveBackupItem[]> {
    if (!this.online) throw new Error('Network offline');
    return Array.from(this.files.entries()).map(([driveFileId, f]) => ({
      driveFileId,
      name: f.name,
      snapshotId: f.appProperties.snapshotId ?? null,
      notebookId: f.appProperties.notebookId ?? null,
      modifiedTime: new Date().toISOString(),
      sizeBytes: Buffer.byteLength(f.content, 'utf8'),
    }));
  }

  async downloadBundle(_accessToken: string, driveFileId: string): Promise<string> {
    if (!this.online) throw new Error('Network offline');
    const found = this.files.get(driveFileId);
    if (!found) throw new Error(`Remote file not found: ${driveFileId}`);
    return found.content;
  }
}

function addStroke(doc: NotebookDocument, x: number, y: number): string {
  const id = createOperationId();
  doc.startStroke({
    strokeId: id,
    tool: 'pen',
    color: '#111827',
    size: 3,
    opacity: 1,
    point: { x, y, p: 0.5 },
    authorRole: 'phone',
    authorSessionId: 'p1',
    createdAtMs: Date.now(),
  });
  doc.commitStroke(id, [{ x: x + 40, y: y + 20, p: 0.5 }]);
  return id;
}

describe('Phase 5 — Immutable Backups, Retention, Safe Restore, Encrypted Vault & Offline Drive Queue', () => {
  it('creates immutable snapshots with SHA-256 checksums and rejects tampered bundles', () => {
    const dir = makeTempDir('sn-p5-snap-');
    try {
      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      const nbId = storage.getActiveNotebookId();
      storage.openNotebook(nbId, doc);

      addStroke(doc, 10, 20);
      storage.saveImageAsset(nbId, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png');

      const engine = new BackupEngine(storage, { allowOsDpapi: false });
      const snap = engine.createSnapshot({ activeDoc: doc, reason: 'manual', enqueueForDrive: false });

      expect(snap.assetCount).toBe(1);
      expect(snap.bundleSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(engine.verifySnapshot(snap.snapshotId).ok).toBe(true);

      // Tamper with document.json inside immutable snapshot -> verification MUST fail!
      const snapDocPath = path.join(engine.getSnapshotDir(nbId, snap.snapshotId), 'document.json');
      fs.appendFileSync(snapDocPath, ' ');
      const check = engine.verifySnapshot(snap.snapshotId);
      expect(check.ok).toBe(false);
      expect(check.error).toContain('Checksum mismatch');

      // Restore MUST refuse corrupted snapshot without touching active doc
      const res = engine.restoreSnapshot({
        snapshotId: snap.snapshotId,
        mode: 'full',
        activeDoc: doc,
      });
      expect(res.ok).toBe(false);
      expect(doc.getCommittedCount()).toBe(1);

      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('enforces retention pruning while preserving newest snapshot and pinned pre-restore snapshots', () => {
    const dir = makeTempDir('sn-p5-ret-');
    try {
      let fakeNow = 1_700_000_000_000;
      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      storage.openNotebook(storage.getActiveNotebookId(), doc);

      const engine = new BackupEngine(storage, {
        allowOsDpapi: false,
        nowFn: () => fakeNow,
      });
      engine.updatePolicy({
        retention: { maxSnapshotsPerNotebook: 2, maxAgeDays: 10, keepPinnedPreRestore: true },
      });

      const s1 = engine.createSnapshot({ activeDoc: doc, reason: 'manual', enqueueForDrive: false });
      fakeNow += 1000;
      const sPre = engine.createSnapshot({ activeDoc: doc, reason: 'pre-restore', enqueueForDrive: false });
      fakeNow += 1000;
      const s2 = engine.createSnapshot({ activeDoc: doc, reason: 'checkpoint', enqueueForDrive: false });
      fakeNow += 1000;
      const s3 = engine.createSnapshot({ activeDoc: doc, reason: 'manual', enqueueForDrive: false });

      const pruned = engine.pruneSnapshots();
      // s1 is pruned (over count=2); s3 & s2 kept, and sPre kept because keepPinnedPreRestore=true
      expect(pruned.removedIds).toEqual([s1.snapshotId]);
      const remaining = engine.listSnapshots().map((s) => s.snapshotId);
      expect(remaining).toContain(s3.snapshotId);
      expect(remaining).toContain(s2.snapshotId);
      expect(remaining).toContain(sPre.snapshotId);

      // Advance clock 30 days (> maxAgeDays=10): newest snapshot s3 MUST STILL NEVER be deleted
      fakeNow += 30 * 24 * 3600_000;
      const prunedAge = engine.pruneSnapshots();
      expect(prunedAge.removedIds).toContain(s2.snapshotId);
      expect(engine.listSnapshots().map((s) => s.snapshotId)).toContain(s3.snapshotId);
      expect(engine.listSnapshots().map((s) => s.snapshotId)).toContain(sPre.snapshotId);

      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates automatic pre-restore safety snapshot, supports full restore + 1-click rollback & selective copy restore', () => {
    const dir = makeTempDir('sn-p5-restore-');
    try {
      let fakeNow = 1_700_000_000_000;
      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      const nbId = storage.getActiveNotebookId();
      storage.openNotebook(nbId, doc);

      // State V1: 1 stroke
      const stroke1 = addStroke(doc, 10, 10);
      const engine = new BackupEngine(storage, {
        allowOsDpapi: false,
        nowFn: () => {
          fakeNow += 1000;
          return fakeNow;
        },
      });
      const snapV1 = engine.createSnapshot({ activeDoc: doc, reason: 'manual', enqueueForDrive: false });

      // State V2: 3 strokes (user keeps writing)
      addStroke(doc, 100, 100);
      addStroke(doc, 200, 200);
      expect(doc.getCommittedCount()).toBe(3);

      // Selective restore -> creates a new notebook copy without touching active 3-stroke notebook!
      const selRes = engine.restoreSnapshot({
        snapshotId: snapV1.snapshotId,
        mode: 'selective',
        activeDoc: doc,
      });
      expect(selRes.ok).toBe(true);
      expect(selRes.restoredNotebookId).not.toBe(nbId);
      expect(doc.getCommittedCount()).toBe(3);
      expect(storage.listNotebooks()).toHaveLength(2);

      // Full restore to V1 -> auto-creates pre-restore safety snapshot of V2, reloads active doc to 1 stroke!
      const fullRes = engine.restoreSnapshot({
        snapshotId: snapV1.snapshotId,
        mode: 'full',
        activeDoc: doc,
      });
      expect(fullRes.ok).toBe(true);
      expect(fullRes.preRestoreSnapshotId).toBeTruthy();
      expect(doc.getCommittedCount()).toBe(1);
      expect(doc.getCommittedStrokes()[0].id).toBe(stroke1);

      // 1-Click Rollback using preRestoreSnapshotId -> restores all 3 strokes of V2 cleanly!
      const rollbackRes = engine.restoreSnapshot({
        snapshotId: fullRes.preRestoreSnapshotId!,
        mode: 'full',
        activeDoc: doc,
      });
      expect(rollbackRes.ok).toBe(true);
      expect(doc.getCommittedCount()).toBe(3);

      // Verify SQLite/WAL survives full close & reopen after restore
      storage.close();
      const storage2 = new NotebookStorage(dir);
      const doc2 = new NotebookDocument();
      storage2.openNotebook(nbId, doc2);
      expect(doc2.getCommittedCount()).toBe(3);
      storage2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('encrypts Drive OAuth credentials (never plain-text), enforces 48h delay, retries offline with backoff, and restores from Drive', async () => {
    const dir = makeTempDir('sn-p5-drive-');
    try {
      let fakeNow = 1_700_000_000_000;
      const transport = new MockDriveTransport();
      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      const nbId = storage.getActiveNotebookId();
      storage.openNotebook(nbId, doc);

      addStroke(doc, 50, 50);

      const engine = new BackupEngine(storage, {
        transport,
        allowOsDpapi: false,
        nowFn: () => fakeNow,
        baseRetryBackoffMs: 10_000,
      });

      const secretRefresh = '1//super-secret-refresh-token-xyz';
      engine.configureDrive({
        clientId: 'client-123.apps.googleusercontent.com',
        clientSecret: 'secret-456',
        refreshToken: secretRefresh,
        accountEmail: 'student@example.com',
      });

      // Verify credentials file on disk is encrypted (contains ZERO plain-text token)
      const rawVaultOnDisk = fs.readFileSync(engine.vault.getVaultPath(), 'utf8');
      expect(rawVaultOnDisk).not.toContain(secretRefresh);
      expect(rawVaultOnDisk).not.toContain('secret-456');
      expect(engine.getStatus().drive.configured).toBe(true);
      expect(engine.getStatus().drive.accountEmail).toBe('student@example.com');
      expect(engine.getStatus().drive.delayHours).toBe(48);

      // Create snapshot -> queued with 48h delay; immediate tick should SKIP it!
      const snap = engine.createSnapshot({ activeDoc: doc, reason: 'checkpoint' });
      const earlyTick = await engine.processQueueTick();
      expect(earlyTick.uploaded).toBe(0);
      expect(earlyTick.skipped).toBe(1);
      expect(engine.getStatus().pendingCount).toBe(1);

      // Advance clock 48 hours while OFFLINE -> fails gracefully with backoff, never throws!
      fakeNow += 48 * 3600_000 + 1000;
      transport.online = false;
      const offlineTick = await engine.processQueueTick();
      expect(offlineTick.failed).toBe(1);
      expect(engine.getStatus().failedCount).toBe(1);
      expect(engine.getStatus().state).toBe('failed');

      // Immediate retry before backoff expires -> skipped
      const tooSoonRetry = await engine.processQueueTick();
      expect(tooSoonRetry.skipped).toBe(1);

      // Come back ONLINE after backoff window -> succeeds automatically!
      fakeNow += 15_000;
      transport.online = true;
      const recoveredTick = await engine.processQueueTick();
      expect(recoveredTick.uploaded).toBe(1);
      expect(engine.getStatus().failedCount).toBe(0);
      expect(engine.getStatus().pendingCount).toBe(0);
      expect(engine.getStatus().state).toBe('synced');

      // List & restore from mocked Google Drive into a fresh copy
      const remote = await engine.listRemoteDriveBackups();
      expect(remote).toHaveLength(1);
      expect(remote[0].snapshotId).toBe(snap.snapshotId);

      const driveRestore = await engine.restoreFromDrive({
        driveFileId: remote[0].driveFileId,
        mode: 'selective',
        activeDoc: doc,
      });
      expect(driveRestore.ok).toBe(true);
      expect(driveRestore.preRestoreSnapshotId).toBeTruthy();

      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
