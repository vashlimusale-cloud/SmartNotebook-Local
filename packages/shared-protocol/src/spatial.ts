import RBush from 'rbush';
import {
  getImageBBox,
  getShapeBBox,
  getStrokeBBox,
  getTextBBox,
  type BBox,
} from './objectTransform.js';
import type { ImageObject, ShapeObject, StrokeRecord, TextObject } from './schemas.js';

export type SelectableKind = 'stroke' | 'text' | 'image' | 'shape';

export interface SpatialItem extends BBox {
  id: string;
  kind: SelectableKind;
  layerId: string;
}

export interface Point2D {
  x: number;
  y: number;
}

export function isPointInPolygon(px: number, py: number, polygon: readonly Point2D[]): boolean {
  if (polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;

    const intersect =
      yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function getPolygonBBox(polygon: readonly Point2D[]): BBox | null {
  if (polygon.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of polygon) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * High-speed R-tree spatial index backed by `rbush` (MIT)
 * covering strokes, text boxes, images, and exact geometric shapes.
 */
export class SpatialIndex {
  private readonly tree = new RBush<SpatialItem>();
  private readonly strokeMap = new Map<string, StrokeRecord>();
  private readonly shapeMap = new Map<string, ShapeObject>();

  rebuild(
    strokes: readonly StrokeRecord[],
    texts: readonly TextObject[],
    images: readonly ImageObject[],
    defaultLayerId = 'layer-notes',
    shapes: readonly ShapeObject[] = [],
  ): void {
    this.tree.clear();
    this.strokeMap.clear();
    this.shapeMap.clear();

    const items: SpatialItem[] = [];
    for (const s of strokes) {
      if (!s.committed) continue;
      this.strokeMap.set(s.id, s);
      const b = getStrokeBBox(s);
      items.push({ ...b, id: s.id, kind: 'stroke', layerId: s.layerId ?? defaultLayerId });
    }
    for (const t of texts) {
      const b = getTextBBox(t);
      items.push({ ...b, id: t.id, kind: 'text', layerId: t.layerId });
    }
    for (const img of images) {
      const b = getImageBBox(img);
      items.push({ ...b, id: img.id, kind: 'image', layerId: img.layerId });
    }
    for (const sh of shapes) {
      this.shapeMap.set(sh.id, sh);
      const b = getShapeBBox(sh);
      items.push({ ...b, id: sh.id, kind: 'shape', layerId: sh.layerId });
    }

    if (items.length > 0) {
      this.tree.load(items);
    }
  }

  queryRect(box: BBox, allowedLayerIds?: ReadonlySet<string>): SpatialItem[] {
    const candidates = this.tree.search(box);
    if (!allowedLayerIds) return candidates;
    return candidates.filter((c) => allowedLayerIds.has(c.layerId));
  }

  queryPoint(x: number, y: number, tolerance = 6, allowedLayerIds?: ReadonlySet<string>): SpatialItem[] {
    return this.queryRect(
      { minX: x - tolerance, minY: y - tolerance, maxX: x + tolerance, maxY: y + tolerance },
      allowedLayerIds,
    );
  }

  queryLasso(polygon: readonly Point2D[], allowedLayerIds?: ReadonlySet<string>): SpatialItem[] {
    const polyBox = getPolygonBBox(polygon);
    if (!polyBox || polygon.length < 3) return [];

    const candidates = this.queryRect(polyBox, allowedLayerIds);
    const hits: SpatialItem[] = [];

    for (const item of candidates) {
      if (item.kind === 'stroke') {
        const s = this.strokeMap.get(item.id);
        if (!s) continue;
        let inside = false;
        for (const pt of s.points) {
          if (isPointInPolygon(pt.x, pt.y, polygon)) {
            inside = true;
            break;
          }
        }
        if (inside) hits.push(item);
      } else if (item.kind === 'shape') {
        const sh = this.shapeMap.get(item.id);
        const testPts = sh?.vertices && sh.vertices.length > 0
          ? sh.vertices
          : [
              { x: (item.minX + item.maxX) * 0.5, y: (item.minY + item.maxY) * 0.5 },
              { x: item.minX, y: item.minY },
              { x: item.maxX, y: item.minY },
              { x: item.maxX, y: item.maxY },
              { x: item.minX, y: item.maxY },
            ];
        if (testPts.some((p) => isPointInPolygon(p.x, p.y, polygon))) hits.push(item);
      } else {
        const cx = (item.minX + item.maxX) * 0.5;
        const cy = (item.minY + item.maxY) * 0.5;
        const testPts = [
          { x: cx, y: cy },
          { x: item.minX, y: item.minY },
          { x: item.maxX, y: item.minY },
          { x: item.maxX, y: item.maxY },
          { x: item.minX, y: item.maxY },
        ];
        if (testPts.some((p) => isPointInPolygon(p.x, p.y, polygon))) hits.push(item);
      }
    }

    return hits;
  }
}
