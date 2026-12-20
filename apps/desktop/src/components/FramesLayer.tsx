import { Group, Layer, Line, Rect, Text } from 'react-konva';
import type { FrameObject } from '@smartnotebook/shared-protocol';

export interface FramesLayerProps {
  frames: FrameObject[];
  activeFrameId: string | null;
  focusMaskEnabled: boolean;
  presentationMode?: boolean;
  interactive?: boolean;
  onSelectFrame?: (frameId: string) => void;
  onUpdateFrame?: (frame: FrameObject) => void;
}

function FrameBackgroundPattern({ frame }: { frame: FrameObject }) {
  if (frame.background === 'plain') return null;

  if (frame.background === 'ruled') {
    const lines: React.ReactNode[] = [];
    const step = 36;
    for (let y = step; y < frame.height; y += step) {
      lines.push(
        <Line
          key={`rh-${y}`}
          points={[0, y, frame.width, y]}
          stroke="#dbeafe"
          strokeWidth={1}
          listening={false}
        />,
      );
    }
    lines.push(
      <Line
        key="rm"
        points={[72, 0, 72, frame.height]}
        stroke="#fecaca"
        strokeWidth={1.25}
        listening={false}
      />,
    );
    return <>{lines}</>;
  }

  // Graph template: 25-unit (0.5 cm) minor grid + 50-unit (1 cm) major grid
  const lines: React.ReactNode[] = [];
  const minor = 25;
  for (let x = minor; x < frame.width; x += minor) {
    const major = x % 50 === 0;
    lines.push(
      <Line
        key={`gv-${x}`}
        points={[x, 0, x, frame.height]}
        stroke={major ? '#cbd5e1' : '#e2e8f0'}
        strokeWidth={major ? 1 : 0.6}
        listening={false}
      />,
    );
  }
  for (let y = minor; y < frame.height; y += minor) {
    const major = y % 50 === 0;
    lines.push(
      <Line
        key={`gh-${y}`}
        points={[0, y, frame.width, y]}
        stroke={major ? '#cbd5e1' : '#e2e8f0'}
        strokeWidth={major ? 1 : 0.6}
        listening={false}
      />,
    );
  }
  return <>{lines}</>;
}

/**
 * Renders ordered Page Frames with per-page Plain/Ruled/Graph templates
 * and interactive move/resize handles beneath the ink layers.
 */
export function FramesUnderlayLayer({
  frames,
  activeFrameId,
  presentationMode = false,
  interactive = true,
  onSelectFrame,
  onUpdateFrame,
}: FramesLayerProps) {
  if (frames.length === 0) return null;
  const sorted = [...frames].sort((a, b) => a.order - b.order);

  return (
    <Layer listening={interactive && !presentationMode}>
      {sorted.map((frame, index) => {
        const isActive = frame.id === activeFrameId;
        return (
          <Group key={frame.id} x={frame.x} y={frame.y}>
            {/* Crisp Page Paper Card */}
            <Rect
              x={0}
              y={0}
              width={frame.width}
              height={frame.height}
              fill="#ffffff"
              cornerRadius={4}
              shadowColor="rgba(15, 23, 42, 0.16)"
              shadowBlur={isActive ? 24 : 14}
              shadowOffsetY={4}
              stroke={isActive ? '#2563eb' : '#cbd5e1'}
              strokeWidth={isActive ? 2.5 : 1.5}
              listening={false}
            />

            {/* Per-Page Paper Template clipped strictly inside the page */}
            <Group
              clipX={0}
              clipY={0}
              clipWidth={frame.width}
              clipHeight={frame.height}
              listening={false}
            >
              <FrameBackgroundPattern frame={frame} />
            </Group>

            {/* Draggable Header Pill above Page Frame (hidden in Presentation Mode) */}
            {!presentationMode && (
              <Group
                x={0}
                y={-30}
                draggable={interactive && Boolean(onUpdateFrame)}
                onClick={() => onSelectFrame?.(frame.id)}
                onTap={() => onSelectFrame?.(frame.id)}
                onDragEnd={(e) => {
                  if (!onUpdateFrame) return;
                  const dx = e.target.x();
                  const dy = e.target.y() + 30;
                  e.target.position({ x: 0, y: -30 });
                  if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
                    onUpdateFrame({
                      ...frame,
                      x: Math.round(frame.x + dx),
                      y: Math.round(frame.y + dy),
                    });
                  }
                }}
              >
                <Rect
                  x={0}
                  y={0}
                  width={Math.min(frame.width, 280)}
                  height={24}
                  cornerRadius={8}
                  fill={isActive ? '#2563eb' : '#0f172a'}
                  opacity={isActive ? 0.96 : 0.78}
                />
                <Text
                  x={9}
                  y={6}
                  text={`P${index + 1} · ${frame.title} (${frame.sizePreset.toUpperCase()})`}
                  fontSize={12}
                  fontStyle="bold"
                  fill="#ffffff"
                  listening={false}
                />
              </Group>
            )}

            {/* Bottom-Right Corner Resize Handle (active frame, non-presentation) */}
            {interactive && !presentationMode && isActive && onUpdateFrame && (
              <Rect
                x={frame.width - 14}
                y={frame.height - 14}
                width={18}
                height={18}
                cornerRadius={4}
                fill="#2563eb"
                stroke="#ffffff"
                strokeWidth={2}
                draggable
                onDragEnd={(e) => {
                  const newW = Math.max(260, Math.round(e.target.x() + 14));
                  const newH = Math.max(200, Math.round(e.target.y() + 14));
                  e.target.position({ x: newW - 14, y: newH - 14 });
                  onUpdateFrame({
                    ...frame,
                    width: newW,
                    height: newH,
                    sizePreset: 'custom',
                  });
                }}
              />
            )}
          </Group>
        );
      })}
    </Layer>
  );
}

/**
 * Focus Mask Overlay Layer: dims the infinite canvas area outside the active page frame
 * without deleting or modifying any outside strokes/objects.
 */
export function FocusMaskOverlayLayer({
  frames,
  activeFrameId,
  focusMaskEnabled,
}: Pick<FramesLayerProps, 'frames' | 'activeFrameId' | 'focusMaskEnabled'>) {
  if (!focusMaskEnabled || !activeFrameId) return null;
  const active = frames.find((f) => f.id === activeFrameId);
  if (!active) return null;

  const EXT = 60000;
  const maskFill = 'rgba(15, 23, 42, 0.56)';

  return (
    <Layer listening={false}>
      {/* Top */}
      <Rect x={-EXT} y={-EXT} width={EXT * 2} height={active.y + EXT} fill={maskFill} />
      {/* Bottom */}
      <Rect
        x={-EXT}
        y={active.y + active.height}
        width={EXT * 2}
        height={EXT}
        fill={maskFill}
      />
      {/* Left */}
      <Rect
        x={-EXT}
        y={active.y}
        width={active.x + EXT}
        height={active.height}
        fill={maskFill}
      />
      {/* Right */}
      <Rect
        x={active.x + active.width}
        y={active.y}
        width={EXT}
        height={active.height}
        fill={maskFill}
      />
      {/* Crisp focus border */}
      <Rect
        x={active.x}
        y={active.y}
        width={active.width}
        height={active.height}
        stroke="#3b82f6"
        strokeWidth={2}
      />
    </Layer>
  );
}
