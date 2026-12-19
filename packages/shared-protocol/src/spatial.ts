import RBush from 'rbush';
import {
  getImageBBox,
  getStrokeBBox,
  getTextBBox,
  type BBox,
} from './objectTransform.js';
import type { ImageObject, StrokeRecord, TextObject } from './schemas.js';

export type SelectableKind = 'stroke' | 'text' | 'image';

export interface SpatialItem extends BBox {
  id: string;
  kind: SelectableKind;
  layerId: string;
}

export interface Point2D {
  x: number;
  y: number;
}

/**
 * Standard ray-casting point-in-polygon check.
 */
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
 * for instant lasso selection, marquee selection, and point hit-testing
 * even with thousands of strokes, texts, and images.
 */
export class SpatialIndex {
  private readonly tree = new RBush<SpatialItem>();
  private readonly strokeMap = new Map<string, StrokeRecord>();
  private readonly textMap = new Map<string, TextObject>();
  private readonly imageMap = new Map<string, ImageObject>();

  rebuild(
    strokes: readonly StrokeRecord[],
    texts: readonly TextObject[],
    images: readonly ImageObject[],
    defaultLayerId = 'layer-notes',
  ): void {
    this.tree.clear();
    this.strokeMap.clear();
    this.textMap.clear();
    this.imageMap.clear();

    const items: SpatialItem[] = [];
    for (const s of strokes) {
      if (!s.committed) continue;
      this.strokeMap.set(s.id, s);
      const b = getStrokeBBox(s);
      items.push({ ...b, id: s.id, kind: 'stroke', layerId: s.layerId ?? defaultLayerId });
    }
    for (const t of texts) {
      this.textMap.set(t.id, t);
      const b = getTextBBox(t);
      items.push({ ...b, id: t.id, kind: 'text', layerId: t.layerId });
    }
    for (const img of images) {
      this.imageMap.set(img.id, img);
      const b = getImageBBox(img);
      items.push({ ...b, id: img.id, kind: 'image', layerId: img.layerId });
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

  /**
   * Broad-phase R-tree query followed by exact point-in-polygon narrow phase.
   * Strokes match if any vertex is inside the lasso loop; texts/images match if
   * their center or any corner lies inside the lasso loop.
   */
  queryLasso(polygon: readonly Point2D[], allowedLayerIds?: ReadonlySet<string>): SpatialItem[] {
    const polyBox = getPolygonBBox(polygon);
    if (!polyBox || polygon.length < 3) return [];

    const candidates = this.queryRect(polyBox, allowedLayerIds);
    const hits: SpatialItem[] = [];

    for (const item of candidates) {
      if (item.kind === 'stroke') {
        const s = this.strokeMap.get(item.id);
        if (!s) continue;
        // Sample stroke points densely for accurate selection
        let inside = false;
        for (const pt of s.points) {
          if (isPointInPolygon(pt.x, pt.y, polygon)) {
            inside = true;
            break;
          }
        }
        if (inside) hits.push(item);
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
        if (testPts.some((p) => isPointInPolygon(p.x, p.y, polygon))) {
          hits.push(item);
        }
      }
    }

    return hits;
  }
}
