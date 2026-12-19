import { describe, expect, it } from 'vitest';
import {
  createOperationId,
  MAX_APPEND_BATCH_SIZE,
  parseClientMessage,
  parseServerMessage,
  PROTOCOL_VERSION,
} from '../src/schemas.js';

describe('protocol event validation', () => {
  it('validates session:hello', () => {
    const msg = parseClientMessage({
      type: 'session:hello',
      protocolVersion: PROTOCOL_VERSION,
      role: 'phone',
      deviceLabel: 'Pixel 8',
      pairingToken: 'abc123456789',
      clientTimeMs: Date.now(),
    });
    expect(msg).not.toBeNull();
    expect(msg?.type).toBe('session:hello');
  });

  it('validates stroke:start, batched stroke:append, and stroke:commit', () => {
    const strokeId = createOperationId();
    expect(
      parseClientMessage({
        type: 'stroke:start',
        operationId: createOperationId(),
        sequence: 0,
        sentAtMs: 1000,
        strokeId,
        tool: 'pen',
        color: '#1e293b',
        size: 4,
        opacity: 1,
        point: { x: 10, y: 20, p: 0.5 },
      }),
    ).not.toBeNull();

    expect(
      parseClientMessage({
        type: 'stroke:append',
        operationId: createOperationId(),
        sequence: 1,
        sentAtMs: 1016,
        strokeId,
        points: [
          { x: 12, y: 22, p: 0.6 },
          { x: 15, y: 26, p: 0.7 },
        ],
      }),
    ).not.toBeNull();

    expect(
      parseClientMessage({
        type: 'stroke:commit',
        operationId: createOperationId(),
        sequence: 2,
        sentAtMs: 1050,
        strokeId,
        points: [{ x: 18, y: 30, p: 0.4 }],
      }),
    ).not.toBeNull();
  });

  it('rejects oversized batches, non-finite coordinates, and bad UUIDs', () => {
    const strokeId = createOperationId();
    const tooManyPoints = Array.from({ length: MAX_APPEND_BATCH_SIZE + 1 }, (_, i) => ({
      x: i,
      y: i,
      p: 0.5,
    }));

    expect(
      parseClientMessage({
        type: 'stroke:append',
        operationId: createOperationId(),
        sequence: 1,
        sentAtMs: 1000,
        strokeId,
        points: tooManyPoints,
      }),
    ).toBeNull();

    expect(
      parseClientMessage({
        type: 'stroke:start',
        operationId: 'not-a-uuid',
        sequence: 0,
        sentAtMs: 1000,
        strokeId,
        tool: 'pen',
        color: '#000000',
        size: 3,
        opacity: 1,
        point: { x: Number.NaN, y: 20, p: 0.5 },
      }),
    ).toBeNull();
  });

  it('validates object:erase, history:undo, history:redo, ping, and ack', () => {
    expect(
      parseClientMessage({
        type: 'object:erase',
        operationId: createOperationId(),
        sequence: 3,
        sentAtMs: 2000,
        strokeIds: [createOperationId()],
      }),
    ).not.toBeNull();

    expect(
      parseClientMessage({
        type: 'history:undo',
        operationId: createOperationId(),
        sequence: 4,
        sentAtMs: 2010,
      }),
    ).not.toBeNull();

    expect(
      parseClientMessage({
        type: 'history:redo',
        operationId: createOperationId(),
        sequence: 5,
        sentAtMs: 2020,
      }),
    ).not.toBeNull();

    expect(
      parseClientMessage({
        type: 'ping',
        pingId: 'p1',
        clientTimeMs: 2030,
      }),
    ).not.toBeNull();

    expect(
      parseServerMessage({
        type: 'ack',
        operationId: createOperationId(),
        sequence: 5,
        status: 'applied',
        revision: 12,
        serverTimeMs: 2035,
      }),
    ).not.toBeNull();
  });

  it('generates valid RFC4122 v4 UUIDs via createOperationId', () => {
    const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    const ids = new Set(Array.from({ length: 50 }, () => createOperationId()));
    expect(ids.size).toBe(50);
    for (const id of ids) {
      expect(id).toMatch(uuidRegex);
    }
  });

  it('validates compact tuple stroke:append and rejects empty append payload', () => {
    const strokeId = createOperationId();
    expect(
      parseClientMessage({
        type: 'stroke:append',
        operationId: createOperationId(),
        sequence: 1,
        sentAtMs: 1000,
        strokeId,
        pts: [
          [12.34, 56.78, 0.52],
          [15.0, 60.1, 0.7, 1008],
        ],
      }),
    ).not.toBeNull();

    expect(
      parseClientMessage({
        type: 'stroke:append',
        operationId: createOperationId(),
        sequence: 2,
        sentAtMs: 1000,
        strokeId,
      }),
    ).toBeNull();
  });
});
