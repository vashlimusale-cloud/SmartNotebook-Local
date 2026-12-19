export interface LatencySnapshot {
  e2eP50: number | null;
  e2eP95: number | null;
  e2eMax: number | null;
  e2eSamples: number;
  serverToDisplayP50: number | null;
  serverToDisplayP95: number | null;
  activeRenderAvgMs: number | null;
  activeRenderP95Ms: number | null;
  pointsPerSec: number;
  rttMs: number | null;
  clockOffsetMs: number;
  fps: number;
  remoteEventCount: number;
  sequenceGaps: number;
  lastEventAgeMs: number | null;
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

/**
 * Rolling metrics collector for Phase 0.5 root-cause latency visibility:
 * separates network RTT, phone->desktop E2E latency, active 2D canvas render time,
 * and incoming hardware points/sec.
 */
export class LatencyMetrics {
  private readonly maxSamples = 240;
  private e2eBuffer: number[] = [];
  private srvBuffer: number[] = [];
  private activeRenderBuffer: number[] = [];
  private pointTimestamps: Array<{ t: number; count: number }> = [];
  private frameTimestamps: number[] = [];
  private lastRemoteEventPerfMs: number | null = null;

  public rttMs: number | null = null;
  public clockOffsetMs = 0;
  public remoteEventCount = 0;
  public sequenceGaps = 0;
  private lastSeqBySession = new Map<string, number>();

  recordFrame(nowPerfMs = performance.now()): void {
    this.frameTimestamps.push(nowPerfMs);
    const cutoff = nowPerfMs - 1500;
    while (this.frameTimestamps.length > 0 && this.frameTimestamps[0] < cutoff) {
      this.frameTimestamps.shift();
    }
  }

  recordActiveRenderMs(durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    this.activeRenderBuffer.push(durationMs);
    if (this.activeRenderBuffer.length > this.maxSamples) {
      this.activeRenderBuffer.shift();
    }
  }

  recordRemotePoints(count: number, nowPerfMs = performance.now()): void {
    if (count <= 0) return;
    this.pointTimestamps.push({ t: nowPerfMs, count });
    const cutoff = nowPerfMs - 1000;
    while (this.pointTimestamps.length > 0 && this.pointTimestamps[0].t < cutoff) {
      this.pointTimestamps.shift();
    }
  }

  recordRemoteEvent(params: {
    sessionId: string;
    sequence: number;
    e2eLatencyMs: number | null;
    serverToDisplayMs: number;
  }): void {
    this.remoteEventCount += 1;
    this.lastRemoteEventPerfMs = performance.now();

    const prev = this.lastSeqBySession.get(params.sessionId);
    if (prev !== undefined && params.sequence > prev + 1) {
      this.sequenceGaps += params.sequence - (prev + 1);
    }
    if (prev === undefined || params.sequence > prev) {
      this.lastSeqBySession.set(params.sessionId, params.sequence);
    }

    if (params.e2eLatencyMs !== null && Number.isFinite(params.e2eLatencyMs)) {
      const clamped = Math.max(0, Math.min(10_000, params.e2eLatencyMs));
      this.e2eBuffer.push(clamped);
      if (this.e2eBuffer.length > this.maxSamples) this.e2eBuffer.shift();
    }

    if (Number.isFinite(params.serverToDisplayMs)) {
      const clamped = Math.max(0, Math.min(10_000, params.serverToDisplayMs));
      this.srvBuffer.push(clamped);
      if (this.srvBuffer.length > this.maxSamples) this.srvBuffer.shift();
    }
  }

  getFps(): number {
    const n = this.frameTimestamps.length;
    if (n < 2) return 0;
    const spanSec = (this.frameTimestamps[n - 1] - this.frameTimestamps[0]) / 1000;
    if (spanSec <= 0) return 0;
    return Math.round((n - 1) / spanSec);
  }

  getPointsPerSec(nowPerfMs = performance.now()): number {
    const cutoff = nowPerfMs - 1000;
    while (this.pointTimestamps.length > 0 && this.pointTimestamps[0].t < cutoff) {
      this.pointTimestamps.shift();
    }
    let total = 0;
    for (const entry of this.pointTimestamps) total += entry.count;
    return total;
  }

  getSnapshot(): LatencySnapshot {
    const e2eSorted = [...this.e2eBuffer].sort((a, b) => a - b);
    const srvSorted = [...this.srvBuffer].sort((a, b) => a - b);
    const renderSorted = [...this.activeRenderBuffer].sort((a, b) => a - b);
    const renderAvg =
      this.activeRenderBuffer.length > 0
        ? this.activeRenderBuffer.reduce((s, v) => s + v, 0) / this.activeRenderBuffer.length
        : null;

    return {
      e2eP50: percentile(e2eSorted, 50),
      e2eP95: percentile(e2eSorted, 95),
      e2eMax: e2eSorted.length > 0 ? e2eSorted[e2eSorted.length - 1] : null,
      e2eSamples: e2eSorted.length,
      serverToDisplayP50: percentile(srvSorted, 50),
      serverToDisplayP95: percentile(srvSorted, 95),
      activeRenderAvgMs: renderAvg,
      activeRenderP95Ms: percentile(renderSorted, 95),
      pointsPerSec: this.getPointsPerSec(),
      rttMs: this.rttMs,
      clockOffsetMs: this.clockOffsetMs,
      fps: this.getFps(),
      remoteEventCount: this.remoteEventCount,
      sequenceGaps: this.sequenceGaps,
      lastEventAgeMs:
        this.lastRemoteEventPerfMs === null
          ? null
          : Math.round(performance.now() - this.lastRemoteEventPerfMs),
    };
  }

  reset(): void {
    this.e2eBuffer = [];
    this.srvBuffer = [];
    this.activeRenderBuffer = [];
    this.pointTimestamps = [];
    this.remoteEventCount = 0;
    this.sequenceGaps = 0;
    this.lastSeqBySession.clear();
    this.lastRemoteEventPerfMs = null;
  }
}
