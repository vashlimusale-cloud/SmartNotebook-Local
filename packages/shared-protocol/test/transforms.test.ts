import { describe, expect, it } from 'vitest';
import {
  clampZoom,
  fitWorldRectToContainer,
  getPointsBounds,
  getVisibleWorldRect,
  MAX_ZOOM,
  MIN_ZOOM,
  screenToWorld,
  worldToScreen,
  zoomAroundScreenPoint,
} from '../src/transforms.js';

describe('coordinate transforms', () => {
  it('round-trips screen <-> world accurately under pan and zoom', () => {
    const viewport = { x: 142.5, y: -68.25, zoom: 1.75 };
    const screen = { x: 420, y: 310 };
    const world = screenToWorld(screen.x, screen.y, viewport);
    const back = worldToScreen(world.x, world.y, viewport);

    expect(back.x).toBeCloseTo(screen.x, 6);
    expect(back.y).toBeCloseTo(screen.y, 6);
  });

  it('clamps zoom to safe bounds', () => {
    expect(clampZoom(0.01)).toBe(MIN_ZOOM);
    expect(clampZoom(100)).toBe(MAX_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(2)).toBe(2);
  });

  it('keeps the anchor world point fixed when zooming around a screen point', () => {
    const vp = { x: 50, y: 80, zoom: 1.2 };
    const anchorX = 360;
    const anchorY = 240;

    const before = screenToWorld(anchorX, anchorY, vp);
    const zoomed = zoomAroundScreenPoint(vp, anchorX, anchorY, 2.4);
    const after = screenToWorld(anchorX, anchorY, zoomed);

    expect(zoomed.zoom).toBe(2.4);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  it('computes visible world rect consistently', () => {
    const vp = { x: -100, y: 50, zoom: 2 };
    const rect = getVisibleWorldRect(vp, 800, 600);
    expect(rect).toEqual({
      x: 50,
      y: -25,
      width: 400,
      height: 300,
    });
  });

  it('fits a world rectangle centered inside a container with padding', () => {
    const vp = fitWorldRectToContainer({ x: 0, y: 0, width: 1000, height: 500 }, 1200, 800, 100);
    expect(vp.zoom).toBeCloseTo(1, 6);
    expect(vp.x).toBeCloseTo(100, 6);
    expect(vp.y).toBeCloseTo(150, 6);
  });

  it('computes padded bounds for ink points', () => {
    expect(getPointsBounds([])).toBeNull();
    expect(
      getPointsBounds(
        [
          { x: 10, y: 20, p: 0.5 },
          { x: -5, y: 40, p: 0.8 },
        ],
        4,
      ),
    ).toEqual({
      minX: -9,
      minY: 16,
      maxX: 14,
      maxY: 44,
    });
  });
});
