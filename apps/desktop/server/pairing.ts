import crypto from 'node:crypto';
import type { ClientRole, PairingRequestInfo } from '@smartnotebook/shared-protocol';
import type { NotebookStorage, StoredDeviceRecord } from './storage.js';

export interface ActivePairingToken {
  token: string;
  createdAtMs: number;
  expiresAtMs: number;
  used: boolean;
}

export interface SessionRecord {
  sessionToken: string;
  deviceId: string;
  role: ClientRole;
  deviceLabel: string;
  remembered: boolean;
  createdAtMs: number;
}

export type TokenRedeemResult =
  | { ok: true; sessionToken: string }
  | { ok: false; code: 'TOKEN_INVALID' | 'TOKEN_EXPIRED'; message: string };

export interface PendingApproval extends PairingRequestInfo {
  role: ClientRole;
}

export type PhoneHandshakeResult =
  | {
      outcome: 'authenticated';
      session: SessionRecord;
      deviceLabel: string;
      via: 'session-token' | 'remembered-device';
    }
  | {
      outcome: 'pending-approval';
      request: PendingApproval;
    }
  | {
      outcome: 'error';
      code: 'UNAUTHORIZED' | 'TOKEN_INVALID' | 'TOKEN_EXPIRED';
      message: string;
    };

/**
 * Manages short-lived, single-use QR pairing tokens, explicit desktop pairing
 * approvals, and SQLite-persisted remembered device session tokens.
 */
export class PairingManager {
  private readonly ttlMs: number;
  private activeToken: ActivePairingToken;
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly storage?: NotebookStorage;

  constructor(ttlMs = 120_000, nowMs = Date.now(), storage?: NotebookStorage) {
    this.ttlMs = ttlMs;
    this.storage = storage;
    this.activeToken = this.generateToken(nowMs);
  }

  private generateToken(nowMs: number): ActivePairingToken {
    return {
      token: crypto.randomBytes(12).toString('base64url'),
      createdAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs,
      used: false,
    };
  }

  getActiveToken(nowMs = Date.now()): ActivePairingToken {
    if (this.activeToken.used || nowMs >= this.activeToken.expiresAtMs) {
      this.activeToken = this.generateToken(nowMs);
    }
    return this.activeToken;
  }

  regenerate(nowMs = Date.now()): ActivePairingToken {
    this.activeToken = this.generateToken(nowMs);
    return this.activeToken;
  }

  /**
   * Authoritative phone handshake precedence:
   * 1. Valid persisted `sessionToken` -> immediate reconnect (even if a stale QR `?token=` is in URL).
   * 2. Remembered `deviceId` in SQLite -> immediate reconnect (survives browser restart & Desktop-site toggle).
   * 3. Valid one-time `pairingToken` -> pending explicit laptop approval.
   * 4. Otherwise -> UNAUTHORIZED / TOKEN_INVALID / TOKEN_EXPIRED.
   */
  authenticatePhoneHandshake(params: {
    sessionToken?: string;
    deviceId: string;
    pairingToken?: string;
    deviceLabel: string;
    remoteIp: string;
    nowMs?: number;
  }): PhoneHandshakeResult {
    const existingToken = this.validateSessionToken(params.sessionToken, 'phone');
    if (existingToken) {
      return {
        outcome: 'authenticated',
        session: existingToken,
        deviceLabel: params.deviceLabel || existingToken.deviceLabel,
        via: 'session-token',
      };
    }

    const remembered = this.findRememberedDevice(params.deviceId, 'phone');
    if (remembered) {
      return {
        outcome: 'authenticated',
        session: remembered,
        deviceLabel: params.deviceLabel || remembered.deviceLabel,
        via: 'remembered-device',
      };
    }

    if (!params.pairingToken) {
      return {
        outcome: 'error',
        code: 'UNAUTHORIZED',
        message: 'Missing pairing token. Scan the QR code shown on the laptop.',
      };
    }

    const check = this.consumePairingTokenForApproval(
      params.pairingToken,
      'phone',
      params.deviceId,
      params.deviceLabel,
      params.remoteIp,
      params.nowMs,
    );
    if (!check.ok) {
      return {
        outcome: 'error',
        code: check.code,
        message: check.message,
      };
    }

    return {
      outcome: 'pending-approval',
      request: check.request,
    };
  }

  /**
   * Validates and consumes a one-time pairing token without immediately granting access
   * (used before explicit laptop Approve/Reject prompt).
   */
  consumePairingTokenForApproval(
    token: string,
    role: ClientRole,
    deviceId: string,
    deviceLabel: string,
    remoteIp: string,
    nowMs = Date.now(),
  ): { ok: true; request: PendingApproval } | { ok: false; code: 'TOKEN_INVALID' | 'TOKEN_EXPIRED'; message: string } {
    if (token !== this.activeToken.token || this.activeToken.used) {
      return {
        ok: false,
        code: 'TOKEN_INVALID',
        message: 'Pairing token is invalid or already used. Scan the latest QR code on the laptop.',
      };
    }

    if (nowMs >= this.activeToken.expiresAtMs) {
      this.activeToken = this.generateToken(nowMs);
      return {
        ok: false,
        code: 'TOKEN_EXPIRED',
        message: 'Pairing token expired. Scan the refreshed QR code on the laptop.',
      };
    }

    this.activeToken.used = true;
    this.activeToken = this.generateToken(nowMs);

    const request: PendingApproval = {
      requestId: `req-${crypto.randomBytes(6).toString('hex')}`,
      deviceId,
      deviceLabel,
      role,
      remoteIp,
      requestedAtMs: nowMs,
    };
    this.pendingApprovals.set(request.requestId, request);
    return { ok: true, request };
  }

  resolveApproval(requestId: string): PendingApproval | null {
    const req = this.pendingApprovals.get(requestId) ?? null;
    if (req) this.pendingApprovals.delete(requestId);
    return req;
  }

  listPendingApprovals(): PairingRequestInfo[] {
    return Array.from(this.pendingApprovals.values()).map(
      ({ requestId, deviceId, deviceLabel, remoteIp, requestedAtMs }) => ({
        requestId,
        deviceId,
        deviceLabel,
        remoteIp,
        requestedAtMs,
      }),
    );
  }

  redeemPairingToken(
    token: string,
    role: ClientRole,
    deviceLabel: string,
    nowMs = Date.now(),
  ): TokenRedeemResult {
    const res = this.consumePairingTokenForApproval(
      token,
      role,
      `dev-${crypto.randomBytes(6).toString('hex')}`,
      deviceLabel,
      'local',
      nowMs,
    );
    if (!res.ok) return res;
    this.resolveApproval(res.request.requestId);
    const sessionToken = this.issueSession(role, res.request.deviceId, deviceLabel, false, nowMs);
    return { ok: true, sessionToken };
  }

  issueSession(
    role: ClientRole,
    deviceId: string,
    deviceLabel: string,
    remembered = false,
    nowMs = Date.now(),
  ): string {
    const sessionToken = crypto.randomBytes(18).toString('base64url');
    const rec: SessionRecord = {
      sessionToken,
      deviceId,
      role,
      deviceLabel,
      remembered,
      createdAtMs: nowMs,
    };
    this.sessions.set(sessionToken, rec);

    if (this.storage) {
      const stored: StoredDeviceRecord = {
        sessionToken,
        deviceId,
        deviceLabel,
        role,
        remembered,
        createdAtMs: nowMs,
        lastSeenAtMs: nowMs,
      };
      this.storage.savePairedDevice(stored);
    }
    return sessionToken;
  }

  validateSessionToken(
    sessionToken: string | undefined,
    expectedRole: ClientRole,
  ): SessionRecord | null {
    if (!sessionToken) return null;
    const mem = this.sessions.get(sessionToken);
    if (mem && mem.role === expectedRole) return mem;

    if (this.storage) {
      const stored = this.storage.findDeviceByToken(sessionToken, expectedRole);
      if (stored) {
        const rec: SessionRecord = {
          sessionToken: stored.sessionToken,
          deviceId: stored.deviceId,
          role: stored.role,
          deviceLabel: stored.deviceLabel,
          remembered: stored.remembered,
          createdAtMs: stored.createdAtMs,
        };
        this.sessions.set(sessionToken, rec);
        return rec;
      }
    }
    return null;
  }

  findRememberedDevice(deviceId: string | undefined, expectedRole: ClientRole): SessionRecord | null {
    if (!deviceId) return null;
    if (this.storage) {
      const stored = this.storage.findRememberedDeviceById(deviceId, expectedRole);
      if (!stored) return null;
      const rec: SessionRecord = {
        sessionToken: stored.sessionToken,
        deviceId: stored.deviceId,
        role: stored.role,
        deviceLabel: stored.deviceLabel,
        remembered: true,
        createdAtMs: stored.createdAtMs,
      };
      this.sessions.set(rec.sessionToken, rec);
      return rec;
    }
    for (const rec of this.sessions.values()) {
      if (rec.deviceId === deviceId && rec.role === expectedRole && rec.remembered) {
        return rec;
      }
    }
    return null;
  }

  listTrustedDevices(role: ClientRole = 'phone'): Array<{
    deviceId: string;
    deviceLabel: string;
    remembered: boolean;
    lastSeenAtMs: number;
  }> {
    if (this.storage) {
      return this.storage.listTrustedDevices(role).map((d) => ({
        deviceId: d.deviceId,
        deviceLabel: d.deviceLabel,
        remembered: d.remembered,
        lastSeenAtMs: d.lastSeenAtMs,
      }));
    }
    return Array.from(this.sessions.values())
      .filter((s) => s.role === role && s.remembered)
      .map((s) => ({
        deviceId: s.deviceId,
        deviceLabel: s.deviceLabel,
        remembered: s.remembered,
        lastSeenAtMs: s.createdAtMs,
      }));
  }

  revokeDevice(deviceId: string): boolean {
    let removed = false;
    for (const [token, rec] of this.sessions.entries()) {
      if (rec.deviceId === deviceId) {
        this.sessions.delete(token);
        removed = true;
      }
    }
    if (this.storage) {
      const count = this.storage.revokeDevice(deviceId);
      if (count > 0) removed = true;
    }
    return removed;
  }
}
