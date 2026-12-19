import crypto from 'node:crypto';

export interface ActivePairingToken {
  token: string;
  createdAtMs: number;
  expiresAtMs: number;
  used: boolean;
}

export interface SessionRecord {
  sessionToken: string;
  role: 'desktop' | 'phone';
  deviceLabel: string;
  createdAtMs: number;
}

export type TokenRedeemResult =
  | { ok: true; sessionToken: string }
  | { ok: false; code: 'TOKEN_INVALID' | 'TOKEN_EXPIRED'; message: string };

/**
 * Manages short-lived, single-use QR pairing tokens and persistent
 * per-device session tokens so paired phones can reconnect automatically
 * over spotty Wi-Fi without rescanning a QR code.
 */
export class PairingManager {
  private readonly ttlMs: number;
  private activeToken: ActivePairingToken;
  private readonly sessions = new Map<string, SessionRecord>();

  constructor(ttlMs = 120_000, nowMs = Date.now()) {
    this.ttlMs = ttlMs;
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

  redeemPairingToken(
    token: string,
    role: 'desktop' | 'phone',
    deviceLabel: string,
    nowMs = Date.now(),
  ): TokenRedeemResult {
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
    // Rotate immediately so a second device gets its own fresh one-time token.
    this.activeToken = this.generateToken(nowMs);

    const sessionToken = this.issueSession(role, deviceLabel, nowMs);
    return { ok: true, sessionToken };
  }

  issueSession(role: 'desktop' | 'phone', deviceLabel: string, nowMs = Date.now()): string {
    const sessionToken = crypto.randomBytes(18).toString('base64url');
    this.sessions.set(sessionToken, {
      sessionToken,
      role,
      deviceLabel,
      createdAtMs: nowMs,
    });
    return sessionToken;
  }

  validateSessionToken(
    sessionToken: string | undefined,
    expectedRole: 'desktop' | 'phone',
  ): SessionRecord | null {
    if (!sessionToken) return null;
    const rec = this.sessions.get(sessionToken);
    if (!rec) return null;
    if (rec.role !== expectedRole) return null;
    return rec;
  }
}
