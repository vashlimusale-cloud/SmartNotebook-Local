import simplify from 'simplify-js';
import {
  createOperationId,
  type InkPoint,
  type InstrumentsState,
  type ShapeObject,
  type ShapeType,
  type SnappingSettings,
} from './schemas.js';

export const WORLD_UNITS_PER_CM = 50;

export const DEFAULT_SNAPPING_SETTINGS: SnappingSettings = {
  gridSnap: false, // Default OFF so freehand writing stays completely unaffected
  gridStep: 32,
  angleSnap: false, // Default OFF
  angleStepDeg: 15,
  smartShapeSuggest: true, // Non-destructive suggestion pill only (never overwrites raw ink)
  pinMeasurements: false,
};

export function createDefaultInstrumentsState(): InstrumentsState {
  return {
    ruler: { visible: false, x: 240, y: 260, size: 450, angleDeg: 0 },
    protractor: { visible: false, x: 460, y: 360, size: 155, angleDeg: 0, mode360: false },
    compass: { visible: false, x: 480, y: 280, size: 125, angleDeg: 0, pinned: false },
    setSquare45: { visible: false, x: 280, y: 360, size: 220, angleDeg: 0 },
    setSquare3060: { visible: false, x: 520, y: 380, size: 240, angleDeg: 0 },
  };
}

export function worldToCm(units: number): number {
  return units / WORLD_UNITS_PER_CM;
}

export function formatCm(units: number): string {
  return `${worldToCm(units).toFixed(1)} cm`;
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

// ---------- Precision Instrument Edge & Ray Snapping ----------

export interface SnapGuide {
  kind: 'line' | 'circle';
  x1: number;
  y1: number;
  x2?: number;
  y2?: number;
  radius?: number;
  angleDeg?: number;
  label?: string;
}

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

function normalizeDeg360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/**
 * Projects a world-space point onto the closest edge or ray of any visible precision instrument
 * (ruler top/bottom edge, protractor baseline / rim / 5° angle rays, compass circumference,
 * or set-square triangle edges) within `tolerance`.
 */
export function snapPointToInstruments(
  px: number,
  py: number,
  instruments: InstrumentsState,
  tolerance = 18,
): { x: number; y: number; snappedTo: string | null; guide?: SnapGuide } {
  let bestDist = tolerance;
  let bestX = px;
  let bestY = py;
  let snappedTo: string | null = null;
  let guide: SnapGuide | undefined;

  const checkEdge = (ax: number, ay: number, bx: number, by: number, name: string) => {
    const p = projectOntoSegment(px, py, ax, ay, bx, by);
    if (p.dist < bestDist) {
      bestDist = p.dist;
      bestX = p.x;
      bestY = p.y;
      snappedTo = name;
      guide = { kind: 'line', x1: ax, y1: ay, x2: bx, y2: by };
    }
  };

  // Ruler edges (top & bottom of bar centered vertically at y=0, width=size, height=58)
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

  // Protractor baseline, rim arc, and 5° angle ray snapping
  if (instruments.protractor.visible) {
    const p = instruments.protractor;
    const R = p.size;
    // Baseline edge
    const left = rotateOffset(-R, 0, p.angleDeg);
    const right = rotateOffset(R, 0, p.angleDeg);
    checkEdge(p.x + left.x, p.y + left.y, p.x + right.x, p.y + right.y, 'protractor');

    const dx = px - p.x;
    const dy = py - p.y;
    const distFromCenter = Math.hypot(dx, dy);

    if (distFromCenter > 8) {
      // Transform point into protractor local space (0° = +X, 90° = -Y upper half)
      const local = rotateOffset(dx, dy, -p.angleDeg);
      const localDegCCW = normalizeDeg360((-Math.atan2(local.y, local.x) * 180) / Math.PI);
      const inActiveHalf = p.mode360 ? true : localDegCCW <= 185 || localDegCCW >= 355;

      // Outer rim arc snap
      if (inActiveHalf) {
        const rimDiff = Math.abs(distFromCenter - R);
        if (rimDiff < bestDist) {
          bestDist = rimDiff;
          bestX = p.x + (dx / distFromCenter) * R;
          bestY = p.y + (dy / distFromCenter) * R;
          snappedTo = 'protractor';
          guide = {
            kind: 'circle',
            x1: p.x,
            y1: p.y,
            radius: R,
            angleDeg: Math.round(localDegCCW % 360),
            label: `${Math.round(localDegCCW % 360)}°`,
          };
        }
      }

      // Angle ray snap (every 5° within protractor reach up to 1.45 * R)
      if (inActiveHalf && distFromCenter >= 16 && distFromCenter <= R * 1.45) {
        const snappedLocalDeg = Math.round(localDegCCW / 5) * 5;
        const clampedDeg = p.mode360
          ? normalizeDeg360(snappedLocalDeg)
          : Math.max(0, Math.min(180, snappedLocalDeg));
        const rayRad = (-clampedDeg * Math.PI) / 180;
        const rayEndLocal = { x: Math.cos(rayRad) * R * 1.35, y: Math.sin(rayRad) * R * 1.35 };
        const rayEndWorld = rotateOffset(rayEndLocal.x, rayEndLocal.y, p.angleDeg);
        const proj = projectOntoSegment(
          px,
          py,
          p.x,
          p.y,
          p.x + rayEndWorld.x,
          p.y + rayEndWorld.y,
        );
        // Slightly tighter threshold for rays so they don't fight the rim
        if (proj.dist < Math.min(bestDist, tolerance * 0.72)) {
          bestDist = proj.dist;
          bestX = proj.x;
          bestY = proj.y;
          snappedTo = 'protractor-ray';
          guide = {
            kind: 'line',
            x1: p.x,
            y1: p.y,
            x2: p.x + rayEndWorld.x,
            y2: p.y + rayEndWorld.y,
            angleDeg: clampedDeg,
            label: `${clampedDeg}°`,
          };
        }
      }
    }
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
      guide = {
        kind: 'circle',
        x1: c.x,
        y1: c.y,
        radius: c.size,
        label: `r = ${formatCm(c.size)}`,
      };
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

  // Set Square 30-60° (right triangle with legs size and size*tan(60°)*0.65)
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

  return { x: bestX, y: bestY, snappedTo, guide };
}

// ---------- Shape Geometry Builders & Measurements ----------

export function buildSquareBounds(
  startX: number,
  startY: number,
  curX: number,
  curY: number,
): { x: number; y: number; width: number; height: number } {
  const dx = curX - startX;
  const dy = curY - startY;
  const side = Math.max(Math.abs(dx), Math.abs(dy));
  const x = dx >= 0 ? startX : startX - side;
  const y = dy >= 0 ? startY : startY - side;
  return { x, y, width: side, height: side };
}

export function buildCircleBounds(
  startX: number,
  startY: number,
  curX: number,
  curY: number,
): { x: number; y: number; width: number; height: number } {
  return buildSquareBounds(startX, startY, curX, curY);
}

export function buildTriangleVertices(
  startX: number,
  startY: number,
  curX: number,
  curY: number,
): Array<{ x: number; y: number }> {
  const minX = Math.min(startX, curX);
  const maxX = Math.max(startX, curX);
  const minY = Math.min(startY, curY);
  const maxY = Math.max(startY, curY);
  const top = { x: (minX + maxX) * 0.5, y: minY };
  const bottomRight = { x: maxX, y: maxY };
  const bottomLeft = { x: minX, y: maxY };
  return [top, bottomRight, bottomLeft];
}

export function getArrowHeadPoints(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  strokeWidth: number,
): { left: { x: number; y: number }; right: { x: number; y: number } } {
  const angle = Math.atan2(by - ay, bx - ax);
  const len = Math.hypot(bx - ax, by - ay);
  const headLen = Math.min(len * 0.42, Math.max(12, strokeWidth * 3.8));
  const spread = Math.PI / 6.2;
  return {
    left: {
      x: bx - headLen * Math.cos(angle - spread),
      y: by - headLen * Math.sin(angle - spread),
    },
    right: {
      x: bx - headLen * Math.cos(angle + spread),
      y: by - headLen * Math.sin(angle + spread),
    },
  };
}

export function computeCompassArcShape(params: {
  cx: number;
  cy: number;
  radius: number;
  startAngleDeg: number;
  sweepAngleDeg: number;
  color: string;
  strokeWidth: number;
  layerId: string;
  showMeasurements?: boolean;
  createId?: () => string;
}): ShapeObject {
  const makeId = params.createId ?? createOperationId;
  const r = Math.max(8, params.radius);
  const absSweep = Math.abs(params.sweepAngleDeg);
  const isFullCircle = absSweep >= 355;

  if (isFullCircle) {
    return {
      id: makeId(),
      kind: 'shape',
      shapeType: 'circle',
      x: params.cx - r,
      y: params.cy - r,
      width: r * 2,
      height: r * 2,
      color: params.color,
      strokeWidth: params.strokeWidth,
      fillColor: null,
      opacity: 1,
      rotation: 0,
      showMeasurements: params.showMeasurements,
      layerId: params.layerId,
      createdAtMs: Date.now(),
    };
  }

  return {
    id: makeId(),
    kind: 'shape',
    shapeType: 'arc',
    x: params.cx - r,
    y: params.cy - r,
    width: r * 2,
    height: r * 2,
    startAngleDeg: params.startAngleDeg,
    endAngleDeg: params.startAngleDeg + params.sweepAngleDeg,
    color: params.color,
    strokeWidth: params.strokeWidth,
    fillColor: null,
    opacity: 1,
    rotation: 0,
    showMeasurements: params.showMeasurements,
    layerId: params.layerId,
    createdAtMs: Date.now(),
  };
}

export interface ShapeMeasurementReadout {
  label: string;
  anchorX: number;
  anchorY: number;
}

export function formatShapeMeasurement(shape: ShapeObject): ShapeMeasurementReadout {
  if ((shape.shapeType === 'line' || shape.shapeType === 'arrow') && shape.vertices && shape.vertices.length >= 2) {
    const [a, b] = shape.vertices;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let deg = (-Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    const displayDeg = Math.round(deg) % 360;
    return {
      label: `${formatCm(len)} · ${displayDeg}°`,
      anchorX: (a.x + b.x) * 0.5,
      anchorY: (a.y + b.y) * 0.5 - 16,
    };
  }

  if (shape.shapeType === 'circle') {
    const r = Math.max(shape.width, shape.height) * 0.5;
    return {
      label: `r = ${formatCm(r)} · d = ${formatCm(r * 2)}`,
      anchorX: shape.x + shape.width * 0.5,
      anchorY: shape.y - 14,
    };
  }

  if (shape.shapeType === 'arc') {
    const r = Math.max(shape.width, shape.height) * 0.5;
    const sweep = Math.abs((shape.endAngleDeg ?? 90) - (shape.startAngleDeg ?? 0));
    return {
      label: `r = ${formatCm(r)} · ${Math.round(sweep)}°`,
      anchorX: shape.x + shape.width * 0.5,
      anchorY: shape.y - 14,
    };
  }

  if (shape.shapeType === 'ellipse') {
    return {
      label: `${formatCm(shape.width)} × ${formatCm(shape.height)}`,
      anchorX: shape.x + shape.width * 0.5,
      anchorY: shape.y - 14,
    };
  }

  if (shape.shapeType === 'triangle' && shape.vertices && shape.vertices.length >= 3) {
    const [v0, v1, v2] = shape.vertices;
    const s1 = Math.hypot(v1.x - v0.x, v1.y - v0.y);
    const s2 = Math.hypot(v2.x - v1.x, v2.y - v1.y);
    const s3 = Math.hypot(v0.x - v2.x, v0.y - v2.y);
    const b = getBounds(shape.vertices);
    return {
      label: `b ${formatCm(b.width)} × h ${formatCm(b.height)} (${worldToCm(s1).toFixed(1)}/${worldToCm(s2).toFixed(1)}/${worldToCm(s3).toFixed(1)})`,
      anchorX: (b.minX + b.maxX) * 0.5,
      anchorY: b.minY - 14,
    };
  }

  if (shape.shapeType === 'polygon' && shape.vertices && shape.vertices.length >= 3) {
    let perim = 0;
    for (let i = 0; i < shape.vertices.length; i += 1) {
      const a = shape.vertices[i];
      const b = shape.vertices[(i + 1) % shape.vertices.length];
      perim += Math.hypot(b.x - a.x, b.y - a.y);
    }
    const b = getBounds(shape.vertices);
    return {
      label: `${shape.vertices.length}-gon · P = ${formatCm(perim)}`,
      anchorX: (b.minX + b.maxX) * 0.5,
      anchorY: b.minY - 14,
    };
  }

  // Square / Rectangle
  return {
    label: `${formatCm(shape.width)} × ${formatCm(shape.height)}`,
    anchorX: shape.x + shape.width * 0.5,
    anchorY: shape.y - 14,
  };
}

// ---------- Geometric Shape Hit-Testing (Stroke & Area Eraser) ----------

function pointInPolygon(px: number, py: number, verts: ReadonlyArray<{ x: number; y: number }>): boolean {
  let inside = false;
  for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
    const xi = verts[i].x;
    const yi = verts[i].y;
    const xj = verts[j].x;
    const yj = verts[j].y;
    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function isAngleWithinArc(angleDeg: number, startDeg: number, endDeg: number): boolean {
  const sweep = endDeg - startDeg;
  if (Math.abs(sweep) >= 360) return true;
  if (sweep >= 0) {
    const rel = normalizeDeg360(angleDeg - startDeg);
    return rel <= sweep + 0.5;
  }
  const rel = normalizeDeg360(startDeg - angleDeg);
  return rel <= -sweep + 0.5;
}

/**
 * Accurate geometric hit-testing for ALL ShapeObject variants (line, arrow, rectangle,
 * square, triangle, circle, ellipse, polygon, arc) respecting stroke width, fill, and rotation.
 */
export function hitTestShape(
  shape: ShapeObject,
  wx: number,
  wy: number,
  radius: number,
): boolean {
  const threshold = Math.max(4, radius + shape.strokeWidth * 0.55);

  // Line / Arrow
  if (
    (shape.shapeType === 'line' || shape.shapeType === 'arrow') &&
    shape.vertices &&
    shape.vertices.length >= 2
  ) {
    const [a, b] = shape.vertices;
    if (projectOntoSegment(wx, wy, a.x, a.y, b.x, b.y).dist <= threshold) {
      return true;
    }
    if (shape.shapeType === 'arrow') {
      const head = getArrowHeadPoints(a.x, a.y, b.x, b.y, shape.strokeWidth);
      if (projectOntoSegment(wx, wy, b.x, b.y, head.left.x, head.left.y).dist <= threshold) {
        return true;
      }
      if (projectOntoSegment(wx, wy, b.x, b.y, head.right.x, head.right.y).dist <= threshold) {
        return true;
      }
    }
    return false;
  }

  // Polygon / Triangle with vertices
  if (
    (shape.shapeType === 'polygon' || shape.shapeType === 'triangle') &&
    shape.vertices &&
    shape.vertices.length >= 3
  ) {
    const verts = shape.vertices;
    for (let i = 0; i < verts.length; i += 1) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      if (projectOntoSegment(wx, wy, a.x, a.y, b.x, b.y).dist <= threshold) {
        return true;
      }
    }
    if (shape.fillColor && pointInPolygon(wx, wy, verts)) {
      return true;
    }
    return false;
  }

  // Transform test point into unrotated shape-local space around (shape.x, shape.y)
  let lx = wx - shape.x;
  let ly = wy - shape.y;
  if (shape.rotation) {
    const unrot = rotateOffset(lx, ly, -shape.rotation);
    lx = unrot.x;
    ly = unrot.y;
  }

  const w = shape.width;
  const h = shape.height;

  // Arc
  if (shape.shapeType === 'arc') {
    const r = Math.max(1, Math.max(w, h) * 0.5);
    const cx = w * 0.5;
    const cy = h * 0.5;
    const dx = lx - cx;
    const dy = ly - cy;
    const dist = Math.hypot(dx, dy);
    const startDeg = shape.startAngleDeg ?? 0;
    const endDeg = shape.endAngleDeg ?? 90;
    const angDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
    if (Math.abs(dist - r) <= threshold && isAngleWithinArc(angDeg, startDeg, endDeg)) {
      return true;
    }
    // Check endpoints of arc
    const sRad = (startDeg * Math.PI) / 180;
    const eRad = (endDeg * Math.PI) / 180;
    const sx = cx + Math.cos(sRad) * r;
    const sy = cy + Math.sin(sRad) * r;
    const ex = cx + Math.cos(eRad) * r;
    const ey = cy + Math.sin(eRad) * r;
    return Math.hypot(lx - sx, ly - sy) <= threshold || Math.hypot(lx - ex, ly - ey) <= threshold;
  }

  // Circle / Ellipse
  if (shape.shapeType === 'circle' || shape.shapeType === 'ellipse') {
    const rx = Math.max(1, w * 0.5);
    const ry = Math.max(1, h * 0.5);
    const dx = lx - rx;
    const dy = ly - ry;
    const nx = dx / rx;
    const ny = dy / ry;
    const norm = Math.hypot(nx, ny);
    if (shape.fillColor && norm <= 1) {
      return true;
    }
    if (norm < 1e-6) {
      return Math.min(rx, ry) <= threshold;
    }
    // First-order geometric distance from point to ellipse boundary
    const gradLen = Math.hypot(nx / rx, ny / ry);
    const approxDist = Math.abs(norm - 1) / Math.max(1e-6, gradLen);
    return approxDist <= threshold;
  }

  // Rectangle / Square (default fallback)
  const corners = [
    { x: 0, y: 0 },
    { x: w, y: 0 },
    { x: w, y: h },
    { x: 0, y: h },
  ];
  for (let i = 0; i < 4; i += 1) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    if (projectOntoSegment(lx, ly, a.x, a.y, b.x, b.y).dist <= threshold) {
      return true;
    }
  }
  if (shape.fillColor && lx >= 0 && lx <= w && ly >= 0 && ly <= h) {
    return true;
  }
  return false;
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
      const isTriangle = verts.length === 3;
      const shapeType: ShapeType = isTriangle ? 'triangle' : 'polygon';
      return {
        kind: shapeType,
        confidence: polyConfidence,
        shape: {
          id: makeId(),
          kind: 'shape',
          shapeType,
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


// ---------- Phase 4: Page Frame Helpers & Suggested Box Detection ----------

export interface RectBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Returns true if a drawn or selected rectangle/square is large enough to suggest
 * converting into an ordered Page Frame without overlapping an existing frame.
 */
export function isLargeBoxForPageSuggestion(
  shape: ShapeObject,
  existingFrames: ReadonlyArray<RectBounds> = [],
): boolean {
  if (shape.shapeType !== 'rectangle' && shape.shapeType !== 'square') return false;
  if (shape.width < 260 || shape.height < 200) return false;
  // Avoid re-suggesting if an existing frame already covers nearly the same box
  for (const f of existingFrames) {
    const ix1 = Math.max(shape.x, f.x);
    const iy1 = Math.max(shape.y, f.y);
    const ix2 = Math.min(shape.x + shape.width, f.x + f.width);
    const iy2 = Math.min(shape.y + shape.height, f.y + f.height);
    if (ix2 > ix1 && iy2 > iy1) {
      const interArea = (ix2 - ix1) * (iy2 - iy1);
      const shapeArea = shape.width * shape.height;
      if (interArea / shapeArea > 0.7) return false;
    }
  }
  return true;
}

export function rectsIntersect(a: RectBounds, b: RectBounds): boolean {
  return (
    a.x <= b.x + b.width &&
    a.x + a.width >= b.x &&
    a.y <= b.y + b.height &&
    a.y + a.height >= b.y
  );
}
