import simplify from 'simplify-js';
import {
  createOperationId,
  type InkPoint,
  type InstrumentsState,
  type ShapeObject,
  type ShapeType,
  type SnappingSettings,
} from './schemas.js';

export const DEFAULT_SNAPPING_SETTINGS: SnappingSettings = {
  gridSnap: false, // Default OFF so freehand writing stays completely unaffected
  gridStep: 32,
  angleSnap: false, // Default OFF
  angleStepDeg: 15,
  smartShapeSuggest: true, // Non-destructive suggestion pill only (never overwrites raw ink)
};

export function createDefaultInstrumentsState(): InstrumentsState {
  return {
    ruler: { visible: false, x: 240, y: 260, size: 420, angleDeg: 0 },
    protractor: { visible: false, x: 460, y: 360, size: 150, angleDeg: 0 },
    compass: { visible: false, x: 480, y: 280, size: 120, angleDeg: 0 },
    setSquare45: { visible: false, x: 280, y: 360, size: 220, angleDeg: 0 },
    setSquare3060: { visible: false, x: 520, y: 380, size: 240, angleDeg: 0 },
  };
}

// ---------- Grid & Angle Snapping ----------

export function snapPointToGrid(
  x: number,
  y: number,
  settings: Pick<SnappingSettings, 'gridSnap' | 'gridStep'>,
): { x: number; y: number } {
  if (!settings.gridSnap || settings.gridStep <= 0) return { x, y };
  const step = settings.gridStep;
  return {
    x: Math.round(x / step) * step,
    y: Math.round(y / step) * step,
  };
}

export function snapAngleDeg(
  angleDeg: number,
  settings: Pick<SnappingSettings, 'angleSnap' | 'angleStepDeg'>,
): number {
  if (!settings.angleSnap || settings.angleStepDeg <= 0) return angleDeg;
  const step = settings.angleStepDeg;
  return Math.round(angleDeg / step) * step;
}

export function snapLineEndpoint(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  settings: SnappingSettings,
): { x: number; y: number } {
  let tx = endX;
  let ty = endY;

  if (settings.angleSnap && settings.angleStepDeg > 0) {
    const dx = tx - startX;
    const dy = ty - startY;
    const len = Math.hypot(dx, dy);
    if (len > 1) {
      const deg = (Math.atan2(dy, dx) * 180) / Math.PI;
      const snappedDeg = snapAngleDeg(deg, settings);
      const rad = (snappedDeg * Math.PI) / 180;
      tx = startX + Math.cos(rad) * len;
      ty = startY + Math.sin(rad) * len;
    }
  }

  return snapPointToGrid(tx, ty, settings);
}

// ---------- Precision Instrument Edge Snapping ----------

function projectOntoSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { x: number; y: number; dist: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return { x: ax, y: ay, dist: Math.hypot(px - ax, py - ay) };
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const x = ax + t * dx;
  const y = ay + t * dy;
  return { x, y, dist: Math.hypot(px - x, py - y) };
}

function rotateOffset(ox: number, oy: number, angleDeg: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return { x: ox * c - oy * s, y: ox * s + oy * c };
}

/**
 * Projects a world-space point onto the closest edge of any visible precision instrument
 * (ruler top/bottom edge, set-square triangle edges, or compass circumference) within `tolerance`.
 */
export function snapPointToInstruments(
  px: number,
  py: number,
  instruments: InstrumentsState,
  tolerance = 18,
): { x: number; y: number; snappedTo: string | null } {
  let bestDist = tolerance;
  let bestX = px;
  let bestY = py;
  let snappedTo: string | null = null;

  const checkEdge = (ax: number, ay: number, bx: number, by: number, name: string) => {
    const p = projectOntoSegment(px, py, ax, ay, bx, by);
    if (p.dist < bestDist) {
      bestDist = p.dist;
      bestX = p.x;
      bestY = p.y;
      snappedTo = name;
    }
  };

  // Ruler edges (top & bottom of bar centered vertically at y=0, width=size, height=52)
  if (instruments.ruler.visible) {
    const r = instruments.ruler;
    const halfH = 26;
    const tl = rotateOffset(0, -halfH, r.angleDeg);
    const tr = rotateOffset(r.size, -halfH, r.angleDeg);
    const bl = rotateOffset(0, halfH, r.angleDeg);
    const br = rotateOffset(r.size, halfH, r.angleDeg);
    checkEdge(r.x + tl.x, r.y + tl.y, r.x + tr.x, r.y + tr.y, 'ruler');
    checkEdge(r.x + bl.x, r.y + bl.y, r.x + br.x, r.y + br.y, 'ruler');
  }

  // Compass arc circumference
  if (instruments.compass.visible) {
    const c = instruments.compass;
    const dx = px - c.x;
    const dy = py - c.y;
    const d = Math.hypot(dx, dy);
    const diff = Math.abs(d - c.size);
    if (d > 1 && diff < bestDist) {
      bestDist = diff;
      bestX = c.x + (dx / d) * c.size;
      bestY = c.y + (dy / d) * c.size;
      snappedTo = 'compass';
    }
  }

  // Set Square 45° (right isosceles triangle)
  if (instruments.setSquare45.visible) {
    const sq = instruments.setSquare45;
    const v0 = { x: sq.x, y: sq.y };
    const r1 = rotateOffset(sq.size, 0, sq.angleDeg);
    const r2 = rotateOffset(0, -sq.size, sq.angleDeg);
    const v1 = { x: sq.x + r1.x, y: sq.y + r1.y };
    const v2 = { x: sq.x + r2.x, y: sq.y + r2.y };
    checkEdge(v0.x, v0.y, v1.x, v1.y, 'setSquare45');
    checkEdge(v1.x, v1.y, v2.x, v2.y, 'setSquare45');
    checkEdge(v2.x, v2.y, v0.x, v0.y, 'setSquare45');
  }

  // Set Square 30-60° (right triangle with legs size and size*sqrt(3)/1.45)
  if (instruments.setSquare3060.visible) {
    const sq = instruments.setSquare3060;
    const tall = sq.size * Math.tan((60 * Math.PI) / 180) * 0.65;
    const v0 = { x: sq.x, y: sq.y };
    const r1 = rotateOffset(sq.size, 0, sq.angleDeg);
    const r2 = rotateOffset(0, -tall, sq.angleDeg);
    const v1 = { x: sq.x + r1.x, y: sq.y + r1.y };
    const v2 = { x: sq.x + r2.x, y: sq.y + r2.y };
    checkEdge(v0.x, v0.y, v1.x, v1.y, 'setSquare3060');
    checkEdge(v1.x, v1.y, v2.x, v2.y, 'setSquare3060');
    checkEdge(v2.x, v2.y, v0.x, v0.y, 'setSquare3060');
  }

  return { x: bestX, y: bestY, snappedTo };
}

// ---------- Offline Smart Shape Recognition (with strict confidence fallback) ----------

export interface RecognitionResult {
  kind: ShapeType | 'none';
  confidence: number;
  shape: ShapeObject | null;
}

export const SHAPE_CONFIDENCE_THRESHOLD = 0.72;

function pathLength(pts: ReadonlyArray<{ x: number; y: number }>): number {
  let len = 0;
  for (let i = 1; i < pts.length; i += 1) {
    len += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  return len;
}

function getBounds(pts: ReadonlyArray<{ x: number; y: number }>) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

/**
 * Deterministic offline geometric shape recognizer using `simplify-js` (BSD-2-Clause)
 * and numeric tolerance fitting.
 *
 * CRITICAL FALLBACK RULE: If confidence < SHAPE_CONFIDENCE_THRESHOLD, returns
 * `{ kind: 'none', shape: null }` so raw user ink is NEVER overwritten or lost.
 */
export function recognizeShape(
  rawPoints: readonly InkPoint[],
  style: {
    color: string;
    strokeWidth: number;
    opacity?: number;
    layerId: string;
    createId?: () => string;
  },
  settings?: Pick<SnappingSettings, 'gridSnap' | 'gridStep' | 'angleSnap' | 'angleStepDeg'>,
): RecognitionResult {
  if (rawPoints.length < 2) {
    return { kind: 'none', confidence: 0, shape: null };
  }

  const totalLen = pathLength(rawPoints);
  if (totalLen < 24) {
    return { kind: 'none', confidence: 0, shape: null };
  }

  const makeId = style.createId ?? createOperationId;
  const start = rawPoints[0];
  const end = rawPoints[rawPoints.length - 1];
  const chord = Math.hypot(end.x - start.x, end.y - start.y);
  const bounds = getBounds(rawPoints);
  const diag = Math.hypot(bounds.width, bounds.height);

  // 1. Check straight line (open stroke closely aligned to endpoint chord)
  if (chord > totalLen * 0.85 && chord >= 28) {
    let maxDev = 0;
    for (const pt of rawPoints) {
      const p = projectOntoSegment(pt.x, pt.y, start.x, start.y, end.x, end.y);
      if (p.dist > maxDev) maxDev = p.dist;
    }
    const ratio = maxDev / chord;
    const confidence = Math.max(0, Math.min(1, 1 - ratio * 6));
    if (confidence >= SHAPE_CONFIDENCE_THRESHOLD) {
      const p1 = settings ? snapPointToGrid(start.x, start.y, settings) : { x: start.x, y: start.y };
      const p2 = settings
        ? snapLineEndpoint(p1.x, p1.y, end.x, end.y, {
            ...DEFAULT_SNAPPING_SETTINGS,
            ...settings,
          })
        : { x: end.x, y: end.y };
      const b = getBounds([p1, p2]);
      return {
        kind: 'line',
        confidence,
        shape: {
          id: makeId(),
          kind: 'shape',
          shapeType: 'line',
          x: b.minX,
          y: b.minY,
          width: b.width,
          height: b.height,
          vertices: [p1, p2],
          color: style.color,
          strokeWidth: style.strokeWidth,
          fillColor: null,
          opacity: style.opacity ?? 1,
          rotation: 0,
          layerId: style.layerId,
          createdAtMs: Date.now(),
        },
      };
    }
  }

  // 2. Closed shape candidates (require start/end close relative to overall size)
  const isClosed = chord <= Math.max(32, diag * 0.32) && rawPoints.length >= 6 && diag >= 28;
  if (!isClosed) {
    return { kind: 'none', confidence: 0, shape: null };
  }

  // 2a. Check polygon / rectangle / square fit via RDP simplification
  const simplifyTol = Math.max(6, diag * 0.06);
  const simplified = simplify(
    rawPoints.map((p) => ({ x: p.x, y: p.y })),
    simplifyTol,
    true,
  );
  // Drop closing duplicate vertex if close to first
  const verts = [...simplified];
  if (verts.length > 2 && Math.hypot(verts[verts.length - 1].x - verts[0].x, verts[verts.length - 1].y - verts[0].y) < simplifyTol * 2.2) {
    verts.pop();
  }

  // 2b. Check ellipse / circle fit (normalized radial error from bounding-box center)
  const cx = (bounds.minX + bounds.maxX) * 0.5;
  const cy = (bounds.minY + bounds.maxY) * 0.5;
  const rx = Math.max(1, bounds.width * 0.5);
  const ry = Math.max(1, bounds.height * 0.5);
  let errSum = 0;
  for (const pt of rawPoints) {
    const nx = (pt.x - cx) / rx;
    const ny = (pt.y - cy) / ry;
    errSum += Math.abs(Math.hypot(nx, ny) - 1);
  }
  const meanRadialErr = errSum / rawPoints.length;
  const ellipseConfidence = Math.max(0, Math.min(1, 1 - meanRadialErr * 3.4));

  // Check 4-corner rectangle / square orthogonality
  let rectConfidence = 0;
  if (verts.length === 4) {
    let angleScoreSum = 0;
    for (let i = 0; i < 4; i += 1) {
      const prev = verts[(i + 3) % 4];
      const cur = verts[i];
      const next = verts[(i + 1) % 4];
      const ux = prev.x - cur.x;
      const uy = prev.y - cur.y;
      const vx = next.x - cur.x;
      const vy = next.y - cur.y;
      const mag = (Math.hypot(ux, uy) * Math.hypot(vx, vy)) || 1;
      const cos = Math.abs((ux * vx + uy * vy) / mag);
      angleScoreSum += Math.max(0, 1 - cos * 2.2);
    }
    rectConfidence = angleScoreSum / 4;
  }

  // Pick rectangle/square if strong 4-corner match beats ellipse
  if (verts.length === 4 && rectConfidence >= SHAPE_CONFIDENCE_THRESHOLD && rectConfidence >= ellipseConfidence - 0.04) {
    const ratio = bounds.width / Math.max(1, bounds.height);
    const isSquare = ratio >= 0.82 && ratio <= 1.22;
    const side = (bounds.width + bounds.height) * 0.5;
    const w = isSquare ? side : bounds.width;
    const h = isSquare ? side : bounds.height;
    const x = isSquare ? cx - side * 0.5 : bounds.minX;
    const y = isSquare ? cy - side * 0.5 : bounds.minY;
    return {
      kind: isSquare ? 'square' : 'rectangle',
      confidence: rectConfidence,
      shape: {
        id: makeId(),
        kind: 'shape',
        shapeType: isSquare ? 'square' : 'rectangle',
        x,
        y,
        width: w,
        height: h,
        color: style.color,
        strokeWidth: style.strokeWidth,
        fillColor: null,
        opacity: style.opacity ?? 1,
        rotation: 0,
        layerId: style.layerId,
        createdAtMs: Date.now(),
      },
    };
  }

  // Circle / Ellipse match
  if (ellipseConfidence >= SHAPE_CONFIDENCE_THRESHOLD) {
    const aspect = rx / ry;
    const isCircle = aspect >= 0.8 && aspect <= 1.25;
    const r = (rx + ry) * 0.5;
    return {
      kind: isCircle ? 'circle' : 'ellipse',
      confidence: ellipseConfidence,
      shape: {
        id: makeId(),
        kind: 'shape',
        shapeType: isCircle ? 'circle' : 'ellipse',
        x: isCircle ? cx - r : bounds.minX,
        y: isCircle ? cy - r : bounds.minY,
        width: isCircle ? r * 2 : bounds.width,
        height: isCircle ? r * 2 : bounds.height,
        color: style.color,
        strokeWidth: style.strokeWidth,
        fillColor: null,
        opacity: style.opacity ?? 1,
        rotation: 0,
        layerId: style.layerId,
        createdAtMs: Date.now(),
      },
    };
  }

  // Triangle or simple closed polygon (3..7 sharp vertices)
  if (verts.length >= 3 && verts.length <= 7) {
    // Score closeness of raw points to polygon edges
    let polyDevSum = 0;
    for (const pt of rawPoints) {
      let best = Infinity;
      for (let i = 0; i < verts.length; i += 1) {
        const a = verts[i];
        const b = verts[(i + 1) % verts.length];
        const proj = projectOntoSegment(pt.x, pt.y, a.x, a.y, b.x, b.y);
        if (proj.dist < best) best = proj.dist;
      }
      polyDevSum += best;
    }
    const meanEdgeRatio = polyDevSum / rawPoints.length / Math.max(1, diag);
    const polyConfidence = Math.max(0, Math.min(1, 1 - meanEdgeRatio * 12));
    if (polyConfidence >= SHAPE_CONFIDENCE_THRESHOLD) {
      const b = getBounds(verts);
      return {
        kind: 'polygon',
        confidence: polyConfidence,
        shape: {
          id: makeId(),
          kind: 'shape',
          shapeType: 'polygon',
          x: b.minX,
          y: b.minY,
          width: b.width,
          height: b.height,
          vertices: verts,
          color: style.color,
          strokeWidth: style.strokeWidth,
          fillColor: null,
          opacity: style.opacity ?? 1,
          rotation: 0,
          layerId: style.layerId,
          createdAtMs: Date.now(),
        },
      };
    }
  }

  // Low confidence -> preserve raw ink untouched!
  return { kind: 'none', confidence: Math.max(ellipseConfidence, rectConfidence), shape: null };
}
