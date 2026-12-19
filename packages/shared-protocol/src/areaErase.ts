import type { InkPoint, StrokeRecord } from './schemas.js';

function distSq(ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  return dx * dx + dy * dy;
}

/**
 * Computes intersection parameters t in [0, 1] where segment A->B enters/exits
 * the circle centered at (cx, cy) with radius r.
 */
function segmentCircleIntersections(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  r: number,
): number[] {
  const dx = bx - ax;
  const dy = by - ay;
  const fx = ax - cx;
  const fy = ay - cy;

  const a = dx * dx + dy * dy;
  if (a < 1e-9) return [];

  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return [];

  const sqrtDisc = Math.sqrt(disc);
  const ts: number[] = [];
  const t1 = (-b - sqrtDisc) / (2 * a);
  const t2 = (-b + sqrtDisc) / (2 * a);
  if (t1 > 0 && t1 < 1) ts.push(t1);
  if (t2 > 0 && t2 < 1 && Math.abs(t2 - t1) > 1e-6) ts.push(t2);
  ts.sort((x, y) => x - y);
  return ts;
}

function lerpPoint(a: InkPoint, b: InkPoint, t: number): InkPoint {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    p: a.p + (b.p - a.p) * t,
    t: a.t !== undefined && b.t !== undefined ? a.t + (b.t - a.t) * t : a.t ?? b.t,
  };
}

/**
 * Splits a single stroke against an eraser circle in world space.
 * Returns:
 * - `changed: false` when the stroke does not intersect the circle at all
 * - `changed: true, pieces: []` when the stroke is completely erased
 * - `changed: true, pieces: [...]` with clean split sub-strokes when partially erased
 */
export function splitStrokeByCircle(
  stroke: StrokeRecord,
  cx: number,
  cy: number,
  eraserRadiusWorld: number,
  createId: () => string,
): { changed: boolean; pieces: StrokeRecord[] } {
  const halfWidth = stroke.tool === 'highlighter' ? stroke.size * 1.1 : stroke.size * 0.5;
  const r = Math.max(1, eraserRadiusWorld + halfWidth);
  const rSq = r * r;
  const pts = stroke.points;

  if (pts.length === 0) {
    return { changed: false, pieces: [] };
  }

  if (pts.length === 1) {
    if (distSq(pts[0].x, pts[0].y, cx, cy) <= rSq) {
      return { changed: true, pieces: [] };
    }
    return { changed: false, pieces: [stroke] };
  }

  // Build refined polyline preserving outside segments & adding exact circle-rim cut points
  const piecesPts: InkPoint[][] = [];
  let current: InkPoint[] = [];
  let erasedAnything = false;

  const isInside = (px: number, py: number) => distSq(px, py, cx, cy) <= rSq;

  if (!isInside(pts[0].x, pts[0].y)) {
    current.push({ ...pts[0] });
  } else {
    erasedAnything = true;
  }

  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1];
    const b = pts[i];
    const cuts = segmentCircleIntersections(a.x, a.y, b.x, b.y, cx, cy, r);
    const knots = [0, ...cuts, 1];

    for (let k = 1; k < knots.length; k += 1) {
      const t0 = knots[k - 1];
      const t1 = knots[k];
      const mid = lerpPoint(a, b, (t0 + t1) * 0.5);
      const segInside = isInside(mid.x, mid.y);

      if (segInside) {
        erasedAnything = true;
        if (current.length > 0) {
          piecesPts.push(current);
          current = [];
        }
      } else {
        const p0 = lerpPoint(a, b, t0);
        const p1 = lerpPoint(a, b, t1);
        if (current.length === 0) {
          current.push(p0);
        }
        current.push(p1);
      }
    }
  }

  if (current.length > 0) {
    piecesPts.push(current);
  }

  if (!erasedAnything) {
    return { changed: false, pieces: [stroke] };
  }

  // Filter degenerate single-dot slivers unless the original stroke itself was a dot
  const cleaned = piecesPts.filter((p) => p.length >= 2);
  const pieces: StrokeRecord[] = cleaned.map((points) => ({
    ...stroke,
    id: createId(),
    points,
    committed: true,
  }));

  return { changed: true, pieces };
}
