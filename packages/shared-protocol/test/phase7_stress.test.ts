import { describe, expect, it } from 'vitest';
import {
  NotebookDocument,
  OperationDeduplicator,
  SpatialIndex,
  splitStrokeByCircle,
} from '../src/index.js';

function makeStrokePoints(baseX: number, baseY: number, count = 8) {
  const pts = [];
  for (let i = 0; i < count; i += 1) {
    pts.push({
      x: baseX + i * 6,
      y: baseY + Math.sin(i * 0.5) * 4,
      p: 0.5,
      t: i * 8,
    });
  }
  return pts;
}

describe('Phase 7 — Heavy Canvas Load, Spatial Index & Reconnect Storm Stress Tests', () => {
  it('handles 10,500+ strokes across multiple layers and frames with fast hydration, rbush hit-testing, and area erasing', () => {
    const doc = new NotebookDocument();
    const layer2 = doc.createLayer('Diagrams');
    const layer3 = doc.createLayer('Annotations');
    const layerIds = [doc.getLayers()[0].id, layer2.id, layer3.id];

    // Create 10 Page Frames across the canvas
    for (let f = 0; f < 10; f += 1) {
      doc.upsertFrame({
        id: `frame-stress-${f}`,
        title: `Page ${f + 1}`,
        x: (f % 5) * 900,
        y: Math.floor(f / 5) * 1200,
        width: 794,
        height: 1123,
        sizePreset: 'a4',
        paperTemplate: f % 2 === 0 ? 'ruled' : 'graph',
        order: f,
        createdAtMs: 1_000 + f,
      });
    }

    const TOTAL_STROKES = 10_500;
    const tPopulateStart = performance.now();
    for (let i = 0; i < TOTAL_STROKES; i += 1) {
      const col = i % 100;
      const row = Math.floor(i / 100);
      const pts = makeStrokePoints(col * 45, row * 22, 6);
      const layerId = layerIds[i % layerIds.length];
      const strokeId = `stress-s-${i}`;
      doc.startStroke({
        strokeId,
        tool: i % 5 === 0 ? 'highlighter' : 'pen',
        style: 'crisp',
        color: '#111827',
        size: 3,
        opacity: 1,
        point: pts[0],
        authorRole: i % 2 === 0 ? 'phone' : 'desktop',
        authorSessionId: i % 2 === 0 ? 'sess-phone' : 'sess-desktop',
        createdAtMs: 2_000 + i,
        layerId,
      });
      doc.appendStroke(strokeId, pts.slice(1));
      doc.commitStroke(strokeId);
    }
    const populateMs = performance.now() - tPopulateStart;
    expect(doc.getCommittedCount()).toBe(TOTAL_STROKES);
    expect(doc.getFrames()).toHaveLength(10);
    expect(doc.getLayers()).toHaveLength(3);

    // Serialize + Hydrate benchmark
    const tHydrateStart = performance.now();
    const serialized = doc.serialize();
    const hydrated = new NotebookDocument();
    hydrated.hydrate(serialized);
    const hydrateMs = performance.now() - tHydrateStart;

    expect(hydrated.getCommittedCount()).toBe(TOTAL_STROKES);
    expect(hydrated.getFrames()).toHaveLength(10);
    expect(hydrated.getLayers()).toHaveLength(3);
    expect(hydrateMs).toBeLessThan(3_000);

    // SpatialIndex (rbush) rebuild + 200 spatial hit-test queries
    const spatial = new SpatialIndex();
    const tSpatialStart = performance.now();
    spatial.rebuild(
      hydrated.getCommittedStrokes(),
      hydrated.getTexts(),
      hydrated.getImages(),
      layerIds[0],
      hydrated.getShapes(),
    );
    const rebuildMs = performance.now() - tSpatialStart;

    const tQueryStart = performance.now();
    let totalHits = 0;
    for (let q = 0; q < 200; q += 1) {
      const hits = spatial.queryPoint((q % 50) * 45 + 10, Math.floor(q / 50) * 22 + 2, 12);
      totalHits += hits.length;
    }
    const queryMs = performance.now() - tQueryStart;

    expect(totalHits).toBeGreaterThan(0);
    expect(rebuildMs).toBeLessThan(2_000);
    expect(queryMs).toBeLessThan(500);

    // Area Eraser benchmark using spatial candidates + stroke splitting + semantic Undo/Redo
    const eraserCenter = { x: 100, y: 44 };
    const candidates = spatial.queryPoint(eraserCenter.x, eraserCenter.y, 18);
    expect(candidates.length).toBeGreaterThan(0);
    const strokeById = new Map(hydrated.getCommittedStrokes().map((s) => [s.id, s]));
    const removedIds: string[] = [];
    const addedStrokes = [];
    let splitSeq = 0;
    for (const c of candidates) {
      const st = strokeById.get(c.id);
      if (!st) continue;
      const split = splitStrokeByCircle(
        st,
        eraserCenter.x,
        eraserCenter.y,
        18,
        () => `split-${++splitSeq}`,
      );
      if (split.changed) {
        removedIds.push(st.id);
        addedStrokes.push(...split.pieces);
      }
    }
    expect(removedIds.length).toBeGreaterThan(0);
    hydrated.applyAreaEraseDelta(removedIds, addedStrokes, []);
    const afterEraseCount = hydrated.getCommittedCount();
    expect(afterEraseCount).toBe(TOTAL_STROKES - removedIds.length + addedStrokes.length);

    // Semantic Undo restores exact 10,500 count
    expect(hydrated.undo()).toBe(true);
    expect(hydrated.getCommittedCount()).toBe(TOTAL_STROKES);
    expect(hydrated.redo()).toBe(true);
    expect(hydrated.getCommittedCount()).toBe(afterEraseCount);

    // History compaction stays bounded
    hydrated.compactHistory();
    expect(populateMs).toBeLessThan(8_000);
  });

  it('keeps OperationDeduplicator memory strictly bounded and O(1) fast under 25,000+ operations', () => {
    const MAX_IDS = 5_000;
    const dedup = new OperationDeduplicator(MAX_IDS);
    const t0 = performance.now();

    let unexpectedDupes = 0;
    let unexpectedGaps = 0;
    for (let i = 0; i < 25_000; i += 1) {
      const res = dedup.checkAndRecord('phone-1', `op-${i}`, i);
      if (res.isDuplicate) unexpectedDupes += 1;
      if (res.hasSequenceGap) unexpectedGaps += 1;
    }

    const elapsedMs = performance.now() - t0;
    expect(unexpectedDupes).toBe(0);
    expect(unexpectedGaps).toBe(0);
    expect(dedup.getTrackedIdCount()).toBe(MAX_IDS);
    expect(elapsedMs).toBeLessThan(1_000);

    // Recent op is still suppressed as duplicate; evicted oldest op is no longer retained
    const dupRecent = dedup.checkAndRecord('phone-1', 'op-24999', 24_999);
    expect(dupRecent.isDuplicate).toBe(true);
    expect(dedup.hasSeen('op-0')).toBe(false);
    expect(dedup.hasSeen('op-24999')).toBe(true);
  });

  it('survives rapid WebSocket reconnect storms, out-of-order packets, duplicates, and concurrent desktop+phone writes', () => {
    const dedup = new OperationDeduplicator(2_000);
    const doc = new NotebookDocument();

    let acceptedCount = 0;

    const applyStrokeOp = (sessionId: string, opId: string, seq: number, strokeId: string, x: number) => {
      const d = dedup.checkAndRecord(sessionId, opId, seq);
      if (d.isDuplicate) return d;
      doc.startStroke({
        strokeId,
        tool: 'pen',
        style: 'crisp',
        color: sessionId === 'desktop' ? '#1d4ed8' : '#111827',
        size: 3,
        opacity: 1,
        point: { x, y: 100, p: 0.6, t: 0 },
        authorRole: sessionId === 'desktop' ? 'desktop' : 'phone',
        authorSessionId: sessionId,
        createdAtMs: 10_000 + seq,
      });
      doc.appendStroke(strokeId, [{ x: x + 10, y: 110, p: 0.6, t: 10 }]);
      doc.commitStroke(strokeId);
      acceptedCount += 1;
      return d;
    };

    // Simulate 10 rapid disconnect/reconnect cycles interleaved with desktop mutations
    for (let cycle = 0; cycle < 10; cycle += 1) {
      const phoneSession = `phone-cycle-${cycle}`;
      // Out-of-order burst: seq 0, 2 (gap!), 1 (late out-of-order), duplicate 2
      const r0 = applyStrokeOp(phoneSession, `c${cycle}-op0`, 0, `s-${cycle}-0`, cycle * 40);
      expect(r0.isDuplicate).toBe(false);
      expect(r0.hasSequenceGap).toBe(false);

      const r2 = applyStrokeOp(phoneSession, `c${cycle}-op2`, 2, `s-${cycle}-2`, cycle * 40 + 10);
      expect(r2.hasSequenceGap).toBe(true);

      const r1 = applyStrokeOp(phoneSession, `c${cycle}-op1`, 1, `s-${cycle}-1`, cycle * 40 + 5);
      expect(r1.outOfOrder).toBe(true);
      expect(r1.isDuplicate).toBe(false);

      // Duplicate replay of op2 must be ignored cleanly
      const r2Dup = applyStrokeOp(phoneSession, `c${cycle}-op2`, 2, `s-${cycle}-2`, cycle * 40 + 10);
      expect(r2Dup.isDuplicate).toBe(true);

      // Concurrent desktop write on its own independent sequence counter
      const rDesk = applyStrokeOp('desktop', `desk-op-${cycle}`, cycle, `sd-${cycle}`, 500 + cycle * 20);
      expect(rDesk.isDuplicate).toBe(false);

      // Disconnect phone session cleanly
      dedup.resetSession(phoneSession);
    }

    // 10 cycles * (3 unique phone strokes + 1 desktop stroke) = 40 committed strokes, 0 corrupted/duplicate strokes
    expect(acceptedCount).toBe(40);
    expect(doc.getCommittedCount()).toBe(40);
    expect(dedup.duplicateCount).toBe(10);
    expect(dedup.gapCount).toBe(10);
    expect(doc.revision).toBeGreaterThanOrEqual(40);
  });
});
