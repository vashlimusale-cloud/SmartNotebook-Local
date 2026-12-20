import { useState } from 'react';
import {
  BookOpen,
  Circle,
  Star,
  Compass,
  Eye,
  EyeOff,
  Grid3X3,
  ImagePlus,
  Layers,
  Lock,
  Minus,
  Monitor,
  Plus,
  RotateCcw,
  Ruler,
  Sparkles,
  Square,
  Unlock,
  X,
} from 'lucide-react';
import type {
  ActiveTool,
  CanvasBackground,
  InkStyle,
  InstrumentId,
  InstrumentsState,
  LayerRecord,
  NotebookStatusInfo,
  SnappingSettings,
} from '@smartnotebook/shared-protocol';

interface PhoneDrawerProps {
  open: boolean;
  onClose: () => void;
  onImportImage: () => void;
  notebookStatus: NotebookStatusInfo | null;
  onOpenNotebook: (notebookId: string) => void;
  layers: LayerRecord[];
  activeLayerId: string;
  onSelectActiveLayer: (layerId: string) => void;
  onCreateLayer: (name: string) => void;
  onUpdateLayer: (layerId: string, patch: { visible?: boolean; locked?: boolean }) => void;
  background: CanvasBackground;
  onBackgroundChange: (bg: CanvasBackground) => void;
  inkStyle: InkStyle;
  onInkStyleChange: (style: InkStyle) => void;
  instruments: InstrumentsState;
  onToggleInstrument: (id: InstrumentId) => void;
  snapping: SnappingSettings;
  onSnappingChange: (next: SnappingSettings) => void;
  activeTool: ActiveTool;
  onSelectTool: (tool: ActiveTool) => void;
  doubleTapPanEnabled: boolean;
  onToggleDoubleTapPan: () => void;
  fullBoardView: boolean;
  onToggleFullBoardView: () => void;
  zoomPercent: number;
  onResetZoom: () => void;
}

export function PhoneDrawer({
  open,
  onClose,
  onImportImage,
  notebookStatus,
  onOpenNotebook,
  layers,
  activeLayerId,
  onSelectActiveLayer,
  onCreateLayer,
  onUpdateLayer,
  background,
  onBackgroundChange,
  inkStyle,
  onInkStyleChange,
  instruments,
  onToggleInstrument,
  snapping,
  onSnappingChange,
  activeTool,
  onSelectTool,
  doubleTapPanEnabled,
  onToggleDoubleTapPan,
  fullBoardView,
  onToggleFullBoardView,
  zoomPercent,
  onResetZoom,
}: PhoneDrawerProps) {
  const [newLayerName, setNewLayerName] = useState('');

  if (!open) return null;

  const displayLayers = [...layers].sort((a, b) => b.order - a.order);

  const handleAddLayer = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newLayerName.trim();
    if (!clean) return;
    onCreateLayer(clean);
    setNewLayerName('');
  };

  return (
    <div className="pdrawer-backdrop" onClick={onClose}>
      <aside className="pdrawer" onClick={(e) => e.stopPropagation()} aria-label="Phone menu">
        <div className="pdrawer-header">
          <strong>Writing Pad Menu</strong>
          <button type="button" className="pdrawer-close" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {/* Phase 6: Lightweight Notebook & Favorites Switcher */}
        {notebookStatus && (
          <section className="pdrawer-sec">
            <div className="pdrawer-label">
              <BookOpen size={13} /> Notebooks &amp; Favorites
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 170, overflowY: 'auto' }}>
              {notebookStatus.notebooks
                .filter((nb) => !nb.deletedAtMs && !nb.archivedAtMs)
                .sort((a, b) => Number(Boolean(b.isFavorite)) - Number(Boolean(a.isFavorite)) || b.lastOpenedAtMs - a.lastOpenedAtMs)
                .map((nb) => (
                  <button
                    key={nb.id}
                    type="button"
                    className={`pdrawer-toggle-btn ${nb.isActive ? 'active' : ''}`}
                    style={{ justifyContent: 'space-between' }}
                    onClick={() => {
                      onOpenNotebook(nb.id);
                      onClose();
                    }}
                  >
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {nb.cover?.icon ? `${nb.cover.icon} ` : '📘 '}
                      {nb.title}
                    </span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
                      {nb.isFavorite && <Star size={12} fill="currentColor" />}
                      {nb.isActive ? 'Active' : ''}
                    </span>
                  </button>
                ))}
            </div>
          </section>
        )}


        {/* Image Import */}
        <section className="pdrawer-sec">
          <button
            type="button"
            className="pdrawer-primary-btn"
            onClick={() => {
              onClose();
              onImportImage();
            }}
          >
            <ImagePlus size={16} /> Import Image (PNG / JPG / WebP)
          </button>
        </section>

        {/* Layers Quick Sheet */}
        <section className="pdrawer-sec">
          <div className="pdrawer-label">
            <Layers size={13} /> Layers ({layers.length})
          </div>
          <form className="pdrawer-add-row" onSubmit={handleAddLayer}>
            <input
              type="text"
              placeholder="New layer…"
              value={newLayerName}
              maxLength={64}
              onChange={(e) => setNewLayerName(e.target.value)}
            />
            <button type="submit" disabled={!newLayerName.trim()} aria-label="Create layer">
              <Plus size={15} />
            </button>
          </form>
          <ul className="pdrawer-layers">
            {displayLayers.map((layer) => {
              const isActive = layer.id === activeLayerId;
              return (
                <li key={layer.id} className={`pdrawer-layer-row ${isActive ? 'active' : ''}`}>
                  <button
                    type="button"
                    className="pdrawer-layer-name"
                    onClick={() => onSelectActiveLayer(layer.id)}
                  >
                    <span className={`pdrawer-dot ${isActive ? 'active' : ''}`} />
                    <span>{layer.name}</span>
                  </button>
                  <button
                    type="button"
                    className="pdrawer-icon-btn"
                    onClick={() => onUpdateLayer(layer.id, { visible: !layer.visible })}
                    aria-label={layer.visible ? 'Hide layer' : 'Show layer'}
                  >
                    {layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}
                  </button>
                  <button
                    type="button"
                    className="pdrawer-icon-btn"
                    onClick={() => onUpdateLayer(layer.id, { locked: !layer.locked })}
                    aria-label={layer.locked ? 'Unlock layer' : 'Lock layer'}
                  >
                    {layer.locked ? <Lock size={14} /> : <Unlock size={14} />}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>

        {/* Phase 3: Exact Shapes, Instruments & Snapping */}
        <section className="pdrawer-sec">
          <div className="pdrawer-label">
            <Square size={13} /> Exact Shapes
          </div>
          <div className="pdrawer-shape-grid">
            {(
              [
                ['shape-line', 'Line', Minus],
                ['shape-rect', 'Rect', Square],
                ['shape-circle', 'Circle', Circle],
                ['shape-ellipse', 'Ellipse', Circle],
              ] as const
            ).map(([tool, label, Icon]) => (
              <button
                key={tool}
                type="button"
                className={`pdrawer-chip ${activeTool === tool ? 'active' : ''}`}
                onClick={() => {
                  onSelectTool(tool);
                  onClose();
                }}
              >
                <Icon size={13} /> {label}
              </button>
            ))}
          </div>

          <div className="pdrawer-label" style={{ marginTop: 8 }}>
            <Ruler size={13} /> Geometry Instruments
          </div>
          <div className="pdrawer-shape-grid">
            {(
              [
                ['ruler', 'Ruler'],
                ['protractor', 'Protractor'],
                ['compass', 'Compass'],
                ['setSquare45', '45° Sq'],
                ['setSquare3060', '30-60°'],
              ] as Array<[InstrumentId, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`pdrawer-chip ${instruments[id].visible ? 'active' : ''}`}
                onClick={() => onToggleInstrument(id)}
              >
                {id === 'compass' ? <Compass size={12} /> : <Ruler size={12} />} {label}
              </button>
            ))}
          </div>

          <div className="pdrawer-label" style={{ marginTop: 8 }}>
            <Sparkles size={13} /> Snapping
          </div>
          <button
            type="button"
            className={`pdrawer-toggle-btn ${snapping.gridSnap ? 'active' : ''}`}
            onClick={() => onSnappingChange({ ...snapping, gridSnap: !snapping.gridSnap })}
          >
            <span>Grid Snap</span>
            <strong>{snapping.gridSnap ? 'ON' : 'OFF'}</strong>
          </button>
          <button
            type="button"
            className={`pdrawer-toggle-btn ${snapping.angleSnap ? 'active' : ''}`}
            onClick={() => onSnappingChange({ ...snapping, angleSnap: !snapping.angleSnap })}
          >
            <span>Angle Snap ({snapping.angleStepDeg}°)</span>
            <strong>{snapping.angleSnap ? 'ON' : 'OFF'}</strong>
          </button>
          <button
            type="button"
            className={`pdrawer-toggle-btn ${snapping.smartShapeSuggest ? 'active' : ''}`}
            onClick={() =>
              onSnappingChange({ ...snapping, smartShapeSuggest: !snapping.smartShapeSuggest })
            }
          >
            <span>Smart Shape Suggest</span>
            <strong>{snapping.smartShapeSuggest ? 'ON' : 'OFF'}</strong>
          </button>
        </section>

        {/* Paper & Ink */}
        <section className="pdrawer-sec">
          <div className="pdrawer-label">
            <Grid3X3 size={13} /> Paper Background
          </div>
          <div className="pdrawer-seg">
            {(['plain', 'ruled', 'graph'] as CanvasBackground[]).map((bg) => (
              <button
                key={bg}
                type="button"
                className={background === bg ? 'active' : ''}
                onClick={() => onBackgroundChange(bg)}
              >
                {bg[0].toUpperCase() + bg.slice(1)}
              </button>
            ))}
          </div>

          <div className="pdrawer-label" style={{ marginTop: 8 }}>
            Ink Accuracy
          </div>
          <div className="pdrawer-seg">
            {(['crisp', 'smooth'] as InkStyle[]).map((mode) => (
              <button
                key={mode}
                type="button"
                className={inkStyle === mode ? 'active' : ''}
                onClick={() => onInkStyleChange(mode)}
              >
                {mode === 'crisp' ? 'Crisp' : 'Smooth'}
              </button>
            ))}
          </div>
        </section>

        {/* Controls & Desktop-Site Guard */}
        <section className="pdrawer-sec">
          <div className="pdrawer-label">Ergonomics</div>
          <button
            type="button"
            className={`pdrawer-toggle-btn ${doubleTapPanEnabled ? 'active' : ''}`}
            onClick={onToggleDoubleTapPan}
          >
            <span>Double-Tap Toggle (Pen ↔ Pan)</span>
            <strong>{doubleTapPanEnabled ? 'ON' : 'OFF'}</strong>
          </button>
          <button
            type="button"
            className={`pdrawer-toggle-btn ${fullBoardView ? 'active' : ''}`}
            onClick={onToggleFullBoardView}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Monitor size={13} /> Full Board View
            </span>
            <strong>{fullBoardView ? 'ON' : 'Pad'}</strong>
          </button>
          <button
            type="button"
            className="pdrawer-toggle-btn"
            onClick={() => {
              onResetZoom();
              onClose();
            }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <RotateCcw size={13} /> Reset Zoom
            </span>
            <strong>{zoomPercent}%</strong>
          </button>
        </section>
      </aside>
    </div>
  );
}
