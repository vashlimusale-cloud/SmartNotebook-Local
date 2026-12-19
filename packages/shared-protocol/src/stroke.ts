import getStroke from 'perfect-freehand';
import type { DrawingTool, InkPoint, InkStyle, RemoteCursor, StrokeRecord } from './schemas.js';

export interface OutlinePoint {
  x: number;
  y: number;
}

/**
 * Computes normalized velocity-adjusted pressure points for the Pencil tool.
 * Faster strokes become subtly thinner/lighter; slower strokes render richer.
 */
function applyPencilVelocity(points: readonly InkPoint[]): Array<[number, number, number]> {
  const out: Array<[number, number, number]> = new Array(points.length);
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    let p = pt.p;
    if (i > 0) {
      const prev = points[i - 1];
      const dist = Math.hypot(pt.x - prev.x, pt.y - prev.y);
      const dt =
        pt.t !== undefined && prev.t !== undefined ? Math.max(4, Math.abs(pt.t - prev.t)) : 16;
      const speed = dist / dt; // world units per ms
      // Gently taper pressure on fast strokes without ever losing visibility
      const factor = Math.max(0.45, Math.min(1.08, 1.04 - speed * 0.28));
      p = Math.max(0.15, Math.min(1, pt.p * factor));
    }
    out[i] = [pt.x, pt.y, p];
  }
  return out;
}

/**
 * Generates a smoothed closed polygon outline from world-space ink points
 * using perfect-freehand.
 */
export function buildStrokeOutline(
  points: readonly InkPoint[],
  tool: DrawingTool,
  size: number,
  committed: boolean,
  style: InkStyle = 'crisp',
): number[] {
  if (points.length === 0) return [];

  const input =
    tool === 'pencil'
      ? applyPencilVelocity(points)
      : points.map((pt) => [pt.x, pt.y, pt.p] as [number, number, number]);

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
      : tool === 'pencil'
        ? getStroke(input, {
            size: Math.max(1.5, size * 0.92),
            thinning: style === 'crisp' ? 0.58 : 0.65,
            smoothing: style === 'crisp' ? 0.14 : 0.36,
            streamline: style === 'crisp' ? 0.05 : 0.26,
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
 * Returns default opacity for each drawing tool.
 */
export function getToolDefaultOpacity(tool: DrawingTool): number {
  if (tool === 'highlighter') return 0.36;
  if (tool === 'pencil') return 0.76;
  return 1;
}

/**
 * Ultra-fast HTML5 Canvas 2D renderer for in-progress strokes.
 * Draws directly in world coordinates (caller applies viewport transform).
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

  const baseWidth =
    stroke.tool === 'highlighter'
      ? stroke.size * 2.2
      : stroke.tool === 'pencil'
        ? Math.max(1.5, stroke.size * 0.92)
        : stroke.size;

  if (pts.length === 1) {
    const r = Math.max(0.75, baseWidth * 0.5);
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  // Velocity-modulated graphite segments for pencil feel
  if (stroke.tool === 'pencil') {
    for (let i = 1; i < pts.length; i += 1) {
      const prev = pts[i - 1];
      const cur = pts[i];
      const dist = Math.hypot(cur.x - prev.x, cur.y - prev.y);
      const dt =
        cur.t !== undefined && prev.t !== undefined ? Math.max(4, Math.abs(cur.t - prev.t)) : 16;
      const speed = dist / dt;
      const factor = Math.max(0.48, Math.min(1.05, 1.0 - speed * 0.25));
      ctx.globalAlpha = Math.max(0.32, Math.min(0.88, stroke.opacity * factor));
      ctx.lineWidth = Math.max(1, baseWidth * (0.68 + 0.32 * factor));
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(cur.x, cur.y);
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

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

/**
 * Renders the ephemeral live remote phone cursor / aim pointer on the desktop 2D overlay.
 * Drawn in world coordinates (caller applies viewport transform).
 */
export function drawRemoteCursor2D(
  ctx: CanvasRenderingContext2D,
  cursor: RemoteCursor,
  zoom: number,
): void {
  const safeZoom = Math.max(0.25, zoom);
  ctx.save();

  if (cursor.tool === 'pointer') {
    // Glowing aim target dot (no ink)
    const outerR = 14 / safeZoom;
    const innerR = 4.5 / safeZoom;
    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, outerR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(37, 99, 235, 0.18)';
    ctx.fill();
    ctx.lineWidth = 2 / safeZoom;
    ctx.strokeStyle = '#2563eb';
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, innerR, 0, Math.PI * 2);
    ctx.fillStyle = '#ef4444';
    ctx.fill();
    ctx.lineWidth = 1.5 / safeZoom;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();

    // Small crosshair ticks
    const tickIn = outerR + 1 / safeZoom;
    const tickOut = outerR + 5 / safeZoom;
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.5 / safeZoom;
    ctx.beginPath();
    ctx.moveTo(cursor.x - tickOut, cursor.y);
    ctx.lineTo(cursor.x - tickIn, cursor.y);
    ctx.moveTo(cursor.x + tickIn, cursor.y);
    ctx.lineTo(cursor.x + tickOut, cursor.y);
    ctx.moveTo(cursor.x, cursor.y - tickOut);
    ctx.lineTo(cursor.x, cursor.y - tickIn);
    ctx.moveTo(cursor.x, cursor.y + tickIn);
    ctx.lineTo(cursor.x, cursor.y + tickOut);
    ctx.stroke();
  } else if (cursor.tool === 'eraser' || cursor.tool === 'area-eraser') {
    const r = Math.max(cursor.size, 8);
    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, r, 0, Math.PI * 2);
    ctx.fillStyle =
      cursor.tool === 'area-eraser'
        ? 'rgba(239, 68, 68, 0.12)'
        : 'rgba(100, 116, 139, 0.12)';
    ctx.fill();
    ctx.setLineDash([5 / safeZoom, 4 / safeZoom]);
    ctx.lineWidth = 1.6 / safeZoom;
    ctx.strokeStyle = cursor.tool === 'area-eraser' ? '#dc2626' : '#475569';
    ctx.stroke();
  } else if (cursor.tool === 'highlighter') {
    const r = Math.max(4, cursor.size * 1.1);
    ctx.globalAlpha = 0.48;
    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, r, 0, Math.PI * 2);
    ctx.fillStyle = cursor.color;
    ctx.fill();
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 1.25 / safeZoom;
    ctx.strokeStyle = '#0f172a';
    ctx.stroke();
  } else {
    // Pen or Pencil dot matching exact tip width + subtle visibility ring
    const tipR = Math.max(2.5 / safeZoom, cursor.size * 0.5);
    const haloR = tipR + 4 / safeZoom;
    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, haloR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.35)';
    ctx.lineWidth = 1.25 / safeZoom;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cursor.x, cursor.y, tipR, 0, Math.PI * 2);
    ctx.fillStyle = cursor.color;
    ctx.globalAlpha = cursor.tool === 'pencil' ? 0.78 : 1;
    ctx.fill();
  }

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
