import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  createOperationId,
  DOCUMENT_SCHEMA_VERSION,
  NotebookDocument,
  type BackupQueueItem,
  type BackupReason,
  type BackupRetentionPolicy,
  type BackupSnapshotMeta,
  type BackupStatusInfo,
  type BackupSyncState,
} from '@smartnotebook/shared-protocol';
import { atomicWriteFileSync } from './atomicFs.js';
import { CredentialVault, type DriveOAuthCredentials } from './credentialVault.js';
import {
  DriveBackupConnector,
  type DriveTransport,
  type RemoteDriveBackupItem,
  type SerializedBackupBundle,
} from './driveConnector.js';
import type { NotebookStorage } from './storage.js';

const DEFAULT_RETENTION: BackupRetentionPolicy = {
  maxSnapshotsPerNotebook: 15,
  maxAgeDays: 30,
  keepPinnedPreRestore: true,
};

const DEFAULT_DELAY_HOURS = 48; // 2-day default delayed backup policy
const DEFAULT_FOLDER_NAME = 'SmartNotebook Backups';
const DEFAULT_MAX_RETRY_ATTEMPTS = 6;
const BASE_RETRY_BACKOFF_MS = 60_000; // 1m, 2m, 4m, 8m, 16m, 32m (capped at 60m)
const MAX_RETRY_BACKOFF_MS = 60 * 60_000;

interface SnapshotRow {
  snapshot_id: string;
  notebook_id: string;
  notebook_title: string;
  reason: BackupReason;
  created_at_ms: number;
  revision: number;
  schema_version: number;
  size_bytes: number;
  asset_count: number;
  bundle_sha256: string;
  file_checksums_json: string;
  drive_file_id: string | null;
  uploaded_at_ms: number | null;
}

interface QueueRow {
  queue_id: string;
  snapshot_id: string;
  notebook_id: string;
  status: 'pending' | 'uploading' | 'failed' | 'completed';
  eligible_at_ms: number;
  attempts: number;
  max_attempts: number;
  next_retry_at_ms: number | null;
  last_error: string | null;
  created_at_ms: number;
}

export interface RestoreResult {
  ok: boolean;
  snapshotId: string;
  mode: 'full' | 'selective';
  preRestoreSnapshotId: string | null;
  restoredNotebookId: string | null;
  error: string | null;
}

export interface BackupEngineOptions {
  transport?: DriveTransport;
  allowOsDpapi?: boolean;
  nowFn?: () => number;
  baseRetryBackoffMs?: number;
  onStatusChange?: (status: BackupStatusInfo) => void;
}

function sha256Buffer(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function computeBundleSha256(fileChecksums: Record<string, string>): string {
  const keys = Object.keys(fileChecksums).sort();
  const canonical = keys.map((k) => `${k}:${fileChecksums[k]}`).join('\n');
  return sha256Buffer(canonical);
}

/**
 * Phase 5 Immutable Backup, Retention, Safe Restore & Delayed Google Drive Sync Engine.
 *
 * Offline-first guarantee:
 * - Local SQLite + atomic notebook packages remain the sole primary authority.
 * - Any Drive error or offline state is isolated to the queue and NEVER blocks writing.
 */
export class BackupEngine {
  private readonly storage: NotebookStorage;
  private readonly db: DatabaseSync;
  private readonly backupsDir: string;
  public readonly vault: CredentialVault;
  public readonly drive: DriveBackupConnector;
  private readonly nowFn: () => number;
  private readonly baseRetryBackoffMs: number;
  private readonly onStatusChange?: (status: BackupStatusInfo) => void;

  private retention: BackupRetentionPolicy = { ...DEFAULT_RETENTION };
  private delayHours = DEFAULT_DELAY_HOURS;
  private autoBackupEnabled = true;
  private folderName = DEFAULT_FOLDER_NAME;

  private syncing = false;
  private restoring = false;
  private lastError: string | null = null;
  private lastDriveSyncAtMs: number | null = null;
  private driveReachable = true;
  private timer: NodeJS.Timeout | null = null;

  constructor(storage: NotebookStorage, options?: BackupEngineOptions) {
    this.storage = storage;
    this.db = storage.getDatabase();
    this.backupsDir = path.join(storage.dataDir, 'backups');
    fs.mkdirSync(this.backupsDir, { recursive: true });

    this.vault = new CredentialVault(storage.dataDir, {
      allowOsDpapi: options?.allowOsDpapi,
    });
    this.drive = new DriveBackupConnector(this.vault, options?.transport);
    this.nowFn = options?.nowFn ?? (() => Date.now());
    this.baseRetryBackoffMs = options?.baseRetryBackoffMs ?? BASE_RETRY_BACKOFF_MS;
    this.onStatusChange = options?.onStatusChange;

    this.initSchema();
    this.loadSettings();

    // Automatically capture an immutable pre-migration snapshot before upgrading old notebooks
    this.storage.onBeforeMigration = (notebookId) => {
      this.createSnapshot({
        notebookId,
        reason: 'pre-migration',
        enqueueForDrive: false,
      });
    };
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS backup_snapshots (
        snapshot_id TEXT PRIMARY KEY,
        notebook_id TEXT NOT NULL,
        notebook_title TEXT NOT NULL,
        reason TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        revision INTEGER NOT NULL,
        schema_version INTEGER NOT NULL,
        size_bytes INTEGER NOT NULL,
        asset_count INTEGER NOT NULL,
        bundle_sha256 TEXT NOT NULL,
        file_checksums_json TEXT NOT NULL,
        drive_file_id TEXT,
        uploaded_at_ms INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_backup_snapshots_nb_time
        ON backup_snapshots(notebook_id, created_at_ms DESC);

      CREATE TABLE IF NOT EXISTS backup_queue (
        queue_id TEXT PRIMARY KEY,
        snapshot_id TEXT NOT NULL,
        notebook_id TEXT NOT NULL,
        status TEXT NOT NULL,
        eligible_at_ms INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT ${DEFAULT_MAX_RETRY_ATTEMPTS},
        next_retry_at_ms INTEGER,
        last_error TEXT,
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS backup_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );
    `);
  }

  private loadSettings(): void {
    const rows = this.db
      .prepare('SELECT key, value_json FROM backup_settings')
      .all() as Array<{ key: string; value_json: string }>;
    for (const row of rows) {
      try {
        const val = JSON.parse(row.value_json);
        if (row.key === 'retention' && val && typeof val === 'object') {
          this.retention = {
            maxSnapshotsPerNotebook:
              typeof val.maxSnapshotsPerNotebook === 'number'
                ? val.maxSnapshotsPerNotebook
                : DEFAULT_RETENTION.maxSnapshotsPerNotebook,
            maxAgeDays:
              typeof val.maxAgeDays === 'number' ? val.maxAgeDays : DEFAULT_RETENTION.maxAgeDays,
            keepPinnedPreRestore:
              typeof val.keepPinnedPreRestore === 'boolean'
                ? val.keepPinnedPreRestore
                : DEFAULT_RETENTION.keepPinnedPreRestore,
          };
        } else if (row.key === 'delayHours' && typeof val === 'number') {
          this.delayHours = val;
        } else if (row.key === 'autoBackupEnabled' && typeof val === 'boolean') {
          this.autoBackupEnabled = val;
        } else if (row.key === 'folderName' && typeof val === 'string' && val.trim()) {
          this.folderName = val.trim();
        } else if (row.key === 'lastDriveSyncAtMs' && typeof val === 'number') {
          this.lastDriveSyncAtMs = val;
        }
      } catch {
        // ignore malformed setting
      }
    }
  }

  private saveSetting(key: string, value: unknown): void {
    this.db
      .prepare(
        `INSERT INTO backup_settings (key, value_json) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json`,
      )
      .run(key, JSON.stringify(value));
  }

  startScheduler(intervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.processQueueTick();
    }, intervalMs);
    this.timer.unref?.();
  }

  stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private emitStatus(): void {
    if (this.onStatusChange) {
      try {
        this.onStatusChange(this.getStatus());
      } catch {
        // ignore observer errors
      }
    }
  }

  getSnapshotDir(notebookId: string, snapshotId: string): string {
    return path.join(this.backupsDir, notebookId, snapshotId);
  }

  private rowToSnapshot(row: SnapshotRow): BackupSnapshotMeta {
    return {
      snapshotId: row.snapshot_id,
      notebookId: row.notebook_id,
      notebookTitle: row.notebook_title,
      reason: row.reason,
      createdAtMs: row.created_at_ms,
      revision: row.revision,
      schemaVersion: row.schema_version,
      sizeBytes: row.size_bytes,
      assetCount: row.asset_count,
      bundleSha256: row.bundle_sha256,
      fileChecksums: JSON.parse(row.file_checksums_json) as Record<string, string>,
      driveFileId: row.drive_file_id,
      uploadedAtMs: row.uploaded_at_ms,
    };
  }

  private rowToQueue(row: QueueRow): BackupQueueItem {
    return {
      queueId: row.queue_id,
      snapshotId: row.snapshot_id,
      notebookId: row.notebook_id,
      status: row.status,
      eligibleAtMs: row.eligible_at_ms,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      nextRetryAtMs: row.next_retry_at_ms,
      lastError: row.last_error,
      createdAtMs: row.created_at_ms,
    };
  }

  listSnapshots(notebookId?: string): BackupSnapshotMeta[] {
    const rows = (
      notebookId
        ? this.db
            .prepare(
              'SELECT * FROM backup_snapshots WHERE notebook_id = ? ORDER BY created_at_ms DESC',
            )
            .all(notebookId)
        : this.db
            .prepare('SELECT * FROM backup_snapshots ORDER BY created_at_ms DESC LIMIT 200')
            .all()
    ) as unknown as SnapshotRow[];
    return rows.map((r) => this.rowToSnapshot(r));
  }

  getSnapshotMeta(snapshotId: string): BackupSnapshotMeta | null {
    const row = this.db
      .prepare('SELECT * FROM backup_snapshots WHERE snapshot_id = ?')
      .get(snapshotId) as SnapshotRow | undefined;
    return row ? this.rowToSnapshot(row) : null;
  }

  listQueue(): BackupQueueItem[] {
    const rows = this.db
      .prepare("SELECT * FROM backup_queue WHERE status != 'completed' ORDER BY created_at_ms DESC")
      .all() as unknown as QueueRow[];
    return rows.map((r) => this.rowToQueue(r));
  }

  getStatus(): BackupStatusInfo {
    const snapshots = this.listSnapshots();
    const queue = this.listQueue();
    const pendingCount = queue.filter((q) => q.status === 'pending' || q.status === 'uploading').length;
    const failedCount = queue.filter((q) => q.status === 'failed').length;
    const vaultSummary = this.vault.getRedactedSummary();

    let state: BackupSyncState = 'idle';
    if (this.restoring) {
      state = 'restoring';
    } else if (this.syncing) {
      state = 'syncing';
    } else if (failedCount > 0) {
      state = 'failed';
    } else if (!vaultSummary.configured || !this.driveReachable) {
      state = pendingCount > 0 ? 'offline' : 'idle';
    } else if (pendingCount > 0) {
      state = 'pending';
    } else if (this.lastDriveSyncAtMs !== null) {
      state = 'synced';
    }

    return {
      state,
      lastBackupAtMs: snapshots.length > 0 ? snapshots[0].createdAtMs : null,
      lastDriveSyncAtMs: this.lastDriveSyncAtMs,
      pendingCount,
      failedCount,
      restoring: this.restoring,
      lastError: this.lastError,
      retention: { ...this.retention },
      drive: {
        enabled: vaultSummary.configured,
        configured: vaultSummary.configured,
        connected: vaultSummary.configured && this.driveReachable,
        accountEmail: vaultSummary.accountEmail,
        folderName: this.folderName,
        delayHours: this.delayHours,
        autoBackupEnabled: this.autoBackupEnabled,
        credentialBackend: vaultSummary.credentialBackend,
      },
      snapshots,
      queue,
    };
  }

  updatePolicy(updates: {
    retention?: Partial<BackupRetentionPolicy>;
    delayHours?: number;
    autoBackupEnabled?: boolean;
    folderName?: string;
  }): BackupStatusInfo {
    if (updates.retention) {
      this.retention = {
        ...this.retention,
        ...updates.retention,
      };
      this.saveSetting('retention', this.retention);
    }
    if (typeof updates.delayHours === 'number' && Number.isFinite(updates.delayHours)) {
      this.delayHours = Math.max(0, Math.min(720, updates.delayHours));
      this.saveSetting('delayHours', this.delayHours);
    }
    if (typeof updates.autoBackupEnabled === 'boolean') {
      this.autoBackupEnabled = updates.autoBackupEnabled;
      this.saveSetting('autoBackupEnabled', this.autoBackupEnabled);
    }
    if (typeof updates.folderName === 'string' && updates.folderName.trim()) {
      this.folderName = updates.folderName.trim().slice(0, 120);
      this.saveSetting('folderName', this.folderName);
    }
    this.emitStatus();
    return this.getStatus();
  }

  configureDrive(creds: Omit<DriveOAuthCredentials, 'updatedAtMs'>): BackupStatusInfo {
    this.vault.saveCredentials({
      ...creds,
      updatedAtMs: this.nowFn(),
    });
    this.driveReachable = true;
    this.lastError = null;
    this.emitStatus();
    return this.getStatus();
  }

  disconnectDrive(): BackupStatusInfo {
    this.vault.clearCredentials();
    this.driveReachable = false;
    this.lastError = null;
    this.emitStatus();
    return this.getStatus();
  }

  /**
   * Creates an immutable local backup snapshot bundle with per-file SHA-256 checksums.
   * If `activeDoc` is provided for the active notebook, compacts it first so no WAL ink is missed.
   */
  createSnapshot(params: {
    notebookId?: string;
    activeDoc?: NotebookDocument | null;
    reason: BackupReason;
    enqueueForDrive?: boolean;
    uploadImmediately?: boolean;
  }): BackupSnapshotMeta {
    const notebookId = params.notebookId ?? this.storage.getActiveNotebookId();
    const summary = this.storage.getNotebookSummary(notebookId);
    if (!summary) {
      throw new Error(`Notebook not found: ${notebookId}`);
    }

    // Flush active in-memory doc to disk before taking immutable snapshot
    if (params.activeDoc && notebookId === this.storage.getActiveNotebookId()) {
      this.storage.compactNotebook(params.activeDoc);
    }

    const pkg = this.storage.getNotebookPackagePaths(notebookId);
    const snapshotId = `snap_${this.nowFn()}_${createOperationId().slice(0, 8)}`;
    const snapDir = this.getSnapshotDir(notebookId, snapshotId);
    const snapAssetsDir = path.join(snapDir, 'assets');
    fs.mkdirSync(snapAssetsDir, { recursive: true });

    const fileChecksums: Record<string, string> = {};
    let sizeBytes = 0;

    // 1. Copy manifest.json (synthesize if missing on legacy package)
    let manifestBuf: Buffer;
    if (fs.existsSync(pkg.manifest)) {
      manifestBuf = fs.readFileSync(pkg.manifest);
    } else {
      manifestBuf = Buffer.from(
        JSON.stringify(
          {
            schemaVersion: DOCUMENT_SCHEMA_VERSION,
            notebookId,
            title: summary.title,
            createdAtMs: summary.createdAtMs,
            updatedAtMs: summary.updatedAtMs,
            revision: summary.revision,
            strokeCount: summary.strokeCount,
            background: 'plain',
          },
          null,
          2,
        ),
        'utf8',
      );
    }
    atomicWriteFileSync(path.join(snapDir, 'manifest.json'), manifestBuf.toString('utf8'));
    fileChecksums['manifest.json'] = sha256Buffer(manifestBuf);
    sizeBytes += manifestBuf.byteLength;

    // 2. Copy document.json
    let documentBuf: Buffer;
    if (fs.existsSync(pkg.document)) {
      documentBuf = fs.readFileSync(pkg.document);
    } else {
      documentBuf = Buffer.from(JSON.stringify(new NotebookDocument().serialize()), 'utf8');
    }
    atomicWriteFileSync(path.join(snapDir, 'document.json'), documentBuf.toString('utf8'));
    fileChecksums['document.json'] = sha256Buffer(documentBuf);
    sizeBytes += documentBuf.byteLength;

    const parsedDoc = JSON.parse(documentBuf.toString('utf8')) as {
      schemaVersion?: number;
      revision?: number;
    };
    const schemaVersion =
      typeof parsedDoc.schemaVersion === 'number' ? parsedDoc.schemaVersion : DOCUMENT_SCHEMA_VERSION;
    const revision = typeof parsedDoc.revision === 'number' ? parsedDoc.revision : summary.revision;

    // 3. Copy all assets immutably
    let assetCount = 0;
    if (fs.existsSync(pkg.assets)) {
      const files = fs.readdirSync(pkg.assets).sort();
      for (const file of files) {
        const srcPath = path.join(pkg.assets, file);
        const stat = fs.statSync(srcPath);
        if (!stat.isFile()) continue;
        const assetBuf = fs.readFileSync(srcPath);
        fs.writeFileSync(path.join(snapAssetsDir, file), assetBuf);
        fileChecksums[`assets/${file}`] = sha256Buffer(assetBuf);
        sizeBytes += assetBuf.byteLength;
        assetCount += 1;
      }
    }

    const bundleSha256 = computeBundleSha256(fileChecksums);
    const createdAtMs = this.nowFn();

    const meta: BackupSnapshotMeta = {
      snapshotId,
      notebookId,
      notebookTitle: summary.title,
      reason: params.reason,
      createdAtMs,
      revision,
      schemaVersion,
      sizeBytes,
      assetCount,
      bundleSha256,
      fileChecksums,
      driveFileId: null,
      uploadedAtMs: null,
    };

    atomicWriteFileSync(path.join(snapDir, 'bundle-manifest.json'), JSON.stringify(meta, null, 2));

    this.db
      .prepare(
        `INSERT INTO backup_snapshots
          (snapshot_id, notebook_id, notebook_title, reason, created_at_ms, revision, schema_version,
           size_bytes, asset_count, bundle_sha256, file_checksums_json, drive_file_id, uploaded_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
      )
      .run(
        meta.snapshotId,
        meta.notebookId,
        meta.notebookTitle,
        meta.reason,
        meta.createdAtMs,
        meta.revision,
        meta.schemaVersion,
        meta.sizeBytes,
        meta.assetCount,
        meta.bundleSha256,
        JSON.stringify(meta.fileChecksums),
      );

    const shouldEnqueue =
      (params.enqueueForDrive ?? this.autoBackupEnabled) &&
      (this.drive.isConfigured() || params.uploadImmediately);

    if (shouldEnqueue) {
      const delayMs = params.uploadImmediately ? 0 : this.delayHours * 3600_000;
      this.enqueueSnapshotForDrive(meta.snapshotId, meta.notebookId, createdAtMs + delayMs);
    }

    this.emitStatus();
    return meta;
  }

  enqueueSnapshotForDrive(snapshotId: string, notebookId: string, eligibleAtMs: number): BackupQueueItem {
    const queueId = `q_${createOperationId().slice(0, 12)}`;
    const now = this.nowFn();
    this.db
      .prepare(
        `INSERT INTO backup_queue
          (queue_id, snapshot_id, notebook_id, status, eligible_at_ms, attempts, max_attempts, next_retry_at_ms, last_error, created_at_ms)
         VALUES (?, ?, ?, 'pending', ?, 0, ?, NULL, NULL, ?)`,
      )
      .run(queueId, snapshotId, notebookId, eligibleAtMs, DEFAULT_MAX_RETRY_ATTEMPTS, now);
    this.emitStatus();
    return {
      queueId,
      snapshotId,
      notebookId,
      status: 'pending',
      eligibleAtMs,
      attempts: 0,
      maxAttempts: DEFAULT_MAX_RETRY_ATTEMPTS,
      nextRetryAtMs: null,
      lastError: null,
      createdAtMs: now,
    };
  }

  /**
   * Verifies every file in an immutable snapshot bundle against its recorded SHA-256 checksums
   * AND recomputes the overall `bundleSha256`. Detects any corruption or tampering before restore.
   */
  verifySnapshot(snapshotId: string): { ok: boolean; error: string | null; meta: BackupSnapshotMeta | null } {
    const meta = this.getSnapshotMeta(snapshotId);
    if (!meta) {
      return { ok: false, error: `Snapshot not found: ${snapshotId}`, meta: null };
    }
    const snapDir = this.getSnapshotDir(meta.notebookId, meta.snapshotId);
    const bundleManifestPath = path.join(snapDir, 'bundle-manifest.json');
    if (!fs.existsSync(bundleManifestPath)) {
      return { ok: false, error: 'Snapshot bundle-manifest.json is missing', meta };
    }

    const diskMeta = JSON.parse(fs.readFileSync(bundleManifestPath, 'utf8')) as BackupSnapshotMeta;
    if (diskMeta.bundleSha256 !== meta.bundleSha256) {
      return { ok: false, error: 'Bundle SHA-256 mismatch between SQLite index and disk manifest', meta };
    }

    const recomputed: Record<string, string> = {};
    for (const [relPath, expectedHash] of Object.entries(meta.fileChecksums)) {
      const fullPath = path.join(snapDir, relPath);
      if (!fs.existsSync(fullPath)) {
        return { ok: false, error: `Missing snapshot file: ${relPath}`, meta };
      }
      const actualHash = sha256Buffer(fs.readFileSync(fullPath));
      if (actualHash !== expectedHash) {
        return { ok: false, error: `Checksum mismatch for ${relPath}`, meta };
      }
      recomputed[relPath] = actualHash;
    }

    if (computeBundleSha256(recomputed) !== meta.bundleSha256) {
      return { ok: false, error: 'Overall bundle SHA-256 verification failed', meta };
    }

    return { ok: true, error: null, meta };
  }

  /**
   * Retention & pruning engine:
   * - Enforces `maxSnapshotsPerNotebook` and `maxAgeDays` per notebook.
   * - Preserves pinned `pre-restore` / `pre-migration` snapshots when `keepPinnedPreRestore` is enabled.
   * - NEVER deletes the single newest valid snapshot for any notebook.
   */
  pruneSnapshots(notebookId?: string): { removedIds: string[] } {
    const now = this.nowFn();
    const maxAgeMs = this.retention.maxAgeDays * 24 * 3600_000;
    const removedIds: string[] = [];

    const all = this.listSnapshots(notebookId);
    const byNotebook = new Map<string, BackupSnapshotMeta[]>();
    for (const snap of all) {
      const list = byNotebook.get(snap.notebookId) ?? [];
      list.push(snap);
      byNotebook.set(snap.notebookId, list);
    }

    for (const [, snaps] of byNotebook) {
      // Already sorted DESC by createdAtMs
      let nonPinnedKept = 0;
      for (let i = 0; i < snaps.length; i += 1) {
        const snap = snaps[i];
        // Never prune the newest snapshot of a notebook
        if (i === 0) {
          nonPinnedKept += 1;
          continue;
        }
        const isSafetyPinned =
          this.retention.keepPinnedPreRestore &&
          (snap.reason === 'pre-restore' || snap.reason === 'pre-migration');
        if (isSafetyPinned) {
          continue;
        }
        const tooOld = now - snap.createdAtMs > maxAgeMs;
        const overCount = nonPinnedKept >= this.retention.maxSnapshotsPerNotebook;

        if (tooOld || overCount) {
          this.deleteSnapshotFilesAndRow(snap.notebookId, snap.snapshotId);
          removedIds.push(snap.snapshotId);
        } else {
          nonPinnedKept += 1;
        }
      }
    }

    if (removedIds.length > 0) {
      this.emitStatus();
    }
    return { removedIds };
  }

  private deleteSnapshotFilesAndRow(notebookId: string, snapshotId: string): void {
    const dir = this.getSnapshotDir(notebookId, snapshotId);
    try {
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    } catch {
      // ignore fs cleanup error
    }
    this.db.prepare('DELETE FROM backup_snapshots WHERE snapshot_id = ?').run(snapshotId);
    this.db.prepare('DELETE FROM backup_queue WHERE snapshot_id = ?').run(snapshotId);
  }

  /**
   * Safe restore with mandatory pre-restore safety net:
   * 1. Verifies target snapshot SHA-256 integrity BEFORE touching local state.
   * 2. Automatically snapshots current local notebook (`reason: 'pre-restore'`) for 1-click rollback.
   * 3. Applies either:
   *    - `full`: replaces target notebook's package & reloads SQLite/WAL + active in-memory doc.
   *    - `selective`: restores into a brand-new notebook copy (`<Title> (Restored)`), leaving active notebook untouched.
   */
  restoreSnapshot(params: {
    snapshotId: string;
    mode: 'full' | 'selective';
    includeAssets?: boolean;
    activeDoc?: NotebookDocument | null;
  }): RestoreResult {
    const { snapshotId, mode, includeAssets = true, activeDoc } = params;
    const verified = this.verifySnapshot(snapshotId);
    if (!verified.ok || !verified.meta) {
      return {
        ok: false,
        snapshotId,
        mode,
        preRestoreSnapshotId: null,
        restoredNotebookId: null,
        error: verified.error ?? 'Snapshot integrity check failed',
      };
    }

    const meta = verified.meta;
    this.restoring = true;
    this.emitStatus();

    let preRestoreSnapshotId: string | null = null;
    try {
      // Mandatory pre-restore safety snapshot of the target notebook (or active notebook)
      const safetyTargetId =
        this.storage.getNotebookSummary(meta.notebookId)?.id ?? this.storage.getActiveNotebookId();
      const preSnap = this.createSnapshot({
        notebookId: safetyTargetId,
        activeDoc,
        reason: 'pre-restore',
        enqueueForDrive: false,
      });
      preRestoreSnapshotId = preSnap.snapshotId;

      const snapDir = this.getSnapshotDir(meta.notebookId, meta.snapshotId);
      const manifestJson = fs.readFileSync(path.join(snapDir, 'manifest.json'), 'utf8');
      const documentJson = fs.readFileSync(path.join(snapDir, 'document.json'), 'utf8');
      const snapAssetsDir = path.join(snapDir, 'assets');

      const existingTarget = this.storage.getNotebookSummary(meta.notebookId);
      const createNewRow = mode === 'selective' || !existingTarget;
      const targetNotebookId = createNewRow ? createOperationId() : meta.notebookId;
      const restoredTitle =
        mode === 'selective'
          ? `${meta.notebookTitle} (Restored)`.slice(0, 120)
          : meta.notebookTitle;

      this.storage.applyRestoredNotebookBundle({
        targetNotebookId,
        title: restoredTitle,
        manifestJson,
        documentJson,
        assetsDirSource: snapAssetsDir,
        includeAssets,
        createNewNotebookRow: createNewRow,
        activeDocToReload: !createNewRow ? activeDoc : null,
      });

      this.lastError = null;
      return {
        ok: true,
        snapshotId,
        mode,
        preRestoreSnapshotId,
        restoredNotebookId: targetNotebookId,
        error: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastError = `Restore failed: ${msg}`;
      return {
        ok: false,
        snapshotId,
        mode,
        preRestoreSnapshotId,
        restoredNotebookId: null,
        error: msg,
      };
    } finally {
      this.restoring = false;
      this.emitStatus();
    }
  }

  private serializeSnapshotBundle(meta: BackupSnapshotMeta): SerializedBackupBundle {
    const snapDir = this.getSnapshotDir(meta.notebookId, meta.snapshotId);
    const manifestJson = fs.readFileSync(path.join(snapDir, 'manifest.json'), 'utf8');
    const documentJson = fs.readFileSync(path.join(snapDir, 'document.json'), 'utf8');
    const assets: Record<string, string> = {};
    const assetsDir = path.join(snapDir, 'assets');
    if (fs.existsSync(assetsDir)) {
      for (const file of fs.readdirSync(assetsDir).sort()) {
        const p = path.join(assetsDir, file);
        if (fs.statSync(p).isFile()) {
          assets[file] = fs.readFileSync(p).toString('base64');
        }
      }
    }
    return {
      bundleManifest: meta,
      manifestJson,
      documentJson,
      assets,
    };
  }

  /**
   * Processes eligible items in the delayed backup queue (respecting `eligibleAtMs` and retry backoff).
   * If `forceAll` is true (manual "Sync Now"), bypasses delay & retry timers immediately.
   */
  async processQueueTick(options?: { forceAll?: boolean; snapshotId?: string }): Promise<{
    uploaded: number;
    failed: number;
    skipped: number;
  }> {
    if (this.syncing) return { uploaded: 0, failed: 0, skipped: 0 };
    if (!this.drive.isConfigured()) {
      this.driveReachable = false;
      this.emitStatus();
      return { uploaded: 0, failed: 0, skipped: this.listQueue().length };
    }

    const now = this.nowFn();
    const forceAll = options?.forceAll ?? false;

    // If user clicked "Sync Now" for a specific snapshot not yet queued, enqueue it right away
    if (options?.snapshotId) {
      const snap = this.getSnapshotMeta(options.snapshotId);
      if (snap && !snap.driveFileId) {
        const existingQ = this.db
          .prepare("SELECT queue_id FROM backup_queue WHERE snapshot_id = ? AND status != 'completed'")
          .get(snap.snapshotId);
        if (!existingQ) {
          this.enqueueSnapshotForDrive(snap.snapshotId, snap.notebookId, now);
        }
      }
    }

    const queue = this.listQueue();
    let uploaded = 0;
    let failed = 0;
    let skipped = 0;

    this.syncing = true;
    this.emitStatus();

    try {
      for (const item of queue) {
        if (options?.snapshotId && item.snapshotId !== options.snapshotId) {
          skipped += 1;
          continue;
        }
        if (!forceAll) {
          if (item.eligibleAtMs > now) {
            skipped += 1;
            continue;
          }
          if (item.nextRetryAtMs && item.nextRetryAtMs > now) {
            skipped += 1;
            continue;
          }
          if (item.attempts >= item.maxAttempts) {
            skipped += 1;
            continue;
          }
        }

        const verified = this.verifySnapshot(item.snapshotId);
        if (!verified.ok || !verified.meta) {
          this.db
            .prepare("UPDATE backup_queue SET status = 'failed', last_error = ? WHERE queue_id = ?")
            .run(verified.error ?? 'Snapshot verification failed', item.queueId);
          failed += 1;
          continue;
        }

        this.db
          .prepare("UPDATE backup_queue SET status = 'uploading' WHERE queue_id = ?")
          .run(item.queueId);

        try {
          const bundle = this.serializeSnapshotBundle(verified.meta);
          const res = await this.drive.uploadSnapshotBundle(bundle, this.folderName);
          const doneAt = this.nowFn();

          this.db
            .prepare(
              'UPDATE backup_snapshots SET drive_file_id = ?, uploaded_at_ms = ? WHERE snapshot_id = ?',
            )
            .run(res.driveFileId, doneAt, verified.meta.snapshotId);

          this.db
            .prepare(
              "UPDATE backup_queue SET status = 'completed', last_error = NULL, next_retry_at_ms = NULL WHERE queue_id = ?",
            )
            .run(item.queueId);

          this.lastDriveSyncAtMs = doneAt;
          this.saveSetting('lastDriveSyncAtMs', doneAt);
          this.driveReachable = true;
          this.lastError = null;
          uploaded += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const nextAttempts = item.attempts + 1;
          const backoffMs = Math.min(
            MAX_RETRY_BACKOFF_MS,
            this.baseRetryBackoffMs * Math.pow(2, Math.max(0, nextAttempts - 1)),
          );
          const nextRetryAtMs = this.nowFn() + backoffMs;

          this.db
            .prepare(
              `UPDATE backup_queue
               SET status = 'failed', attempts = ?, next_retry_at_ms = ?, last_error = ?
               WHERE queue_id = ?`,
            )
            .run(nextAttempts, nextRetryAtMs, msg, item.queueId);

          this.driveReachable = false;
          this.lastError = msg;
          failed += 1;
        }
      }
    } finally {
      this.syncing = false;
      this.emitStatus();
    }

    return { uploaded, failed, skipped };
  }

  async listRemoteDriveBackups(): Promise<RemoteDriveBackupItem[]> {
    if (!this.drive.isConfigured()) return [];
    try {
      const list = await this.drive.listRemoteBackups(this.folderName);
      this.driveReachable = true;
      this.lastError = null;
      this.emitStatus();
      return list;
    } catch (err) {
      this.driveReachable = false;
      this.lastError = err instanceof Error ? err.message : String(err);
      this.emitStatus();
      throw err;
    }
  }

  /**
   * Downloads a snapshot bundle from Google Drive, stages it locally, verifies SHA-256 checksums,
   * and restores it through the exact same pre-restore safety net.
   */
  async restoreFromDrive(params: {
    driveFileId: string;
    mode: 'full' | 'selective';
    includeAssets?: boolean;
    activeDoc?: NotebookDocument | null;
  }): Promise<RestoreResult> {
    const bundle = await this.drive.downloadSnapshotBundle(params.driveFileId, this.folderName);
    const meta = bundle.bundleManifest;

    // Stage downloaded bundle immutably into local backups dir
    const snapDir = this.getSnapshotDir(meta.notebookId, meta.snapshotId);
    const assetsDir = path.join(snapDir, 'assets');
    fs.mkdirSync(assetsDir, { recursive: true });
    atomicWriteFileSync(path.join(snapDir, 'manifest.json'), bundle.manifestJson);
    atomicWriteFileSync(path.join(snapDir, 'document.json'), bundle.documentJson);
    for (const [name, b64] of Object.entries(bundle.assets ?? {})) {
      fs.writeFileSync(path.join(assetsDir, name), Buffer.from(b64, 'base64'));
    }
    atomicWriteFileSync(path.join(snapDir, 'bundle-manifest.json'), JSON.stringify(meta, null, 2));

    this.db
      .prepare(
        `INSERT OR REPLACE INTO backup_snapshots
          (snapshot_id, notebook_id, notebook_title, reason, created_at_ms, revision, schema_version,
           size_bytes, asset_count, bundle_sha256, file_checksums_json, drive_file_id, uploaded_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        meta.snapshotId,
        meta.notebookId,
        meta.notebookTitle,
        meta.reason,
        meta.createdAtMs,
        meta.revision,
        meta.schemaVersion,
        meta.sizeBytes,
        meta.assetCount,
        meta.bundleSha256,
        JSON.stringify(meta.fileChecksums),
        params.driveFileId,
        meta.uploadedAtMs ?? this.nowFn(),
      );

    return this.restoreSnapshot({
      snapshotId: meta.snapshotId,
      mode: params.mode,
      includeAssets: params.includeAssets,
      activeDoc: params.activeDoc,
    });
  }
}
