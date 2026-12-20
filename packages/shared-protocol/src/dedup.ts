export interface DedupResult {
  isDuplicate: boolean;
  hasSequenceGap: boolean;
  expectedSequence: number;
  receivedSequence: number;
  outOfOrder: boolean;
}

/**
 * Tracks seen operationIds in an O(1) bounded FIFO Set (using ES Set insertion order)
 * and monotonic per-session sequence numbers to suppress duplicates and detect
 * gaps/out-of-order packets without unbounded memory growth or O(N) array shifts.
 */
export class OperationDeduplicator {
  private readonly maxIds: number;
  private readonly seenSet = new Set<string>();
  private readonly lastSeqBySession = new Map<string, number>();

  public duplicateCount = 0;
  public gapCount = 0;

  constructor(maxIds = 10_000) {
    this.maxIds = Math.max(16, maxIds);
  }

  checkAndRecord(sessionId: string, operationId: string, sequence: number): DedupResult {
    const prevSeq = this.lastSeqBySession.get(sessionId);
    const expectedSequence = prevSeq === undefined ? 0 : prevSeq + 1;

    if (this.seenSet.has(operationId)) {
      this.duplicateCount += 1;
      return {
        isDuplicate: true,
        hasSequenceGap: false,
        expectedSequence,
        receivedSequence: sequence,
        outOfOrder: sequence < expectedSequence,
      };
    }

    this.seenSet.add(operationId);
    if (this.seenSet.size > this.maxIds) {
      const oldest = this.seenSet.values().next().value;
      if (oldest !== undefined) {
        this.seenSet.delete(oldest);
      }
    }

    const hasSequenceGap = prevSeq !== undefined && sequence > expectedSequence;
    const outOfOrder = prevSeq !== undefined && sequence < expectedSequence;
    if (hasSequenceGap) {
      this.gapCount += sequence - expectedSequence;
    }

    if (prevSeq === undefined || sequence > prevSeq) {
      this.lastSeqBySession.set(sessionId, sequence);
    }

    return {
      isDuplicate: false,
      hasSequenceGap,
      expectedSequence,
      receivedSequence: sequence,
      outOfOrder,
    };
  }

  getNextSequence(sessionId: string): number {
    const prev = this.lastSeqBySession.get(sessionId);
    return prev === undefined ? 0 : prev + 1;
  }

  hasSeen(operationId: string): boolean {
    return this.seenSet.has(operationId);
  }

  getTrackedIdCount(): number {
    return this.seenSet.size;
  }

  resetSession(sessionId: string): void {
    this.lastSeqBySession.delete(sessionId);
  }

  clear(): void {
    this.seenSet.clear();
    this.lastSeqBySession.clear();
    this.duplicateCount = 0;
    this.gapCount = 0;
  }
}
