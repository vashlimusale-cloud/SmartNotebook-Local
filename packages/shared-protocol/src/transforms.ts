import type { InkPoint, ViewportState } from './schemas.js';

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * Converts a screen-space pixel position (relative to the canvas top-left)
 * into world-space coordinates given the active viewport pan & zoom.
 */
export function screenToWorld(
  screenX: number,
  screenY: number,
  viewport: ViewportState,
): { x: number; y: number } {
  const z = clampZoom(viewport.zoom);
  return {
    x: (screenX - viewport.x) / z,
    y: (screenY - viewport.y) / z,
  };
}

/**
 * Converts a world-space coordinate into screen-space pixel position.
 */
export function worldToScreen(
  worldX: number,
  worldY: number,
  viewport: ViewportState,
): { x: number; y: number } {
  const z = clampZoom(viewport.zoom);
  return {
    x: worldX * z + viewport.x,
    y: worldY * z + viewport.y,
  };
}

/**
 * Zooms the viewport around a fixed anchor point in screen space
 * so the world coordinate directly underneath the cursor/pinch stays stationary.
 */
export function zoomAroundScreenPoint(
  viewport: ViewportState,
  anchorScreenX: number,
  anchorScreenY: number,
  nextZoomRaw: number,
): ViewportState {
  const nextZoom = clampZoom(nextZoomRaw);
  const worldAnchor = screenToWorld(anchorScreenX, anchorScreenY, viewport);
  return {
    x: anchorScreenX - worldAnchor.x * nextZoom,
    y: anchorScreenY - worldAnchor.y * nextZoom,
    zoom: nextZoom,
  };
}

/**
 * Computes a viewport that centers and fits a world rectangle inside a container.
 */
export function fitWorldRectToContainer(
  worldRect: { x: number; y: number; width: number; height: number },
  containerWidth: number,
  containerHeight: number,
  paddingPx = 16,
): ViewportState {
  const usableW = Math.max(1, containerWidth - paddingPx * 2);
  const usableH = Math.max(1, containerHeight - paddingPx * 2);
  const zoom = clampZoom(Math.min(usableW / worldRect.width, usableH / worldRect.height));
  return {
    x: (containerWidth - worldRect.width * zoom) / 2 - worldRect.x * zoom,
    y: (containerHeight - worldRect.height * zoom) / 2 - worldRect.y * zoom,
    zoom,
  };
}

/**
 * Returns the visible world-space bounding box for a given viewport and container size.
 */
export function getVisibleWorldRect(
  viewport: ViewportState,
  containerWidth: number,
  containerHeight: number,
): { x: number; y: number; width: number; height: number } {
  const topLeft = screenToWorld(0, 0, viewport);
  const bottomRight = screenToWorld(containerWidth, containerHeight, viewport);
  return {
    x: topLeft.x,
    y: topLeft.y,
    width: bottomRight.x - topLeft.x,
    height: bottomRight.y - topLeft.y,
  };
}

export interface WorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function getPointsBounds(points: readonly InkPoint[], padding = 0): WorldBounds | null {
  if (points.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }

  return {
    minX: minX - padding,
    minY: minY - padding,
    maxX: maxX + padding,
    maxY: maxY + padding,
  };
}
