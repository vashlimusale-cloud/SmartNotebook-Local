import { describe, expect, it } from 'vitest';
import { OperationDeduplicator } from '../src/dedup.js';

describe('OperationDeduplicator', () => {
  it('suppresses duplicate operationIds and tracks duplicate count', () => {
    const dedup = new OperationDeduplicator();
    const first = dedup.checkAndRecord('sess-a', 'op-1', 0);
    const second = dedup.checkAndRecord('sess-a', 'op-1', 0);

    expect(first.isDuplicate).toBe(false);
    expect(first.hasSequenceGap).toBe(false);
    expect(second.isDuplicate).toBe(true);
    expect(dedup.duplicateCount).toBe(1);
    expect(dedup.getNextSequence('sess-a')).toBe(1);
  });

  it('detects sequence gaps and out-of-order packets per session', () => {
    const dedup = new OperationDeduplicator();
    dedup.checkAndRecord('sess-a', 'op-0', 0);
    const gap = dedup.checkAndRecord('sess-a', 'op-3', 3);
    expect(gap.hasSequenceGap).toBe(true);
    expect(gap.expectedSequence).toBe(1);
    expect(dedup.gapCount).toBe(2);

    const late = dedup.checkAndRecord('sess-a', 'op-2', 2);
    expect(late.isDuplicate).toBe(false);
    expect(late.outOfOrder).toBe(true);
    expect(dedup.getNextSequence('sess-a')).toBe(4);

    // Other session is isolated
    const other = dedup.checkAndRecord('sess-b', 'op-b0', 0);
    expect(other.hasSequenceGap).toBe(false);
    expect(other.outOfOrder).toBe(false);
  });

  it('evicts oldest operationIds when maxIds is exceeded', () => {
    const dedup = new OperationDeduplicator(16);
    for (let i = 0; i < 20; i += 1) {
      dedup.checkAndRecord('sess-a', `op-${i}`, i);
    }
    expect(dedup.hasSeen('op-0')).toBe(false);
    expect(dedup.hasSeen('op-3')).toBe(false);
    expect(dedup.hasSeen('op-4')).toBe(true);
    expect(dedup.hasSeen('op-19')).toBe(true);
  });
});
