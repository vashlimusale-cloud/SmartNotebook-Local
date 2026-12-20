import { describe, expect, it } from 'vitest';
import {
  BackupStatusInfoSchema,
  ClientMessageSchema,
  createOperationId,
  ServerMessageSchema,
} from '../src/index.js';

describe('Phase 5 — Backup, Retention & Drive Sync Protocol Schemas', () => {
  it('validates all Phase 5 backup client messages with Zod', () => {
    expect(ClientMessageSchema.safeParse({ type: 'backup:status' }).success).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'backup:create',
        operationId: createOperationId(),
        sequence: 1,
        sentAtMs: 1000,
        reason: 'manual',
        uploadImmediately: true,
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'backup:restore',
        operationId: createOperationId(),
        sequence: 2,
        sentAtMs: 1001,
        snapshotId: 'snap_1000_abcd1234',
        mode: 'full',
        includeAssets: true,
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'backup:prune',
        operationId: createOperationId(),
        sequence: 3,
        sentAtMs: 1002,
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'backup:policy-update',
        operationId: createOperationId(),
        sequence: 4,
        sentAtMs: 1003,
        retention: { maxSnapshotsPerNotebook: 20, maxAgeDays: 60, keepPinnedPreRestore: true },
        delayHours: 48,
        autoBackupEnabled: true,
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'backup:drive-sync-now',
        operationId: createOperationId(),
        sequence: 5,
        sentAtMs: 1004,
      }).success,
    ).toBe(true);

    expect(
      ClientMessageSchema.safeParse({
        type: 'backup:drive-disconnect',
        operationId: createOperationId(),
        sequence: 6,
        sentAtMs: 1005,
      }).success,
    ).toBe(true);
  });

  it('validates backup:status and backup:restore-result server messages', () => {
    const statusPayload = {
      state: 'pending' as const,
      lastBackupAtMs: 1700000000000,
      lastDriveSyncAtMs: null,
      pendingCount: 1,
      failedCount: 0,
      restoring: false,
      lastError: null,
      retention: {
        maxSnapshotsPerNotebook: 15,
        maxAgeDays: 30,
        keepPinnedPreRestore: true,
      },
      drive: {
        enabled: true,
        configured: true,
        connected: true,
        accountEmail: 'user@example.com',
        folderName: 'SmartNotebook Backups',
        delayHours: 48,
        autoBackupEnabled: true,
        credentialBackend: 'encrypted-local-vault' as const,
      },
      snapshots: [
        {
          snapshotId: 'snap_1700000000000_12345678',
          notebookId: 'nb-1',
          notebookTitle: 'Maths 1',
          reason: 'manual' as const,
          createdAtMs: 1700000000000,
          revision: 12,
          schemaVersion: 4,
          sizeBytes: 2048,
          assetCount: 1,
          bundleSha256: 'a'.repeat(64),
          fileChecksums: { 'document.json': 'b'.repeat(64) },
          driveFileId: null,
          uploadedAtMs: null,
        },
      ],
      queue: [
        {
          queueId: 'q_123',
          snapshotId: 'snap_1700000000000_12345678',
          notebookId: 'nb-1',
          status: 'pending' as const,
          eligibleAtMs: 1700172800000,
          attempts: 0,
          maxAttempts: 6,
          nextRetryAtMs: null,
          lastError: null,
          createdAtMs: 1700000000000,
        },
      ],
    };

    expect(BackupStatusInfoSchema.safeParse(statusPayload).success).toBe(true);
    expect(
      ServerMessageSchema.safeParse({
        type: 'backup:status',
        status: statusPayload,
      }).success,
    ).toBe(true);

    expect(
      ServerMessageSchema.safeParse({
        type: 'backup:restore-result',
        ok: true,
        snapshotId: 'snap_1700000000000_12345678',
        mode: 'full',
        preRestoreSnapshotId: 'snap_1700000005000_87654321',
        restoredNotebookId: 'nb-1',
        error: null,
      }).success,
    ).toBe(true);
  });
});
