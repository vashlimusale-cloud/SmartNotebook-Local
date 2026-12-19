import { useState } from 'react';
import {
  Eye,
  EyeOff,
  Grid3X3,
  ImagePlus,
  Layers,
  Lock,
  Monitor,
  Plus,
  RotateCcw,
  Unlock,
  X,
} from 'lucide-react';
import type { CanvasBackground, InkStyle, LayerRecord } from '@smartnotebook/shared-protocol';

interface PhoneDrawerProps {
  open: boolean;
  onClose: () => void;
  onImportImage: () => void;
  layers: LayerRecord[];
  activeLayerId: string;
  onSelectActiveLayer: (layerId: string) => void;
  onCreateLayer: (name: string) => void;
  onUpdateLayer: (layerId: string, patch: { visible?: boolean; locked?: boolean }) => void;
  background: CanvasBackground;
  onBackgroundChange: (bg: CanvasBackground) => void;
  inkStyle: InkStyle;
  onInkStyleChange: (style: InkStyle) => void;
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
  layers,
  activeLayerId,
  onSelectActiveLayer,
  onCreateLayer,
  onUpdateLayer,
  background,
  onBackgroundChange,
  inkStyle,
  onInkStyleChange,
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
