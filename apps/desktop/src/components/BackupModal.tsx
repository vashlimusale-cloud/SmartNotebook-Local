import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  CloudOff,
  HardDrive,
  History,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import type { BackupRetentionPolicy, BackupStatusInfo } from '@smartnotebook/shared-protocol';
import { getHostHttpOrigin } from '../lib/hostClient';

interface RemoteDriveBackupItem {
  driveFileId: string;
  name: string;
  snapshotId: string | null;
  notebookId: string | null;
  modifiedTime: string | null;
  sizeBytes: number;
}

export interface LastRestoreBanner {
  ok: boolean;
  snapshotId: string;
  mode: 'full' | 'selective';
  preRestoreSnapshotId?: string | null;
  restoredNotebookId?: string | null;
  error?: string | null;
}

interface BackupModalProps {
  open: boolean;
  onClose: () => void;
  status: BackupStatusInfo | null;
  activeNotebookId: string | null;
  lastRestore: LastRestoreBanner | null;
  onClearLastRestore: () => void;
  onRequestRefresh: () => void;
  onCreateSnapshot: (uploadImmediately: boolean) => void;
  onRestoreSnapshot: (snapshotId: string, mode: 'full' | 'selective') => void;
  onPruneSnapshots: () => void;
  onUpdatePolicy: (updates: {
    retention?: Partial<BackupRetentionPolicy>;
    delayHours?: number;
    autoBackupEnabled?: boolean;
  }) => void;
  onDriveSyncNow: (snapshotId?: string) => void;
  onDriveDisconnect: () => void;
}

function formatTime(ts: number | null | undefined): string {
  if (!ts) return 'Never';
  try {
    return new Date(ts).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(ts);
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BackupModal({
  open,
  onClose,
  status,
  activeNotebookId,
  lastRestore,
  onClearLastRestore,
  onRequestRefresh,
  onCreateSnapshot,
  onRestoreSnapshot,
  onPruneSnapshots,
  onUpdatePolicy,
  onDriveSyncNow,
  onDriveDisconnect,
}: BackupModalProps) {
  const [tab, setTab] = useState<'snapshots' | 'policy' | 'drive'>('snapshots');
  const [onlyActiveNb, setOnlyActiveNb] = useState(true);

  // Retention / delay policy form state
  const [maxSnaps, setMaxSnaps] = useState(15);
  const [maxAgeDays, setMaxAgeDays] = useState(30);
  const [keepPinned, setKeepPinned] = useState(true);
  const [delayHours, setDelayHours] = useState(48);
  const [autoBackup, setAutoBackup] = useState(true);

  // Optional Google Drive setup state (localhost-only POST; never sent over LAN WS)
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [refreshToken, setRefreshToken] = useState('');
  const [accountEmail, setAccountEmail] = useState('');
  const [driveBusy, setDriveBusy] = useState(false);
  const [driveMsg, setDriveMsg] = useState<string | null>(null);
  const [remoteItems, setRemoteItems] = useState<RemoteDriveBackupItem[]>([]);

  useEffect(() => {
    if (!open) return;
    onRequestRefresh();
  }, [open, onRequestRefresh]);

  useEffect(() => {
    if (!status) return;
    setMaxSnaps(status.retention.maxSnapshotsPerNotebook);
    setMaxAgeDays(status.retention.maxAgeDays);
    setKeepPinned(status.retention.keepPinnedPreRestore);
    setDelayHours(status.drive.delayHours);
    setAutoBackup(status.drive.autoBackupEnabled);
  }, [status]);

  if (!open) return null;

  const snapshots = (status?.snapshots ?? []).filter(
    (s) => !onlyActiveNb || !activeNotebookId || s.notebookId === activeNotebookId,
  );

  const handleSaveDriveConfig = async () => {
    if (!clientId.trim() || !refreshToken.trim()) {
      setDriveMsg('Client ID and Refresh Token are required.');
      return;
    }
    setDriveBusy(true);
    setDriveMsg(null);
    try {
      const res = await fetch(`${getHostHttpOrigin()}/api/backup/drive/configure`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId: clientId.trim(),
          clientSecret: clientSecret.trim() || undefined,
          refreshToken: refreshToken.trim(),
          accountEmail: accountEmail.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setDriveMsg(data.error ?? 'Failed to save Drive credentials.');
      } else {
        setClientSecret('');
        setRefreshToken('');
        setDriveMsg('Google Drive credentials encrypted & saved locally.');
        onRequestRefresh();
      }
    } catch {
      setDriveMsg('Could not reach local host server.');
    } finally {
      setDriveBusy(false);
    }
  };

  const handleLoadRemoteBackups = async () => {
    setDriveBusy(true);
    setDriveMsg(null);
    try {
      const res = await fetch(`${getHostHttpOrigin()}/api/backup/drive/remote-list`);
      const data = (await res.json()) as {
        ok?: boolean;
        items?: RemoteDriveBackupItem[];
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setDriveMsg(data.error ?? 'Drive is offline or unreachable.');
      } else {
        setRemoteItems(data.items ?? []);
        setDriveMsg(`Loaded ${(data.items ?? []).length} remote backup(s).`);
      }
    } catch {
      setDriveMsg('Offline — cannot reach Google Drive right now.');
    } finally {
      setDriveBusy(false);
    }
  };

  const handleRestoreFromDrive = async (driveFileId: string, mode: 'full' | 'selective') => {
    setDriveBusy(true);
    setDriveMsg(null);
    try {
      const res = await fetch(`${getHostHttpOrigin()}/api/backup/drive/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ driveFileId, mode, includeAssets: true }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; preRestoreSnapshotId?: string };
      if (!res.ok || !data.ok) {
        setDriveMsg(data.error ?? 'Drive restore failed.');
      } else {
        setDriveMsg(
          `Restored from Drive (${mode}). Pre-restore safety snapshot saved: ${data.preRestoreSnapshotId?.slice(0, 18) ?? 'ok'}.`,
        );
        onRequestRefresh();
      }
    } catch {
      setDriveMsg('Drive restore failed while offline.');
    } finally {
      setDriveBusy(false);
    }
  };

  const backendLabel =
    status?.drive.credentialBackend === 'os-dpapi-aes'
      ? 'Windows DPAPI + AES-256-GCM'
      : status?.drive.credentialBackend === 'encrypted-local-vault'
        ? 'Encrypted Local Vault (AES-256-GCM)'
        : 'Not configured';

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card sn-backup-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Backup, Retention & Google Drive Sync"
      >
        <div className="modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <ShieldCheck size={18} />
            <strong>Backup, Retention &amp; Drive Sync</strong>
          </div>
          <button type="button" className="hud-icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {/* Status Summary Strip */}
        <div className="sn-backup-summary-grid">
          <div className="sn-backup-stat">
            <span className="sn-backup-stat-label">Last Local Snapshot</span>
            <strong>{formatTime(status?.lastBackupAtMs)}</strong>
          </div>
          <div className="sn-backup-stat">
            <span className="sn-backup-stat-label">Pending Queue</span>
            <strong>{status?.pendingCount ?? 0}</strong>
          </div>
          <div className="sn-backup-stat">
            <span className="sn-backup-stat-label">Failed / Retrying</span>
            <strong className={(status?.failedCount ?? 0) > 0 ? 'sn-text-danger' : ''}>
              {status?.failedCount ?? 0}
            </strong>
          </div>
          <div className="sn-backup-stat">
            <span className="sn-backup-stat-label">Status</span>
            <strong className={`sn-backup-state sn-state-${status?.state ?? 'idle'}`}>
              {status?.restoring
                ? 'Restoring…'
                : status?.state === 'synced'
                  ? 'Synced'
                  : status?.state === 'pending'
                    ? 'Queued'
                    : status?.state === 'failed'
                      ? 'Failed'
                      : status?.state === 'offline'
                        ? 'Offline'
                        : 'Local Ready'}
            </strong>
          </div>
        </div>

        {status?.lastError && (
          <div className="sn-backup-alert sn-backup-alert-warn">
            <AlertTriangle size={14} />
            <span>{status.lastError}</span>
          </div>
        )}

        {lastRestore && (
          <div
            className={`sn-backup-alert ${lastRestore.ok ? 'sn-backup-alert-ok' : 'sn-backup-alert-warn'}`}
          >
            {lastRestore.ok ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
            <span style={{ flex: 1 }}>
              {lastRestore.ok
                ? `Restore (${lastRestore.mode}) succeeded. Automatic pre-restore safety snapshot saved.`
                : `Restore blocked: ${lastRestore.error ?? 'Unknown error'}`}
            </span>
            {lastRestore.ok && lastRestore.preRestoreSnapshotId && (
              <button
                type="button"
                className="pill-btn"
                onClick={() => onRestoreSnapshot(lastRestore.preRestoreSnapshotId!, 'full')}
              >
                <RotateCcw size={13} /> Rollback
              </button>
            )}
            <button type="button" className="hud-icon-btn" onClick={onClearLastRestore}>
              <X size={13} />
            </button>
          </div>
        )}

        {/* Quick Action Bar */}
        <div className="sn-backup-actions">
          <button
            type="button"
            className="pill-btn primary"
            disabled={status?.restoring}
            onClick={() => onCreateSnapshot(false)}
          >
            <HardDrive size={14} /> Snapshot Now
          </button>
          <button
            type="button"
            className="pill-btn"
            disabled={!status?.drive.configured || status?.restoring}
            onClick={() => onDriveSyncNow()}
            title={
              status?.drive.configured
                ? 'Flush queued snapshots to Google Drive immediately'
                : 'Configure Google Drive first'
            }
          >
            <UploadCloud size={14} /> Sync Drive Now
          </button>
          <button
            type="button"
            className="pill-btn"
            disabled={status?.restoring}
            onClick={onPruneSnapshots}
          >
            <Trash2 size={14} /> Prune Old
          </button>
          <button type="button" className="pill-btn" onClick={onRequestRefresh}>
            <RefreshCw size={14} />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="drawer-seg" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className={tab === 'snapshots' ? 'active' : ''}
            onClick={() => setTab('snapshots')}
          >
            <History size={13} /> Snapshots ({status?.snapshots.length ?? 0})
          </button>
          <button
            type="button"
            className={tab === 'policy' ? 'active' : ''}
            onClick={() => setTab('policy')}
          >
            Retention &amp; Delay
          </button>
          <button
            type="button"
            className={tab === 'drive' ? 'active' : ''}
            onClick={() => setTab('drive')}
          >
            {status?.drive.configured ? <Cloud size={13} /> : <CloudOff size={13} />} Google Drive
          </button>
        </div>

        {/* TAB 1: Immutable Local Snapshots */}
        {tab === 'snapshots' && (
          <div className="sn-backup-panel">
            <label className="sn-backup-checkbox">
              <input
                type="checkbox"
                checked={onlyActiveNb}
                onChange={(e) => setOnlyActiveNb(e.target.checked)}
              />
              <span>Show only active notebook snapshots</span>
            </label>

            {snapshots.length === 0 ? (
              <p className="muted-sm" style={{ marginTop: 10 }}>
                No immutable snapshots yet. Click <strong>Snapshot Now</strong> to capture a
                SHA-256 verified backup bundle.
              </p>
            ) : (
              <ul className="sn-backup-list">
                {snapshots.map((snap) => (
                  <li key={snap.snapshotId} className="sn-backup-item">
                    <div className="sn-backup-item-main">
                      <div className="sn-backup-item-title">
                        <strong>{snap.notebookTitle}</strong>
                        <span className={`sn-reason-badge sn-reason-${snap.reason}`}>
                          {snap.reason}
                        </span>
                        {snap.driveFileId && (
                          <span className="sn-reason-badge sn-reason-synced">Drive</span>
                        )}
                      </div>
                      <div className="sn-backup-item-meta">
                        {formatTime(snap.createdAtMs)} · rev {snap.revision} ·{' '}
                        {formatBytes(snap.sizeBytes)} · {snap.assetCount} asset(s) · sha256:
                        <code>{snap.bundleSha256.slice(0, 10)}</code>
                      </div>
                    </div>
                    <div className="sn-backup-item-btns">
                      <button
                        type="button"
                        className="pill-btn"
                        disabled={status?.restoring}
                        title="Restore as a separate notebook copy without overwriting current work"
                        onClick={() => onRestoreSnapshot(snap.snapshotId, 'selective')}
                      >
                        Copy
                      </button>
                      <button
                        type="button"
                        className="pill-btn primary"
                        disabled={status?.restoring}
                        title="Automatically creates a pre-restore safety snapshot before restoring"
                        onClick={() => onRestoreSnapshot(snap.snapshotId, 'full')}
                      >
                        <RotateCcw size={12} /> Restore
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* TAB 2: Retention & Delayed Sync Policy */}
        {tab === 'policy' && (
          <div className="sn-backup-panel sn-backup-form">
            <label>
              <span>Max snapshots kept per notebook</span>
              <input
                type="number"
                min={1}
                max={200}
                value={maxSnaps}
                onChange={(e) => setMaxSnaps(Number(e.target.value) || 1)}
              />
            </label>
            <label>
              <span>Retention window (days)</span>
              <input
                type="number"
                min={1}
                max={3650}
                value={maxAgeDays}
                onChange={(e) => setMaxAgeDays(Number(e.target.value) || 1)}
              />
            </label>
            <label>
              <span>Google Drive delayed upload window (hours, default 48h = 2 days)</span>
              <input
                type="number"
                min={0}
                max={720}
                value={delayHours}
                onChange={(e) => setDelayHours(Math.max(0, Number(e.target.value) || 0))}
              />
            </label>
            <label className="sn-backup-checkbox">
              <input
                type="checkbox"
                checked={keepPinned}
                onChange={(e) => setKeepPinned(e.target.checked)}
              />
              <span>Always preserve pre-restore &amp; pre-migration safety snapshots</span>
            </label>
            <label className="sn-backup-checkbox">
              <input
                type="checkbox"
                checked={autoBackup}
                onChange={(e) => setAutoBackup(e.target.checked)}
              />
              <span>Automatically queue new checkpoints for delayed Drive upload</span>
            </label>
            <button
              type="button"
              className="pill-btn primary"
              onClick={() =>
                onUpdatePolicy({
                  retention: {
                    maxSnapshotsPerNotebook: maxSnaps,
                    maxAgeDays,
                    keepPinnedPreRestore: keepPinned,
                  },
                  delayHours,
                  autoBackupEnabled: autoBackup,
                })
              }
            >
              Save Policy
            </button>
          </div>
        )}

        {/* TAB 3: Optional Google Drive Connector */}
        {tab === 'drive' && (
          <div className="sn-backup-panel sn-backup-form">
            <div className="sn-backup-vault-note">
              <ShieldCheck size={14} />
              <span>
                <strong>Local-first &amp; Encrypted:</strong> Google Drive is optional. OAuth
                tokens are stored via <strong>{backendLabel}</strong> and never written in plain
                text or shared over LAN.
              </span>
            </div>

            {status?.drive.configured ? (
              <div className="sn-backup-drive-connected">
                <div>
                  <strong>Connected{status.drive.accountEmail ? `: ${status.drive.accountEmail}` : ''}</strong>
                  <div className="muted-sm">
                    Folder: {status.drive.folderName} · Last Drive sync:{' '}
                    {formatTime(status.lastDriveSyncAtMs)}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="pill-btn"
                    disabled={driveBusy}
                    onClick={handleLoadRemoteBackups}
                  >
                    List Drive Backups
                  </button>
                  <button
                    type="button"
                    className="pill-btn"
                    disabled={driveBusy}
                    onClick={onDriveDisconnect}
                  >
                    Disconnect
                  </button>
                </div>
              </div>
            ) : (
              <>
                <label>
                  <span>Google OAuth Client ID</span>
                  <input
                    type="text"
                    placeholder="xxxx.apps.googleusercontent.com"
                    value={clientId}
                    onChange={(e) => setClientId(e.target.value)}
                  />
                </label>
                <label>
                  <span>OAuth Client Secret (optional for PKCE)</span>
                  <input
                    type="password"
                    placeholder="Optional"
                    value={clientSecret}
                    onChange={(e) => setClientSecret(e.target.value)}
                  />
                </label>
                <label>
                  <span>OAuth Refresh Token</span>
                  <input
                    type="password"
                    placeholder="1//..."
                    value={refreshToken}
                    onChange={(e) => setRefreshToken(e.target.value)}
                  />
                </label>
                <label>
                  <span>Account Email (display label, optional)</span>
                  <input
                    type="email"
                    placeholder="you@gmail.com"
                    value={accountEmail}
                    onChange={(e) => setAccountEmail(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="pill-btn primary"
                  disabled={driveBusy}
                  onClick={handleSaveDriveConfig}
                >
                  Save Encrypted Drive Credentials
                </button>
              </>
            )}

            {driveMsg && <p className="muted-sm">{driveMsg}</p>}

            {remoteItems.length > 0 && (
              <ul className="sn-backup-list" style={{ marginTop: 8 }}>
                {remoteItems.map((item) => (
                  <li key={item.driveFileId} className="sn-backup-item">
                    <div className="sn-backup-item-main">
                      <strong>{item.name}</strong>
                      <div className="sn-backup-item-meta">
                        {item.modifiedTime ? new Date(item.modifiedTime).toLocaleString() : '—'} ·{' '}
                        {formatBytes(item.sizeBytes)}
                      </div>
                    </div>
                    <div className="sn-backup-item-btns">
                      <button
                        type="button"
                        className="pill-btn"
                        disabled={driveBusy}
                        onClick={() => handleRestoreFromDrive(item.driveFileId, 'selective')}
                      >
                        Copy
                      </button>
                      <button
                        type="button"
                        className="pill-btn primary"
                        disabled={driveBusy}
                        onClick={() => handleRestoreFromDrive(item.driveFileId, 'full')}
                      >
                        Restore
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
