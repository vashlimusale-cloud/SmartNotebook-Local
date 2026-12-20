import type { BackupSnapshotMeta } from '@smartnotebook/shared-protocol';
import type { CredentialVault, DriveOAuthCredentials } from './credentialVault.js';

export interface SerializedBackupBundle {
  bundleManifest: BackupSnapshotMeta;
  manifestJson: string;
  documentJson: string;
  assets: Record<string, string>; // filename -> base64 content
}

export interface RemoteDriveBackupItem {
  driveFileId: string;
  name: string;
  snapshotId: string | null;
  notebookId: string | null;
  modifiedTime: string | null;
  sizeBytes: number;
}

export interface DriveTransport {
  refreshAccessToken(creds: DriveOAuthCredentials): Promise<{ accessToken: string; expiresInSec: number }>;
  ensureBackupFolder(accessToken: string, folderName: string): Promise<string>;
  uploadBundle(
    accessToken: string,
    folderId: string,
    fileName: string,
    bundleJson: string,
    appProperties: Record<string, string>,
  ): Promise<{ driveFileId: string }>;
  listBackups(accessToken: string, folderId: string): Promise<RemoteDriveBackupItem[]>;
  downloadBundle(accessToken: string, driveFileId: string): Promise<string>;
}

/**
 * Real Google Drive v3 REST API transport using Node 22 native fetch.
 * Zero extra npm dependencies; stays 100% inert when offline or unconfigured.
 */
export class GoogleDriveHttpTransport implements DriveTransport {
  async refreshAccessToken(
    creds: DriveOAuthCredentials,
  ): Promise<{ accessToken: string; expiresInSec: number }> {
    const body = new URLSearchParams({
      client_id: creds.clientId,
      refresh_token: creds.refreshToken,
      grant_type: 'refresh_token',
    });
    if (creds.clientSecret) {
      body.set('client_secret', creds.clientSecret);
    }
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`Google OAuth token refresh failed (${res.status}): ${detail.slice(0, 140)}`);
    }
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token) {
      throw new Error('Google OAuth response missing access_token');
    }
    return {
      accessToken: data.access_token,
      expiresInSec: typeof data.expires_in === 'number' ? data.expires_in : 3600,
    };
  }

  async ensureBackupFolder(accessToken: string, folderName: string): Promise<string> {
    const escaped = folderName.replace(/'/g, "\\'");
    const q = encodeURIComponent(
      `mimeType='application/vnd.google-apps.folder' and name='${escaped}' and trashed=false`,
    );
    const searchRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    if (!searchRes.ok) {
      throw new Error(`Drive folder lookup failed (${searchRes.status})`);
    }
    const found = (await searchRes.json()) as { files?: Array<{ id: string; name: string }> };
    if (found.files && found.files.length > 0) {
      return found.files[0].id;
    }

    const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: folderName,
        mimeType: 'application/vnd.google-apps.folder',
      }),
    });
    if (!createRes.ok) {
      throw new Error(`Drive folder creation failed (${createRes.status})`);
    }
    const created = (await createRes.json()) as { id?: string };
    if (!created.id) throw new Error('Drive folder creation returned no id');
    return created.id;
  }

  async uploadBundle(
    accessToken: string,
    folderId: string,
    fileName: string,
    bundleJson: string,
    appProperties: Record<string, string>,
  ): Promise<{ driveFileId: string }> {
    const boundary = `sn_backup_${Date.now().toString(36)}`;
    const metadata = JSON.stringify({
      name: fileName,
      parents: [folderId],
      mimeType: 'application/json',
      appProperties,
    });
    const multipartBody = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      metadata,
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      bundleJson,
      `--${boundary}--`,
      '',
    ].join('\r\n');

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
        },
        body: multipartBody,
      },
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Drive upload failed (${res.status}): ${text.slice(0, 140)}`);
    }
    const data = (await res.json()) as { id?: string };
    if (!data.id) throw new Error('Drive upload returned no file id');
    return { driveFileId: data.id };
  }

  async listBackups(accessToken: string, folderId: string): Promise<RemoteDriveBackupItem[]> {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime desc&fields=files(id,name,modifiedTime,size,appProperties)`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    if (!res.ok) {
      throw new Error(`Drive list failed (${res.status})`);
    }
    const data = (await res.json()) as {
      files?: Array<{
        id: string;
        name: string;
        modifiedTime?: string;
        size?: string;
        appProperties?: Record<string, string>;
      }>;
    };
    return (data.files ?? []).map((f) => ({
      driveFileId: f.id,
      name: f.name,
      snapshotId: f.appProperties?.snapshotId ?? null,
      notebookId: f.appProperties?.notebookId ?? null,
      modifiedTime: f.modifiedTime ?? null,
      sizeBytes: Number(f.size ?? 0) || 0,
    }));
  }

  async downloadBundle(accessToken: string, driveFileId: string): Promise<string> {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`,
      {
        headers: { Authorization: `Bearer ${accessToken}` },
      },
    );
    if (!res.ok) {
      throw new Error(`Drive download failed (${res.status})`);
    }
    return res.text();
  }
}

export class DriveBackupConnector {
  private readonly vault: CredentialVault;
  private readonly transport: DriveTransport;

  constructor(vault: CredentialVault, transport?: DriveTransport) {
    this.vault = vault;
    this.transport = transport ?? new GoogleDriveHttpTransport();
  }

  isConfigured(): boolean {
    return this.vault.getRedactedSummary().configured;
  }

  private async getValidAccessToken(folderName: string): Promise<{
    accessToken: string;
    folderId: string;
  }> {
    const loaded = this.vault.loadCredentials();
    if (!loaded) {
      throw new Error('Google Drive is not configured');
    }
    const creds = { ...loaded.credentials };
    const now = Date.now();
    let changed = false;

    if (!creds.accessToken || !creds.expiresAtMs || creds.expiresAtMs - now < 60_000) {
      const refreshed = await this.transport.refreshAccessToken(creds);
      creds.accessToken = refreshed.accessToken;
      creds.expiresAtMs = now + refreshed.expiresInSec * 1000;
      creds.updatedAtMs = now;
      changed = true;
    }

    if (!creds.folderId) {
      creds.folderId = await this.transport.ensureBackupFolder(creds.accessToken, folderName);
      creds.updatedAtMs = now;
      changed = true;
    }

    if (changed) {
      this.vault.saveCredentials(creds);
    }

    return {
      accessToken: creds.accessToken,
      folderId: creds.folderId,
    };
  }

  async uploadSnapshotBundle(
    bundle: SerializedBackupBundle,
    folderName: string,
  ): Promise<{ driveFileId: string }> {
    const { accessToken, folderId } = await this.getValidAccessToken(folderName);
    const fileName = `smartnotebook-${bundle.bundleManifest.notebookId}-${bundle.bundleManifest.snapshotId}.snbackup.json`;
    const bundleJson = JSON.stringify(bundle);
    return this.transport.uploadBundle(accessToken, folderId, fileName, bundleJson, {
      snapshotId: bundle.bundleManifest.snapshotId,
      notebookId: bundle.bundleManifest.notebookId,
      bundleSha256: bundle.bundleManifest.bundleSha256,
    });
  }

  async listRemoteBackups(folderName: string): Promise<RemoteDriveBackupItem[]> {
    const { accessToken, folderId } = await this.getValidAccessToken(folderName);
    return this.transport.listBackups(accessToken, folderId);
  }

  async downloadSnapshotBundle(
    driveFileId: string,
    folderName: string,
  ): Promise<SerializedBackupBundle> {
    const { accessToken } = await this.getValidAccessToken(folderName);
    const raw = await this.transport.downloadBundle(accessToken, driveFileId);
    const parsed = JSON.parse(raw) as SerializedBackupBundle;
    if (!parsed?.bundleManifest?.snapshotId || !parsed.manifestJson || !parsed.documentJson) {
      throw new Error('Downloaded Drive backup bundle is malformed');
    }
    return parsed;
  }
}
