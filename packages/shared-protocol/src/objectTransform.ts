import type {
  AffineTransform,
  ImageObject,
  InkPoint,
  ShapeObject,
  StrokeRecord,
  TextObject,
} from './schemas.js';

/**
 * Applies a deterministic affine transform around (anchorX, anchorY):
 *   1. Scale relative to anchor
 *   2. Rotate by rotationDeg around anchor
 *   3. Translate by (dx, dy)
 */
export function applyTransformToXY(
  x: number,
  y: number,
  tx: AffineTransform,
): { x: number; y: number } {
  const relX = (x - tx.anchorX) * tx.scaleX;
  const relY = (y - tx.anchorY) * tx.scaleY;
  const rad = (tx.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: tx.anchorX + relX * cos - relY * sin + tx.dx,
    y: tx.anchorY + relX * sin + relY * cos + tx.dy,
  };
}

export function applyTransformToPoint(pt: InkPoint, tx: AffineTransform): InkPoint {
  const moved = applyTransformToXY(pt.x, pt.y, tx);
  return { ...pt, x: moved.x, y: moved.y };
}

export function applyTransformToStroke(stroke: StrokeRecord, tx: AffineTransform): StrokeRecord {
  const avgScale = (Math.abs(tx.scaleX) + Math.abs(tx.scaleY)) * 0.5;
  return {
    ...stroke,
    size: Math.max(0.75, Math.min(120, stroke.size * avgScale)),
    points: stroke.points.map((p) => applyTransformToPoint(p, tx)),
  };
}

export function applyTransformToText(text: TextObject, tx: AffineTransform): TextObject {
  const origin = applyTransformToXY(text.x, text.y, tx);
  const avgScale = (Math.abs(tx.scaleX) + Math.abs(tx.scaleY)) * 0.5;
  return {
    ...text,
    x: origin.x,
    y: origin.y,
    width: Math.max(40, text.width * Math.abs(tx.scaleX)),
    fontSize: Math.max(8, Math.min(160, text.fontSize * avgScale)),
    rotation: (text.rotation ?? 0) + tx.rotationDeg,
  };
}

export function applyTransformToImage(img: ImageObject, tx: AffineTransform): ImageObject {
  const origin = applyTransformToXY(img.x, img.y, tx);
  return {
    ...img,
    x: origin.x,
    y: origin.y,
    width: Math.max(20, img.width * Math.abs(tx.scaleX)),
    height: Math.max(20, img.height * Math.abs(tx.scaleY)),
    rotation: (img.rotation ?? 0) + tx.rotationDeg,
  };
}

export function applyTransformToShape(shape: ShapeObject, tx: AffineTransform): ShapeObject {
  const avgScale = (Math.abs(tx.scaleX) + Math.abs(tx.scaleY)) * 0.5;
  if (shape.vertices && shape.vertices.length > 0) {
    const verts = shape.vertices.map((v) => applyTransformToXY(v.x, v.y, tx));
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const v of verts) {
      if (v.x < minX) minX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.x > maxX) maxX = v.x;
      if (v.y > maxY) maxY = v.y;
    }
    return {
      ...shape,
      x: minX,
      y: minY,
      width: Math.max(0, maxX - minX),
      height: Math.max(0, maxY - minY),
      vertices: verts,
      strokeWidth: Math.max(0.75, Math.min(120, shape.strokeWidth * avgScale)),
    };
  }

  const origin = applyTransformToXY(shape.x, shape.y, tx);
  return {
    ...shape,
    x: origin.x,
    y: origin.y,
    width: Math.max(4, shape.width * Math.abs(tx.scaleX)),
    height: Math.max(4, shape.height * Math.abs(tx.scaleY)),
    rotation: (shape.rotation ?? 0) + tx.rotationDeg,
    strokeWidth: Math.max(0.75, Math.min(120, shape.strokeWidth * avgScale)),
  };
}

export interface BBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function estimateTextHeight(text: Pick<TextObject, 'text' | 'fontSize' | 'width'>): number {
  const lines = text.text.split(/\r?\n/);
  const charsPerLine = Math.max(4, Math.floor(text.width / (text.fontSize * 0.56)));
  let totalLines = 0;
  for (const line of lines) {
    totalLines += Math.max(1, Math.ceil(line.length / charsPerLine));
  }
  return Math.max(text.fontSize * 1.4, totalLines * text.fontSize * 1.32);
}

export function getRotatedRectBounds(
  x: number,
  y: number,
  width: number,
  height: number,
  rotationDeg = 0,
): BBox {
  if (!rotationDeg) {
    return { minX: x, minY: y, maxX: x + width, maxY: y + height };
  }
  const rad = (rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const corners = [
    { x, y },
    { x: x + width * cos, y: y + width * sin },
    { x: x - height * sin, y: y + height * cos },
    { x: x + width * cos - height * sin, y: y + width * sin + height * cos },
  ];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  return { minX, minY, maxX, maxY };
}

export function getStrokeBBox(stroke: StrokeRecord): BBox {
  const pad = stroke.tool === 'highlighter' ? stroke.size * 1.1 : stroke.size * 0.6;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of stroke.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  if (!Number.isFinite(minX)) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

export function getTextBBox(text: TextObject): BBox {
  const h = estimateTextHeight(text);
  return getRotatedRectBounds(text.x, text.y, text.width, h, text.rotation ?? 0);
}

export function getImageBBox(img: ImageObject): BBox {
  return getRotatedRectBounds(img.x, img.y, img.width, img.height, img.rotation ?? 0);
}

export function getShapeBBox(shape: ShapeObject): BBox {
  const pad = shape.strokeWidth * 0.6;
  if (shape.vertices && shape.vertices.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const v of shape.vertices) {
      if (v.x < minX) minX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.x > maxX) maxX = v.x;
      if (v.y > maxY) maxY = v.y;
    }
    return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
  }
  const b = getRotatedRectBounds(shape.x, shape.y, shape.width, shape.height, shape.rotation ?? 0);
  return { minX: b.minX - pad, minY: b.minY - pad, maxX: b.maxX + pad, maxY: b.maxY + pad };
}

export function unionBBoxes(boxes: readonly BBox[]): BBox | null {
  if (boxes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of boxes) {
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY };
}
