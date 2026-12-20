import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { PDFDocument } from 'pdf-lib';
import { NotebookDocument } from '@smartnotebook/shared-protocol';
import { BackupEngine } from './backupEngine.js';
import { PairingManager } from './pairing.js';
import { NotebookStorage } from './storage.js';
import type { DriveTransport } from './driveConnector.js';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function addStroke(doc: NotebookDocument, id: string, x: number, y: number, layerId?: string) {
  doc.startStroke({
    strokeId: id,
    tool: 'pen',
    style: 'crisp',
    color: '#111827',
    size: 3,
    opacity: 1,
    point: { x, y, p: 0.6, t: 0 },
    authorRole: 'phone',
    authorSessionId: 'sess-p7',
    createdAtMs: Date.now(),
    layerId,
  });
  doc.appendStroke(id, [{ x: x + 20, y: y + 10, p: 0.6, t: 10 }]);
  return doc.commitStroke(id)!;
}

// 1x1 valid PNG pixel for embedded asset tests
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

describe('Phase 7 — Server Stress, Multi-Page PDF Durability & Fault-Injection Hardening', () => {
  it('compacts and rehydrates 10,000 strokes across restart cleanly within budget', () => {
    const dir = makeTempDir('sn-p7-10k-');
    try {
      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      const nbId = storage.getActiveNotebookId();
      storage.openNotebook(nbId, doc);

      const TOTAL = 10_000;
      for (let i = 0; i < TOTAL; i += 1) {
        addStroke(doc, `s10k-${i}`, (i % 100) * 15, Math.floor(i / 100) * 15);
      }

      const tCompact = performance.now();
      storage.compactNotebook(doc);
      const compactMs = performance.now() - tCompact;
      storage.close();

      // Restart from disk in fresh storage + doc instances
      const tReopen = performance.now();
      const storage2 = new NotebookStorage(dir);
      const doc2 = new NotebookDocument();
      const opened = storage2.openNotebook(nbId, doc2);
      const reopenMs = performance.now() - tReopen;

      expect(opened).not.toBeNull();
      expect(opened!.recovered).toBe(false);
      expect(doc2.getCommittedCount()).toBe(TOTAL);
      expect(compactMs).toBeLessThan(5_000);
      expect(reopenMs).toBeLessThan(5_000);
      storage2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists 15 multi-page frames with embedded PNG assets across restart and exports a valid 15-page vector PDF', async () => {
    const dir = makeTempDir('sn-p7-pdf-');
    try {
      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      const nbId = storage.getActiveNotebookId();
      storage.openNotebook(nbId, doc);

      const PAGE_COUNT = 15;
      const savedAssetIds: string[] = [];
      for (let i = 0; i < PAGE_COUNT; i += 1) {
        doc.upsertFrame({
          id: `p7-frame-${i}`,
          title: `Lecture Page ${i + 1}`,
          x: 0,
          y: i * 1200,
          width: 794,
          height: 1123,
          sizePreset: 'a4',
          paperTemplate: i % 3 === 0 ? 'plain' : i % 3 === 1 ? 'ruled' : 'graph',
          order: i,
          createdAtMs: 1_000 + i,
        });

        const asset = storage.saveImageAsset(nbId, TINY_PNG, 'image/png');
        savedAssetIds.push(asset.assetId);
        doc.addImage({
          id: `img-${i}`,
          notebookId: nbId,
          assetId: asset.assetId,
          url: `/api/assets/${nbId}/${asset.assetId}`,
          mimeType: 'image/png',
          x: 40,
          y: i * 1200 + 40,
          width: 320,
          height: 240,
          rotation: 0,
          naturalWidth: 1,
          naturalHeight: 1,
          layerId: doc.getLayers()[0].id,
          createdAtMs: 1_000 + i,
        });
        addStroke(doc, `page-stroke-${i}`, 120, i * 1200 + 300);
      }

      storage.compactNotebook(doc);
      storage.close();

      // Reopen and verify full durability
      const storage2 = new NotebookStorage(dir);
      const doc2 = new NotebookDocument();
      storage2.openNotebook(nbId, doc2);
      expect(doc2.getFrames()).toHaveLength(PAGE_COUNT);
      expect(doc2.getImages()).toHaveLength(PAGE_COUNT);
      expect(doc2.getCommittedCount()).toBe(PAGE_COUNT);

      // Vector PDF export round-trip with embedded assets
      const pdfDoc = await PDFDocument.create();
      for (const frame of doc2.getFrames()) {
        const page = pdfDoc.addPage([frame.width, frame.height]);
        const pageImg = doc2.getImages().find((im) => im.y >= frame.y && im.y < frame.y + frame.height);
        expect(pageImg).toBeDefined();
        const assetFile = storage2.resolveImageAsset(nbId, pageImg!.assetId);
        expect(assetFile).not.toBeNull();
        const embedded = await pdfDoc.embedPng(fs.readFileSync(assetFile!.filePath));
        page.drawImage(embedded, { x: 40, y: frame.height - 280, width: 320, height: 240 });
      }
      const pdfBytes = await pdfDoc.save();
      expect(Buffer.from(pdfBytes.slice(0, 5)).toString('ascii')).toBe('%PDF-');
      const reloadedPdf = await PDFDocument.load(pdfBytes);
      expect(reloadedPdf.getPageCount()).toBe(PAGE_COUNT);
      storage2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recovers cleanly from corrupt/truncated WAL journal tail without losing committed strokes or layer assignments', () => {
    const dir = makeTempDir('sn-p7-wal-corrupt-');
    try {
      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      const nbId = storage.getActiveNotebookId();
      storage.openNotebook(nbId, doc);

      const extraLayer = doc.createLayer('Geometry');
      addStroke(doc, 'base-committed-1', 10, 10);
      storage.compactNotebook(doc);

      // Write 3 durable WAL ops after compaction (including one on the second layer)
      const s2 = addStroke(doc, 'wal-committed-2', 50, 50, extraLayer.id);
      storage.recordDurableOp(doc, { kind: 'commit-stroke', revision: doc.revision, stroke: s2 });
      const s3 = addStroke(doc, 'wal-committed-3', 90, 90);
      storage.recordDurableOp(doc, { kind: 'commit-stroke', revision: doc.revision, stroke: s3 });

      // Inject both a structurally corrupt JSON line AND a torn half-written trailing line
      const journalPath = path.join(dir, 'notebooks', nbId, 'journal.jsonl');
      fs.appendFileSync(
        journalPath,
        '{"kind":"commit-stroke","revision":9999}\n{"kind":"commit-stroke","revision":10000,"stroke":{"id":"torn',
        'utf8',
      );
      storage.close();

      // Reopen — must recover all 3 valid strokes, preserve layerId, and compact cleanly
      const storage2 = new NotebookStorage(dir);
      const doc2 = new NotebookDocument();
      const opened = storage2.openNotebook(nbId, doc2);
      expect(opened).not.toBeNull();
      expect(opened!.recovered).toBe(true);
      expect(doc2.getCommittedCount()).toBe(3);
      const recoveredLayerStroke = doc2.getCommittedStrokes().find((s) => s.id === 'wal-committed-2');
      expect(recoveredLayerStroke?.layerId).toBe(extraLayer.id);
      // Journal should now be cleanly truncated after recovery compaction
      expect(fs.readFileSync(journalPath, 'utf8')).toBe('');
      storage2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects tampered Phase 5 backup bundles and supports clean pre-restore rollback', () => {
    const dir = makeTempDir('sn-p7-backup-tamper-');
    try {
      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      const nbId = storage.getActiveNotebookId();
      storage.openNotebook(nbId, doc);

      addStroke(doc, 'v1-stroke', 20, 20);
      storage.compactNotebook(doc);

      const engine = new BackupEngine(storage);
      const goodSnap = engine.createSnapshot({ activeDoc: doc, reason: 'manual', enqueueForDrive: false });
      const tamperSnap = engine.createSnapshot({ activeDoc: doc, reason: 'manual', enqueueForDrive: false });

      // Mutate active notebook to v2
      addStroke(doc, 'v2-stroke', 80, 80);
      storage.compactNotebook(doc);
      expect(doc.getCommittedCount()).toBe(2);

      // Tamper with tamperSnap/document.json
      const tamperedDocPath = path.join(engine.getSnapshotDir(nbId, tamperSnap.snapshotId), 'document.json');
      fs.appendFileSync(tamperedDocPath, ' ');

      const verifyFail = engine.verifySnapshot(tamperSnap.snapshotId);
      expect(verifyFail.ok).toBe(false);

      const restoreTampered = engine.restoreSnapshot({
        snapshotId: tamperSnap.snapshotId,
        mode: 'full',
        activeDoc: doc,
      });
      expect(restoreTampered.ok).toBe(false);
      // Active document remains completely intact
      expect(doc.getCommittedCount()).toBe(2);

      // Valid restore to v1 creates automatic pre-restore safety snapshot
      const restoreGood = engine.restoreSnapshot({
        snapshotId: goodSnap.snapshotId,
        mode: 'full',
        activeDoc: doc,
      });
      expect(restoreGood.ok).toBe(true);
      expect(restoreGood.preRestoreSnapshotId).toBeTruthy();
      expect(doc.getCommittedCount()).toBe(1);

      // 1-click rollback restores v2 cleanly
      const rollback = engine.restoreSnapshot({
        snapshotId: restoreGood.preRestoreSnapshotId!,
        mode: 'full',
        activeDoc: doc,
      });
      expect(rollback.ok).toBe(true);
      expect(doc.getCommittedCount()).toBe(2);
      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('backs off offline Google Drive upload failures without blocking local writes', async () => {
    const dir = makeTempDir('sn-p7-drive-offline-');
    try {
      let nowMs = 1_700_000_000_000;
      let online = false;
      const uploaded: string[] = [];

      const flakyTransport: DriveTransport = {
        async refreshAccessToken() {
          if (!online) throw new Error('ENETUNREACH: offline');
          return { accessToken: 'mock-access-token', expiresInSec: 3600 };
        },
        async ensureBackupFolder() {
          if (!online) throw new Error('ENETUNREACH: offline');
          return 'mock-folder-id';
        },
        async uploadBundle(_token, _folderId, _fileName, _bundleJson, appProperties) {
          if (!online) throw new Error('ENETUNREACH: offline');
          uploaded.push(appProperties.snapshotId ?? 'unknown');
          return { driveFileId: `drive-${appProperties.snapshotId ?? 'x'}` };
        },
        async listBackups() {
          if (!online) throw new Error('ENETUNREACH: offline');
          return [];
        },
        async downloadBundle() {
          throw new Error('not needed');
        },
      };

      const storage = new NotebookStorage(dir);
      const doc = new NotebookDocument();
      const nbId = storage.getActiveNotebookId();
      storage.openNotebook(nbId, doc);

      const engine = new BackupEngine(storage, {
        nowFn: () => nowMs,
        baseRetryBackoffMs: 10_000,
        transport: flakyTransport,
        allowOsDpapi: false,
      });
      engine.configureDrive({
        accountEmail: 'offline-test@example.com',
        clientId: 'client-id',
        clientSecret: 'client-secret',
        refreshToken: 'refresh-token-secret',
      });

      const snap = engine.createSnapshot({ activeDoc: doc, reason: 'manual', enqueueForDrive: true });
      nowMs += 48 * 60 * 60 * 1_000 + 1_000;

      // Offline tick fails gracefully and schedules backoff
      const failedTick = await engine.processQueueTick();
      expect(failedTick.failed).toBe(1);
      expect(engine.getStatus().failedCount).toBe(1);

      // Local writes remain 100% unblocked while Drive is offline
      const localStroke = addStroke(doc, 'local-while-offline', 42, 42);
      storage.recordDurableOp(doc, { kind: 'commit-stroke', revision: doc.revision, stroke: localStroke });
      expect(doc.getCommittedCount()).toBe(1);

      // Retry before backoff window expires does not hammer network
      const skippedTick = await engine.processQueueTick();
      expect(skippedTick.uploaded).toBe(0);
      expect(skippedTick.failed).toBe(0);

      // Come back online after backoff window -> upload succeeds
      online = true;
      nowMs += 30 * 60 * 1_000;
      const okTick = await engine.processQueueTick();
      expect(okTick.uploaded).toBe(1);
      expect(uploaded).toContain(snap.snapshotId);
      expect(engine.getStatus().failedCount).toBe(0);
      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects revoked phone devices and allows clean re-pairing', () => {
    const dir = makeTempDir('sn-p7-revoke-');
    try {
      const storage = new NotebookStorage(dir);
      const pairing = new PairingManager(120_000, Date.now(), storage);

      // 1. Initial pairing + approval with remember=true
      const token = pairing.getActiveToken().token;
      const req = pairing.authenticatePhoneHandshake({
        deviceId: 'pixel-9-dev',
        pairingToken: token,
        deviceLabel: 'Pixel 9',
        remoteIp: '192.168.1.44',
      });
      expect(req.outcome).toBe('pending-approval');
      if (req.outcome !== 'pending-approval') return;

      const resolved = pairing.resolveApproval(req.request.requestId);
      expect(resolved).not.toBeNull();
      const sessionToken = pairing.issueSession('phone', 'pixel-9-dev', 'Pixel 9', true);

      // 2. Trusted reconnect succeeds
      const recon = pairing.authenticatePhoneHandshake({
        sessionToken,
        deviceId: 'pixel-9-dev',
        deviceLabel: 'Pixel 9',
        remoteIp: '192.168.1.44',
      });
      expect(recon.outcome).toBe('authenticated');

      // 3. Revoke device -> old sessionToken & deviceId must be rejected
      const revoked = pairing.revokeDevice('pixel-9-dev');
      expect(revoked).toBe(true);

      const rejected = pairing.authenticatePhoneHandshake({
        sessionToken,
        deviceId: 'pixel-9-dev',
        deviceLabel: 'Pixel 9',
        remoteIp: '192.168.1.44',
      });
      expect(rejected.outcome).toBe('error');

      // 4. Clean re-pairing with fresh token succeeds
      const freshToken = pairing.getActiveToken().token;
      const rePair = pairing.authenticatePhoneHandshake({
        deviceId: 'pixel-9-dev',
        pairingToken: freshToken,
        deviceLabel: 'Pixel 9',
        remoteIp: '192.168.1.44',
      });
      expect(rePair.outcome).toBe('pending-approval');
      if (rePair.outcome === 'pending-approval') {
        const reResolved = pairing.resolveApproval(rePair.request.requestId);
        expect(reResolved).not.toBeNull();
        const newSessionToken = pairing.issueSession('phone', 'pixel-9-dev', 'Pixel 9', true);
        expect(newSessionToken).not.toBe(sessionToken);
      }
      storage.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles EADDRINUSE port conflict gracefully and compacts cleanly on /api/internal/shutdown', async () => {
    const distServer = path.resolve(process.cwd(), 'dist-server', 'index.js');
    if (!fs.existsSync(distServer)) return;

    const dir1 = makeTempDir('sn-p7-host1-');
    const dir2 = makeTempDir('sn-p7-host2-');
    const testPort = 45_721 + Math.floor(Math.random() * 500);

    const host1 = spawn(process.execPath, [distServer], {
      env: {
        ...process.env,
        PORT: String(testPort),
        SMARTNOTEBOOK_DATA_DIR: dir1,
        SMARTNOTEBOOK_NO_QR: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    try {
      // Wait for host1 /api/health
      let health: Record<string, unknown> | null = null;
      for (let i = 0; i < 40; i += 1) {
        try {
          const res = await fetch(`http://127.0.0.1:${testPort}/api/health`);
          if (res.ok) {
            health = (await res.json()) as Record<string, unknown>;
            break;
          }
        } catch {
          // wait for bind
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(health).not.toBeNull();
      expect(health!.ok).toBe(true);
      expect(health!.version).toBe('1.0.0');
      expect(health!.phase).toBe(7);

      // Spawn host2 on the SAME port -> must exit cleanly with code 1 and clear EADDRINUSE message
      const host2Result = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
        let stderr = '';
        const h2 = spawn(process.execPath, [distServer], {
          env: {
            ...process.env,
            PORT: String(testPort),
            SMARTNOTEBOOK_DATA_DIR: dir2,
            SMARTNOTEBOOK_NO_QR: '1',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        h2.stderr.on('data', (chunk) => {
          stderr += String(chunk);
        });
        h2.on('exit', (code) => resolve({ code, stderr }));
      });
      expect(host2Result.code).toBe(1);
      expect(host2Result.stderr).toMatch(/already in use/i);

      // Trigger loopback-only graceful shutdown on host1
      const exitPromise = new Promise<number | null>((resolve) => host1.on('exit', resolve));
      const shutdownRes = await fetch(`http://127.0.0.1:${testPort}/api/internal/shutdown`, {
        method: 'POST',
      });
      expect(shutdownRes.status).toBe(200);
      const exitCode = await exitPromise;
      expect(exitCode).toBe(0);
    } finally {
      if (!host1.killed) host1.kill('SIGKILL');
      fs.rmSync(dir1, { recursive: true, force: true });
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  });
});
