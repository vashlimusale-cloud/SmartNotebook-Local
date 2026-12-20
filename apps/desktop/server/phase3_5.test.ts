import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createOperationId,
  DEFAULT_LAYER_ID,
  NotebookDocument,
  type ShapeObject,
} from '@smartnotebook/shared-protocol';
import { PairingManager } from './pairing.js';
import { NotebookStorage } from './storage.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartnotebook-p35-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Phase 3.5 — Durable Trusted-Device Reconnect & Desktop-Site Reload Fix', () => {
  it('immediately reconnects a remembered phone across server restart & Desktop-site toggle even with stale ?token=', () => {
    const dir = makeTempDir();
    const storage1 = new NotebookStorage(dir);
    const pm1 = new PairingManager(60_000, 1_000, storage1);

    const qrToken = pm1.getActiveToken(1_000).token;
    const deviceId = 'phone-pixel-durable-01';

    // 1. Initial QR pairing requires laptop approval
    const first = pm1.authenticatePhoneHandshake({
      deviceId,
      deviceLabel: 'Pixel 9',
      pairingToken: qrToken,
      remoteIp: '192.168.1.50',
      nowMs: 2_000,
    });
    expect(first.outcome).toBe('pending-approval');

    // 2. Laptop approves with Remember = true (persisted to SQLite)
    const sessionToken = pm1.issueSession('phone', deviceId, 'Pixel 9', true);

    // 3. Simulate laptop host restart: fresh NotebookStorage + PairingManager hydrated from SQLite
    storage1.close();
    const storage2 = new NotebookStorage(dir);
    const pm2 = new PairingManager(60_000, 5_000, storage2);

    // 4. Simulate Chrome/Edge "Desktop site" toggle:
    //    - UA changes ("Linux x86_64" -> "Phone Pad")
    //    - Old/expired ?token= is STILL present in URL
    //    - Phone sends durable deviceId + sessionToken from localStorage/IndexedDB
    const desktopSiteWithToken = pm2.authenticatePhoneHandshake({
      deviceId,
      deviceLabel: 'Phone Pad',
      pairingToken: qrToken, // stale one-time token!
      sessionToken,
      remoteIp: '192.168.1.50',
      nowMs: 10_000,
    });
    expect(desktopSiteWithToken.outcome).toBe('authenticated');
    if (desktopSiteWithToken.outcome === 'authenticated') {
      expect(desktopSiteWithToken.session.deviceId).toBe(deviceId);
    }

    // 5. Even if sessionToken was evicted from localStorage and only deviceId survived in IndexedDB/URL:
    const deviceIdOnly = pm2.authenticatePhoneHandshake({
      deviceId,
      deviceLabel: 'Phone Pad',
      pairingToken: 'STALE-EXPIRED-TOKEN',
      remoteIp: '192.168.1.50',
      nowMs: 12_000,
    });
    expect(deviceIdOnly.outcome).toBe('authenticated');

    // 6. Revoking the trusted device immediately blocks reconnect
    const revoked = pm2.revokeDevice(deviceId);
    expect(revoked).toBe(true);

    const afterRevoke = pm2.authenticatePhoneHandshake({
      deviceId,
      deviceLabel: 'Phone Pad',
      sessionToken,
      remoteIp: '192.168.1.50',
      nowMs: 15_000,
    });
    expect(afterRevoke.outcome).toBe('error');
    if (afterRevoke.outcome === 'error') {
      expect(afterRevoke.code).toBe('UNAUTHORIZED');
    }

    storage2.close();
  });

  it('replays shape erasing (erase-strokes shapeIds & erase-area removedShapeIds) durably from WAL journal', () => {
    const dir = makeTempDir();
    const storage1 = new NotebookStorage(dir);
    const nb = storage1.createNotebook('Geometry Recovery', undefined, true);
    const doc1 = new NotebookDocument();
    storage1.openNotebook(nb.id, doc1);

    const rect: ShapeObject = {
      id: createOperationId(),
      kind: 'shape',
      shapeType: 'rectangle',
      x: 10,
      y: 10,
      width: 120,
      height: 80,
      rotation: 0,
      color: '#0f172a',
      strokeWidth: 4,
      opacity: 1,
      layerId: DEFAULT_LAYER_ID,
      createdAtMs: Date.now(),
    };
    const circle: ShapeObject = {
      id: createOperationId(),
      kind: 'shape',
      shapeType: 'circle',
      x: 200,
      y: 200,
      width: 100,
      height: 100,
      rotation: 0,
      color: '#2563eb',
      strokeWidth: 4,
      opacity: 1,
      layerId: DEFAULT_LAYER_ID,
      createdAtMs: Date.now(),
    };

    doc1.upsertShape(rect);
    storage1.recordDurableOp(doc1, {
      kind: 'shape-upsert',
      revision: doc1.revision,
      ts: Date.now(),
      shape: rect,
    });

    doc1.upsertShape(circle);
    storage1.recordDurableOp(doc1, {
      kind: 'shape-upsert',
      revision: doc1.revision,
      ts: Date.now(),
      shape: circle,
    });

    doc1.eraseObjects([], [rect.id]);
    storage1.recordDurableOp(doc1, {
      kind: 'erase-strokes',
      revision: doc1.revision,
      ts: Date.now(),
      strokeIds: [],
      shapeIds: [rect.id],
    });

    doc1.eraseArea(300, 250, 12);
    storage1.recordDurableOp(doc1, {
      kind: 'erase-area',
      revision: doc1.revision,
      ts: Date.now(),
      removedStrokeIds: [],
      removedShapeIds: [circle.id],
      addedStrokes: [],
    });

    // Close without snapshot compaction to simulate abrupt crash
    storage1.close();

    const storage2 = new NotebookStorage(dir);
    const doc2 = new NotebookDocument();
    const reopened = storage2.openNotebook(nb.id, doc2);
    expect(reopened?.recovered).toBe(true);
    expect(doc2.getShapes()).toHaveLength(0);

    storage2.close();
  });
});
