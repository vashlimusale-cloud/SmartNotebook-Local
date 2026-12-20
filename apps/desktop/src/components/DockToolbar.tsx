import {
  ArrowUpRight,
  Circle,
  Compass,
  Crosshair,
  Eraser,
  Grid3X3,
  Hand,
  Hexagon,
  Highlighter,
  ImagePlus,
  Lasso,
  Minus,
  Pencil,
  PenTool,
  RectangleHorizontal,
  Redo2,
  Ruler,
  Scissors,
  Shapes,
  Sparkles,
  Square,
  Triangle,
  Type,
  Undo2,
} from 'lucide-react';
import type {
  ActiveTool,
  InkStyle,
  InstrumentId,
  InstrumentsState,
  SnappingSettings,
} from '@smartnotebook/shared-protocol';

export type DockTab = 'write' | 'erase' | 'shapes' | 'geometry' | 'select' | null;

export const COLOR_PALETTE = [
  '#0f172a',
  '#2563eb',
  '#dc2626',
  '#059669',
  '#7c3aed',
  '#d97706',
  '#0891b2',
  '#db2777',
] as const;

export interface DockToolbarProps {
  activeTool: ActiveTool;
  onSelectTool: (tool: ActiveTool) => void;
  openTab: DockTab;
  onChangeOpenTab: (tab: DockTab) => void;
  color: string;
  onChangeColor: (color: string) => void;
  size: number;
  onChangeSize: (size: number) => void;
  inkStyle: InkStyle;
  onChangeInkStyle: (style: InkStyle) => void;
  instruments: InstrumentsState;
  onToggleInstrument: (id: InstrumentId) => void;
  snapping: SnappingSettings;
  onUpdateSnapping: (patch: Partial<SnappingSettings>) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onTriggerImageImport: () => void;
  compact?: boolean;
}

const SHAPE_TOOLS: Array<{
  id: ActiveTool;
  label: string;
  renderIcon: () => React.ReactNode;
}> = [
  { id: 'shape-line', label: 'Line', renderIcon: () => <Minus size={18} /> },
  { id: 'shape-arrow', label: 'Arrow', renderIcon: () => <ArrowUpRight size={18} /> },
  { id: 'shape-square', label: 'Square', renderIcon: () => <Square size={17} /> },
  { id: 'shape-rect', label: 'Rect', renderIcon: () => <RectangleHorizontal size={18} /> },
  { id: 'shape-triangle', label: 'Triangle', renderIcon: () => <Triangle size={17} /> },
  { id: 'shape-circle', label: 'Circle', renderIcon: () => <Circle size={17} /> },
  {
    id: 'shape-ellipse',
    label: 'Ellipse',
    renderIcon: () => (
      <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9">
        <ellipse cx="10" cy="10" rx="8" ry="5" />
      </svg>
    ),
  },
  { id: 'shape-polygon', label: 'Polygon', renderIcon: () => <Hexagon size={17} /> },
];

const INSTRUMENT_ITEMS: Array<{ id: InstrumentId; label: string; short: string }> = [
  { id: 'ruler', label: 'Ruler', short: 'Ruler' },
  { id: 'protractor', label: 'Protractor', short: 'Protractor' },
  { id: 'compass', label: 'Compass', short: 'Compass' },
  { id: 'setSquare45', label: 'Set Sq 45°', short: '45° Sq' },
  { id: 'setSquare3060', label: 'Set Sq 30–60°', short: '30–60°' },
];

export function DockToolbar({
  activeTool,
  onSelectTool,
  openTab,
  onChangeOpenTab,
  color,
  onChangeColor,
  size,
  onChangeSize,
  inkStyle,
  onChangeInkStyle,
  instruments,
  onToggleInstrument,
  snapping,
  onUpdateSnapping,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onTriggerImageImport,
  compact = false,
}: DockToolbarProps) {
  const isWriteActive =
    activeTool === 'pen' || activeTool === 'pencil' || activeTool === 'highlighter';
  const isEraseActive = activeTool === 'eraser' || activeTool === 'area-eraser';
  const isShapeActive = activeTool.startsWith('shape-');
  const isSelectActive =
    activeTool === 'lasso' ||
    activeTool === 'pointer' ||
    activeTool === 'pan' ||
    activeTool === 'text';
  const anyInstrumentVisible = Object.values(instruments).some((inst) => inst.visible);

  const toggleTab = (tab: Exclude<DockTab, null>, defaultTool?: ActiveTool) => {
    if (openTab === tab) {
      onChangeOpenTab(null);
      return;
    }
    if (defaultTool) {
      if (tab === 'write' && !isWriteActive) onSelectTool(defaultTool);
      if (tab === 'erase' && !isEraseActive) onSelectTool(defaultTool);
      if (tab === 'shapes' && !isShapeActive) onSelectTool(defaultTool);
    }
    onChangeOpenTab(tab);
  };

  return (
    <div className={`sn-dock-shell ${compact ? 'sn-dock-shell-compact' : ''}`}>
      {/* SMART FLOATING POPOVER TRAY ABOVE DOCK */}
      {openTab && (
        <div
          className="sn-dock-popover"
          role="dialog"
          aria-label={`${openTab} options`}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {openTab === 'write' && (
            <div className="sn-pop-stack">
              <div className="sn-pop-row">
                <button
                  type="button"
                  className={`sn-pop-chip ${activeTool === 'pen' ? 'active' : ''}`}
                  onClick={() => onSelectTool('pen')}
                >
                  <PenTool size={15} /> Pen
                </button>
                <button
                  type="button"
                  className={`sn-pop-chip ${activeTool === 'pencil' ? 'active' : ''}`}
                  onClick={() => onSelectTool('pencil')}
                >
                  <Pencil size={15} /> Pencil
                </button>
                <button
                  type="button"
                  className={`sn-pop-chip ${activeTool === 'highlighter' ? 'active' : ''}`}
                  onClick={() => onSelectTool('highlighter')}
                >
                  <Highlighter size={15} /> Highlight
                </button>
              </div>

              <div className="sn-pop-colors">
                {COLOR_PALETTE.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className={`sn-swatch ${color === hex ? 'active' : ''}`}
                    style={{ background: hex }}
                    onClick={() => onChangeColor(hex)}
                    aria-label={`Color ${hex}`}
                  />
                ))}
              </div>

              <div className="sn-pop-slider-row">
                <span className="sn-pop-label">Size {size}px</span>
                <input
                  type="range"
                  min={1}
                  max={28}
                  value={size}
                  onChange={(e) => onChangeSize(Number(e.target.value))}
                />
                <button
                  type="button"
                  className={`sn-pop-mini ${inkStyle === 'smooth' ? 'active' : ''}`}
                  onClick={() => onChangeInkStyle(inkStyle === 'crisp' ? 'smooth' : 'crisp')}
                  title="Switch between Crisp vector and Smooth brush ink"
                >
                  {inkStyle === 'crisp' ? 'Crisp' : 'Smooth'}
                </button>
              </div>
            </div>
          )}

          {openTab === 'erase' && (
            <div className="sn-pop-stack">
              <div className="sn-pop-row">
                <button
                  type="button"
                  className={`sn-pop-chip ${activeTool === 'eraser' ? 'active' : ''}`}
                  onClick={() => onSelectTool('eraser')}
                >
                  <Eraser size={15} /> Stroke &amp; Shape Eraser
                </button>
                <button
                  type="button"
                  className={`sn-pop-chip ${activeTool === 'area-eraser' ? 'active' : ''}`}
                  onClick={() => onSelectTool('area-eraser')}
                >
                  <Scissors size={15} /> Area Eraser
                </button>
              </div>
              <div className="sn-pop-slider-row">
                <span className="sn-pop-label">Radius {Math.max(8, size * 2)}px</span>
                <input
                  type="range"
                  min={3}
                  max={32}
                  value={size}
                  onChange={(e) => onChangeSize(Number(e.target.value))}
                />
              </div>
            </div>
          )}

          {openTab === 'shapes' && (
            <div className="sn-pop-stack">
              <div className="sn-pop-shape-grid">
                {SHAPE_TOOLS.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    className={`sn-pop-shape-btn ${activeTool === st.id ? 'active' : ''}`}
                    onClick={() => {
                      onSelectTool(st.id);
                      onChangeOpenTab(null);
                    }}
                  >
                    {st.renderIcon()}
                    <span>{st.label}</span>
                  </button>
                ))}
              </div>
              <div className="sn-pop-row sn-pop-toggles">
                <button
                  type="button"
                  className={`sn-pop-toggle ${snapping.smartShapeSuggest ? 'active' : ''}`}
                  onClick={() =>
                    onUpdateSnapping({ smartShapeSuggest: !snapping.smartShapeSuggest })
                  }
                >
                  <Sparkles size={14} /> Smart Shape: {snapping.smartShapeSuggest ? 'On' : 'Off'}
                </button>
                <button
                  type="button"
                  className={`sn-pop-toggle ${snapping.pinMeasurements ? 'active' : ''}`}
                  onClick={() =>
                    onUpdateSnapping({ pinMeasurements: !snapping.pinMeasurements })
                  }
                >
                  <Ruler size={14} /> Pin Labels: {snapping.pinMeasurements ? 'On' : 'Off'}
                </button>
              </div>
            </div>
          )}

          {openTab === 'geometry' && (
            <div className="sn-pop-stack">
              <div className="sn-pop-geo-grid">
                {INSTRUMENT_ITEMS.map((item) => {
                  const active = instruments[item.id].visible;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`sn-pop-chip ${active ? 'active' : ''}`}
                      onClick={() => onToggleInstrument(item.id)}
                    >
                      {item.id === 'compass' ? <Compass size={14} /> : <Ruler size={14} />}
                      {compact ? item.short : item.label}
                    </button>
                  );
                })}
              </div>
              <div className="sn-pop-row sn-pop-toggles">
                <button
                  type="button"
                  className={`sn-pop-toggle ${snapping.gridSnap ? 'active' : ''}`}
                  onClick={() => onUpdateSnapping({ gridSnap: !snapping.gridSnap })}
                >
                  <Grid3X3 size={14} /> Grid Snap: {snapping.gridSnap ? 'On' : 'Off'}
                </button>
                <button
                  type="button"
                  className={`sn-pop-toggle ${snapping.angleSnap ? 'active' : ''}`}
                  onClick={() => onUpdateSnapping({ angleSnap: !snapping.angleSnap })}
                >
                  <Compass size={14} /> Angle 15°: {snapping.angleSnap ? 'On' : 'Off'}
                </button>
              </div>
            </div>
          )}

          {openTab === 'select' && (
            <div className="sn-pop-stack">
              <div className="sn-pop-row">
                <button
                  type="button"
                  className={`sn-pop-chip ${activeTool === 'lasso' ? 'active' : ''}`}
                  onClick={() => {
                    onSelectTool('lasso');
                    onChangeOpenTab(null);
                  }}
                >
                  <Lasso size={15} /> Lasso
                </button>
                <button
                  type="button"
                  className={`sn-pop-chip ${activeTool === 'pointer' ? 'active' : ''}`}
                  onClick={() => {
                    onSelectTool('pointer');
                    onChangeOpenTab(null);
                  }}
                >
                  <Crosshair size={15} /> Aim Pointer
                </button>
                <button
                  type="button"
                  className={`sn-pop-chip ${activeTool === 'pan' ? 'active' : ''}`}
                  onClick={() => {
                    onSelectTool('pan');
                    onChangeOpenTab(null);
                  }}
                >
                  <Hand size={15} /> Pan
                </button>
              </div>
              <div className="sn-pop-row">
                <button
                  type="button"
                  className={`sn-pop-chip ${activeTool === 'text' ? 'active' : ''}`}
                  onClick={() => {
                    onSelectTool('text');
                    onChangeOpenTab(null);
                  }}
                >
                  <Type size={15} /> Add Text
                </button>
                <button
                  type="button"
                  className="sn-pop-chip"
                  onClick={() => {
                    onChangeOpenTab(null);
                    onTriggerImageImport();
                  }}
                >
                  <ImagePlus size={15} /> Import Image
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* MINIMAL 6-ICON PRIMARY DOCK (FLIACLIP / GOODNOTES STYLE) */}
      <nav className="sn-dock-bar" aria-label="Primary tools" onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={`sn-dock-btn ${isWriteActive ? 'active' : ''} ${openTab === 'write' ? 'open' : ''}`}
          onClick={() => toggleTab('write', 'pen')}
          title="Write (Pen, Pencil, Highlighter)"
        >
          <span className="sn-dock-icon-wrap">
            {activeTool === 'highlighter' ? (
              <Highlighter size={19} />
            ) : activeTool === 'pencil' ? (
              <Pencil size={19} />
            ) : (
              <PenTool size={19} />
            )}
            <span className="sn-color-dot" style={{ background: color }} />
          </span>
          <span className="sn-dock-label">Write</span>
        </button>

        <button
          type="button"
          className={`sn-dock-btn ${isEraseActive ? 'active' : ''} ${openTab === 'erase' ? 'open' : ''}`}
          onClick={() => toggleTab('erase', 'eraser')}
          title="Erase (Stroke, Shape & Area Eraser)"
        >
          {activeTool === 'area-eraser' ? <Scissors size={19} /> : <Eraser size={19} />}
          <span className="sn-dock-label">Erase</span>
        </button>

        <button
          type="button"
          className={`sn-dock-btn ${isShapeActive ? 'active' : ''} ${openTab === 'shapes' ? 'open' : ''}`}
          onClick={() => toggleTab('shapes', 'shape-line')}
          title="Shapes & Live Measurements"
        >
          <Shapes size={19} />
          <span className="sn-dock-label">Shapes</span>
        </button>

        <button
          type="button"
          className={`sn-dock-btn ${anyInstrumentVisible || snapping.gridSnap || snapping.angleSnap ? 'active' : ''} ${openTab === 'geometry' ? 'open' : ''}`}
          onClick={() => toggleTab('geometry')}
          title="Geometry Box (Ruler, Protractor, Compass, Set Squares)"
        >
          <Compass size={19} />
          <span className="sn-dock-label">Tools</span>
        </button>

        <button
          type="button"
          className={`sn-dock-btn ${isSelectActive ? 'active' : ''} ${openTab === 'select' ? 'open' : ''}`}
          onClick={() => toggleTab('select')}
          title="Select, Aim Pointer, Text & Image"
        >
          {activeTool === 'pointer' ? (
            <Crosshair size={19} />
          ) : activeTool === 'pan' ? (
            <Hand size={19} />
          ) : activeTool === 'text' ? (
            <Type size={19} />
          ) : (
            <Lasso size={19} />
          )}
          <span className="sn-dock-label">Insert</span>
        </button>

        <div className="sn-dock-divider" />

        <div className="sn-dock-history">
          <button
            type="button"
            className="sn-dock-icon-only"
            onClick={onUndo}
            disabled={!canUndo}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            <Undo2 size={18} />
          </button>
          <button
            type="button"
            className="sn-dock-icon-only"
            onClick={onRedo}
            disabled={!canRedo}
            title="Redo (Ctrl+Y)"
            aria-label="Redo"
          >
            <Redo2 size={18} />
          </button>
        </div>
      </nav>
    </div>
  );
}
