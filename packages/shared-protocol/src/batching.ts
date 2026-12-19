import type { InkPoint } from './schemas.js';

/**
 * Compact wire tuple for low-latency point streaming over local Wi-Fi / hotspot:
 * [x, y, pressure, optionalTimestampMs]
 * ~55% smaller JSON than { x, y, p, t } objects.
 */
export type CompactPoint = [number, number, number] | [number, number, number, number];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Encodes world-space points into compact numeric tuples without dropping any sample.
 * Coordinates keep 0.01 world-unit precision and pressure keeps 0.001 precision.
 */
export function packPoints(points: readonly InkPoint[]): CompactPoint[] {
  const out = new Array<CompactPoint>(points.length);
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    const x = round2(pt.x);
    const y = round2(pt.y);
    const p = round3(Math.max(0, Math.min(1, pt.p)));
    out[i] = pt.t !== undefined ? [x, y, p, Math.round(pt.t)] : [x, y, p];
  }
  return out;
}

/**
 * Decodes compact numeric tuples back into InkPoint objects.
 */
export function unpackPoints(pts: readonly CompactPoint[]): InkPoint[] {
  const out = new Array<InkPoint>(pts.length);
  for (let i = 0; i < pts.length; i += 1) {
    const t = pts[i];
    out[i] = t.length >= 4 && t[3] !== undefined
      ? { x: t[0], y: t[1], p: t[2], t: t[3] }
      : { x: t[0], y: t[1], p: t[2] };
  }
  return out;
}

export interface MinimalPointerSample {
  clientX: number;
  clientY: number;
  pressure: number;
  timeStamp: number;
  getCoalescedEvents?: () => MinimalPointerSample[];
}

/**
 * Extracts every hardware sample from a PointerEvent safely.
 * Fixes an Android Chrome edge case where getCoalescedEvents() exists but returns [].
 */
export function extractCoalescedSamples(event: MinimalPointerSample): MinimalPointerSample[] {
  if (typeof event.getCoalescedEvents === 'function') {
    const coalesced = event.getCoalescedEvents();
    if (coalesced && coalesced.length > 0) {
      return coalesced;
    }
  }
  return [event];
}

/**
 * Returns true only when two consecutive samples are literally identical
 * (same timestamp AND exact same screen coordinates) — used strictly to avoid
 * duplicate emission when both pointerrawupdate and pointermove fire for one sample.
 * Never drops genuine small movements or sharp corners.
 */
export function isDuplicateSample(
  prev: { x: number; y: number; t: number } | null,
  next: { x: number; y: number; t: number },
): boolean {
  if (!prev) return false;
  return prev.x === next.x && prev.y === next.y && prev.t === next.t;
}

/**
 * Splits a large point array into protocol-safe chunks without losing order or samples.
 */
export function chunkPoints<T>(items: readonly T[], maxBatchSize: number): T[][] {
  if (items.length === 0) return [];
  const size = Math.max(1, maxBatchSize);
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}
