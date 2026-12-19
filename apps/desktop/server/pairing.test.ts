import { describe, expect, it } from 'vitest';
import { isLoopbackAddress } from './network.js';
import { PairingManager } from './pairing.js';

describe('PairingManager', () => {
  it('redeems a one-time pairing token exactly once and rotates immediately', () => {
    const pm = new PairingManager(60_000);
    const firstToken = pm.getActiveToken(1_000).token;

    const ok = pm.redeemPairingToken(firstToken, 'phone', 'Pixel 9', 2_000);
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;

    // Reusing the same pairing token MUST fail
    const reused = pm.redeemPairingToken(firstToken, 'phone', 'Other Phone', 3_000);
    expect(reused.ok).toBe(false);

    // Next token is fresh
    const secondToken = pm.getActiveToken(3_000).token;
    expect(secondToken).not.toBe(firstToken);

    // Session token issued earlier validates for reconnects
    expect(pm.validateSessionToken(ok.sessionToken, 'phone')?.deviceLabel).toBe('Pixel 9');
    expect(pm.validateSessionToken(ok.sessionToken, 'desktop')).toBeNull();
  });

  it('rejects expired pairing tokens and auto-regenerates', () => {
    const t0 = 10_000;
    const pm = new PairingManager(5_000, t0);
    const token = pm.getActiveToken(t0).token;

    const expired = pm.redeemPairingToken(token, 'phone', 'Galaxy', t0 + 6_000);
    expect(expired.ok).toBe(false);
    if (expired.ok) return;
    expect(expired.code).toBe('TOKEN_EXPIRED');

    const refreshed = pm.getActiveToken(t0 + 6_000).token;
    expect(refreshed).not.toBe(token);
  });

  it('recognizes IPv4 and IPv6 loopback addresses', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('10.245.181.207')).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
  });
});
