import getStroke from 'perfect-freehand';
import type { DrawingTool, InkPoint, StrokeRecord } from './schemas.js';

export interface OutlinePoint {
  x: number;
  y: number;
}

/**
 * Generates a smoothed closed polygon outline from world-space ink points
 * using perfect-freehand. Shared between desktop and phone so ink looks identical.
 */
export function buildStrokeOutline(
  points: readonly InkPoint[],
  tool: DrawingTool,
  size: number,
  committed: boolean,
): number[] {
  if (points.length === 0) return [];

  const input = points.map((pt) => [pt.x, pt.y, pt.p] as [number, number, number]);

  const outline =
    tool === 'highlighter'
      ? getStroke(input, {
          size: size * 2.2,
          thinning: 0,
          smoothing: 0.6,
          streamline: 0.5,
          simulatePressure: false,
          last: committed,
        })
      : getStroke(input, {
          size,
          thinning: 0.52,
          smoothing: 0.55,
          streamline: 0.45,
          simulatePressure: false,
          start: { taper: 0, cap: true },
          end: { taper: 0, cap: true },
          last: committed,
        });

  // Flatten to Konva Line points format [x0, y0, x1, y1, ...]
  const flat = new Array<number>(outline.length * 2);
  for (let i = 0; i < outline.length; i += 1) {
    flat[i * 2] = outline[i][0];
    flat[i * 2 + 1] = outline[i][1];
  }
  return flat;
}

function distToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ex = px - ax;
    const ey = py - ay;
    return ex * ex + ey * ey;
  }
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  const ex = px - projX;
  const ey = py - projY;
  return ex * ex + ey * ey;
}

/**
 * Returns true if the world-space eraser circle hits any segment of the stroke.
 */
export function hitTestStroke(
  stroke: Pick<StrokeRecord, 'points' | 'size' | 'tool'>,
  worldX: number,
  worldY: number,
  eraserRadiusWorld: number,
): boolean {
  const halfWidth = stroke.tool === 'highlighter' ? stroke.size * 1.1 : stroke.size * 0.6;
  const threshold = eraserRadiusWorld + halfWidth;
  const thresholdSq = threshold * threshold;
  const pts = stroke.points;

  if (pts.length === 0) return false;
  if (pts.length === 1) {
    const dx = worldX - pts[0].x;
    const dy = worldY - pts[0].y;
    return dx * dx + dy * dy <= thresholdSq;
  }

  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1];
    const b = pts[i];
    if (distToSegmentSq(worldX, worldY, a.x, a.y, b.x, b.y) <= thresholdSq) {
      return true;
    }
  }
  return false;
}
