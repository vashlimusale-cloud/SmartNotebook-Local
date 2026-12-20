import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CredentialBackend } from '@smartnotebook/shared-protocol';
import { atomicWriteFileSync } from './atomicFs.js';

export interface DriveOAuthCredentials {
  clientId: string;
  clientSecret?: string;
  refreshToken: string;
  accessToken?: string;
  expiresAtMs?: number;
  accountEmail?: string | null;
  folderId?: string | null;
  updatedAtMs: number;
}

export interface RedactedCredentialSummary {
  configured: boolean;
  accountEmail: string | null;
  credentialBackend: CredentialBackend;
}

interface EncryptedVaultFile {
  version: 1;
  backend: 'os-dpapi-aes' | 'encrypted-local-vault';
  saltB64: string;
  ivB64: string;
  tagB64: string;
  ciphertextB64: string;
  /** On Windows DPAPI mode, the 32-byte AES key is itself protected by Windows DPAPI (CurrentUser). */
  dpapiProtectedKeyB64?: string;
}

/**
 * Secure local credential vault for optional Google Drive OAuth tokens.
 *
 * Security design:
 * - Tokens are NEVER written in plain text to disk, logs, or WebSocket broadcasts.
 * - On Windows (`win32`), uses Windows DPAPI (`DataProtectionScope.CurrentUser`) to protect
 *   a random 256-bit AES-GCM vault key, encrypting the credential payload with AES-256-GCM.
 * - On non-Windows or headless/test environments where DPAPI is unavailable, falls back to
 *   AES-256-GCM with an `scryptSync`-derived key bound to the local machine & user profile
 *   and strict `0600` file permissions.
 */
export class CredentialVault {
  private readonly vaultPath: string;
  private readonly allowOsDpapi: boolean;

  constructor(dataDir: string, options?: { allowOsDpapi?: boolean }) {
    this.vaultPath = path.join(dataDir, 'credentials.vault.enc');
    this.allowOsDpapi = options?.allowOsDpapi ?? process.platform === 'win32';
  }

  getVaultPath(): string {
    return this.vaultPath;
  }

  hasCredentials(): boolean {
    return fs.existsSync(this.vaultPath);
  }

  private deriveLocalKey(salt: Buffer): Buffer {
    const userInfo = (() => {
      try {
        return os.userInfo().username;
      } catch {
        return 'local-user';
      }
    })();
    const material = [
      'SmartNotebook-Local-CredentialVault-v1',
      os.hostname(),
      userInfo,
      os.homedir(),
      path.dirname(this.vaultPath),
    ].join('|');
    return crypto.scryptSync(material, salt, 32);
  }

  private protectWithDpapi(rawKey: Buffer): string | null {
    if (!this.allowOsDpapi || process.platform !== 'win32') return null;
    try {
      const b64 = rawKey.toString('base64');
      const script = [
        'Add-Type -AssemblyName System.Security;',
        `$bytes = [Convert]::FromBase64String('${b64}');`,
        '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
        '[Convert]::ToBase64String($enc)',
      ].join(' ');
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      }).trim();
      return out || null;
    } catch {
      return null;
    }
  }

  private unprotectWithDpapi(protectedB64: string): Buffer | null {
    if (!this.allowOsDpapi || process.platform !== 'win32') return null;
    try {
      const script = [
        'Add-Type -AssemblyName System.Security;',
        `$bytes = [Convert]::FromBase64String('${protectedB64}');`,
        '$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser);',
        '[Convert]::ToBase64String($dec)',
      ].join(' ');
      const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
      }).trim();
      return out ? Buffer.from(out, 'base64') : null;
    } catch {
      return null;
    }
  }

  saveCredentials(creds: DriveOAuthCredentials): CredentialBackend {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(12);
    const plaintext = Buffer.from(JSON.stringify(creds), 'utf8');

    let key: Buffer;
    let backend: 'os-dpapi-aes' | 'encrypted-local-vault' = 'encrypted-local-vault';
    let dpapiProtectedKeyB64: string | undefined;

    const randomKey = crypto.randomBytes(32);
    const dpapiWrapped = this.protectWithDpapi(randomKey);
    if (dpapiWrapped) {
      key = randomKey;
      backend = 'os-dpapi-aes';
      dpapiProtectedKeyB64 = dpapiWrapped;
    } else {
      key = this.deriveLocalKey(salt);
      backend = 'encrypted-local-vault';
    }

    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const tag = cipher.getAuthTag();

    const payload: EncryptedVaultFile = {
      version: 1,
      backend,
      saltB64: salt.toString('base64'),
      ivB64: iv.toString('base64'),
      tagB64: tag.toString('base64'),
      ciphertextB64: ciphertext.toString('base64'),
      ...(dpapiProtectedKeyB64 ? { dpapiProtectedKeyB64 } : {}),
    };

    atomicWriteFileSync(this.vaultPath, JSON.stringify(payload, null, 2));
    try {
      fs.chmodSync(this.vaultPath, 0o600);
    } catch {
      // Windows NTFS ignores POSIX chmod; DPAPI/user ACL handles protection.
    }
    return backend;
  }

  loadCredentials(): { credentials: DriveOAuthCredentials; backend: CredentialBackend } | null {
    if (!fs.existsSync(this.vaultPath)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(this.vaultPath, 'utf8')) as EncryptedVaultFile;
      if (raw.version !== 1 || !raw.ciphertextB64 || !raw.ivB64 || !raw.tagB64) {
        return null;
      }

      const salt = Buffer.from(raw.saltB64, 'base64');
      const iv = Buffer.from(raw.ivB64, 'base64');
      const tag = Buffer.from(raw.tagB64, 'base64');
      const ciphertext = Buffer.from(raw.ciphertextB64, 'base64');

      let key: Buffer | null = null;
      if (raw.backend === 'os-dpapi-aes' && raw.dpapiProtectedKeyB64) {
        key = this.unprotectWithDpapi(raw.dpapiProtectedKeyB64);
      } else {
        key = this.deriveLocalKey(salt);
      }
      if (!key || key.length !== 32) return null;

      const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      const credentials = JSON.parse(plaintext) as DriveOAuthCredentials;
      if (!credentials.refreshToken || !credentials.clientId) return null;
      return { credentials, backend: raw.backend };
    } catch {
      return null;
    }
  }

  clearCredentials(): void {
    try {
      if (fs.existsSync(this.vaultPath)) {
        fs.unlinkSync(this.vaultPath);
      }
    } catch {
      // ignore
    }
  }

  getRedactedSummary(): RedactedCredentialSummary {
    const loaded = this.loadCredentials();
    if (!loaded) {
      return {
        configured: false,
        accountEmail: null,
        credentialBackend: 'none',
      };
    }
    return {
      configured: true,
      accountEmail: loaded.credentials.accountEmail ?? null,
      credentialBackend: loaded.backend,
    };
  }
}
