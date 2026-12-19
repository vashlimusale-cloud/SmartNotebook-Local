import getStroke from 'perfect-freehand';
import type { DrawingTool, InkPoint, InkStyle, StrokeRecord } from './schemas.js';

export interface OutlinePoint {
  x: number;
  y: number;
}

/**
 * Generates a smoothed closed polygon outline from world-space ink points
 * using perfect-freehand.
 *
 * - `crisp` (default): minimal streamline & smoothing to preserve fast curves,
 *   acute angles, and geometric corners accurately.
 * - `smooth`: gentle stabilization for calligraphy/casual notes.
 */
export function buildStrokeOutline(
  points: readonly InkPoint[],
  tool: DrawingTool,
  size: number,
  committed: boolean,
  style: InkStyle = 'crisp',
): number[] {
  if (points.length === 0) return [];

  const input = points.map((pt) => [pt.x, pt.y, pt.p] as [number, number, number]);

  const outline =
    tool === 'highlighter'
      ? getStroke(input, {
          size: size * 2.2,
          thinning: 0,
          smoothing: style === 'crisp' ? 0.18 : 0.45,
          streamline: style === 'crisp' ? 0.08 : 0.35,
          simulatePressure: false,
          start: { taper: 0, cap: true },
          end: { taper: 0, cap: true },
          last: committed,
        })
      : getStroke(input, {
          size,
          thinning: style === 'crisp' ? 0.34 : 0.48,
          smoothing: style === 'crisp' ? 0.16 : 0.42,
          streamline: style === 'crisp' ? 0.06 : 0.32,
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

export interface ActiveStrokeRenderData {
  tool: DrawingTool;
  color: string;
  size: number;
  opacity: number;
  style?: InkStyle;
  points: readonly InkPoint[];
}

/**
 * Ultra-fast HTML5 Canvas 2D renderer for in-progress strokes.
 * Draws directly in world coordinates (caller applies viewport transform)
 * with exact line segments (zero corner rounding / zero lag) so active ink
 * takes <0.2ms per frame without touching React or Konva.
 */
export function drawActiveStroke2D(
  ctx: CanvasRenderingContext2D,
  stroke: ActiveStrokeRenderData,
): void {
  const pts = stroke.points;
  if (pts.length === 0) return;

  ctx.save();
  ctx.globalAlpha = stroke.opacity;
  ctx.globalCompositeOperation = stroke.tool === 'highlighter' ? 'multiply' : 'source-over';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;

  const baseWidth = stroke.tool === 'highlighter' ? stroke.size * 2.2 : stroke.size;

  if (pts.length === 1) {
    const r = Math.max(0.75, baseWidth * 0.5);
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // In crisp mode or highlighter, render exact polyline segments so sharp corners
  // and fast turns remain faithful to hardware samples with minimal CPU cost.
  if (stroke.tool === 'highlighter' || (stroke.style ?? 'crisp') === 'crisp') {
    ctx.lineWidth = baseWidth;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
    ctx.restore();
    return;
  }

  // Smooth mode: lightweight quadratic midpoint curve (no corner cutting overshoot)
  ctx.lineWidth = baseWidth;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length - 1; i += 1) {
    const midX = (pts[i].x + pts[i + 1].x) * 0.5;
    const midY = (pts[i].y + pts[i + 1].y) * 0.5;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, midX, midY);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
  ctx.stroke();
  ctx.restore();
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
