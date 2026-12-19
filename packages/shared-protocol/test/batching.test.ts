import { describe, expect, it } from 'vitest';
import {
  chunkPoints,
  extractCoalescedSamples,
  isDuplicateSample,
  packPoints,
  unpackPoints,
} from '../src/batching.js';
import { buildStrokeOutline } from '../src/stroke.js';

describe('point batching and coalescing helpers', () => {
  it('packs and unpacks points compactly without dropping samples', () => {
    const original = [
      { x: 10.1234, y: 20.5678, p: 0.5129, t: 1000.4 },
      { x: 10.2, y: 20.6, p: 0.55 },
      { x: 100, y: 20.6, p: 0.9 }, // sharp corner
      { x: 100, y: 120, p: 0.9 },
    ];
    const packed = packPoints(original);
    expect(packed).toHaveLength(4);
    expect(JSON.stringify(packed).length).toBeLessThan(JSON.stringify(original).length);

    const unpacked = unpackPoints(packed);
    expect(unpacked[0]).toEqual({ x: 10.12, y: 20.57, p: 0.513, t: 1000 });
    expect(unpacked[1]).toEqual({ x: 10.2, y: 20.6, p: 0.55 });
    expect(unpacked[2]).toEqual({ x: 100, y: 20.6, p: 0.9 });
    expect(unpacked[3]).toEqual({ x: 100, y: 120, p: 0.9 });
  });

  it('falls back to original pointer event when getCoalescedEvents returns empty array', () => {
    const ev = {
      clientX: 42,
      clientY: 84,
      pressure: 0.65,
      timeStamp: 123,
      getCoalescedEvents: () => [],
    };
    const samples = extractCoalescedSamples(ev);
    expect(samples).toHaveLength(1);
    expect(samples[0]).toBe(ev);
  });

  it('returns all coalesced hardware samples when available', () => {
    const sub1 = { clientX: 10, clientY: 10, pressure: 0.5, timeStamp: 1 };
    const sub2 = { clientX: 11, clientY: 12, pressure: 0.5, timeStamp: 2 };
    const sub3 = { clientX: 12, clientY: 10, pressure: 0.5, timeStamp: 3 };
    const ev = {
      clientX: 12,
      clientY: 10,
      pressure: 0.5,
      timeStamp: 3,
      getCoalescedEvents: () => [sub1, sub2, sub3],
    };
    expect(extractCoalescedSamples(ev)).toEqual([sub1, sub2, sub3]);
  });

  it('only suppresses exact timestamp+coord duplicate samples, never small moves', () => {
    expect(isDuplicateSample({ x: 50, y: 50, t: 100 }, { x: 50, y: 50, t: 100 })).toBe(true);
    expect(isDuplicateSample({ x: 50, y: 50, t: 100 }, { x: 50.1, y: 50, t: 100 })).toBe(false);
    expect(isDuplicateSample({ x: 50, y: 50, t: 100 }, { x: 50, y: 50, t: 101 })).toBe(false);
    expect(isDuplicateSample(null, { x: 50, y: 50, t: 100 })).toBe(false);
  });

  it('chunks large point arrays without losing order or elements', () => {
    const items = [1, 2, 3, 4, 5];
    expect(chunkPoints(items, 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunkPoints([], 10)).toEqual([]);
  });

  it('builds crisp outlines closer to sharp corners than smooth outlines', () => {
    const rightAngle = [
      { x: 0, y: 0, p: 0.5 },
      { x: 50, y: 0, p: 0.5 },
      { x: 100, y: 0, p: 0.5 },
      { x: 100, y: 50, p: 0.5 },
      { x: 100, y: 100, p: 0.5 },
    ];
    const crisp = buildStrokeOutline(rightAngle, 'pen', 4, true, 'crisp');
    const smooth = buildStrokeOutline(rightAngle, 'pen', 4, true, 'smooth');

    const minDistToCorner = (flat: number[]) => {
      let best = Infinity;
      for (let i = 0; i < flat.length; i += 2) {
        const d = Math.hypot(flat[i] - 100, flat[i + 1] - 0);
        if (d < best) best = d;
      }
      return best;
    };

    expect(crisp.length).toBeGreaterThan(8);
    expect(smooth.length).toBeGreaterThan(8);
    expect(minDistToCorner(crisp)).toBeLessThanOrEqual(minDistToCorner(smooth) + 0.5);
  });
});
