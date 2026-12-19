import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Edit2,
  Eye,
  EyeOff,
  Layers,
  Lock,
  Plus,
  Unlock,
  X,
} from 'lucide-react';
import type { LayerRecord } from '@smartnotebook/shared-protocol';

interface LayersPanelProps {
  layers: LayerRecord[];
  activeLayerId: string;
  onSelectActive: (layerId: string) => void;
  onCreate: (name: string) => void;
  onUpdate: (layerId: string, patch: { name?: string; visible?: boolean; locked?: boolean }) => void;
  onReorder: (orderedIds: string[]) => void;
  onClose: () => void;
}

export function LayersPanel({
  layers,
  activeLayerId,
  onSelectActive,
  onCreate,
  onUpdate,
  onReorder,
  onClose,
}: LayersPanelProps) {
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  // Display top-most layer first in UI (reverse of render order)
  const displayLayers = [...layers].sort((a, b) => b.order - a.order);

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newName.trim();
    if (!clean) return;
    onCreate(clean);
    setNewName('');
  };

  const moveLayer = (layerId: string, delta: number) => {
    // delta +1 = up visually (higher order), -1 = down visually (lower order)
    const ascending = [...layers].sort((a, b) => a.order - b.order).map((l) => l.id);
    const idx = ascending.indexOf(layerId);
    const target = idx + delta;
    if (idx < 0 || target < 0 || target >= ascending.length) return;
    const next = [...ascending];
    [next[idx], next[target]] = [next[target], next[idx]];
    onReorder(next);
  };

  const commitRename = () => {
    if (editingId && editName.trim()) {
      onUpdate(editingId, { name: editName.trim() });
    }
    setEditingId(null);
    setEditName('');
  };

  return (
    <aside className="layers-panel" aria-label="Layers">
      <div className="latency-hud-header">
        <span className="layers-title">
          <Layers size={14} /> Layers
        </span>
        <button type="button" className="hud-icon-btn" onClick={onClose} title="Close Layers">
          <X size={15} />
        </button>
      </div>

      <form className="layer-create-row" onSubmit={handleCreate}>
        <input
          type="text"
          className="layer-input"
          placeholder="New layer…"
          value={newName}
          maxLength={64}
          onChange={(e) => setNewName(e.target.value)}
        />
        <button type="submit" className="layer-add-btn" disabled={!newName.trim()} title="Add Layer">
          <Plus size={14} />
        </button>
      </form>

      <ul className="layer-list">
        {displayLayers.map((layer, dispIdx) => {
          const isActive = layer.id === activeLayerId;
          const isEditing = editingId === layer.id;
          return (
            <li key={layer.id} className={`layer-row ${isActive ? 'active' : ''}`}>
              {isEditing ? (
                <div className="layer-edit-row">
                  <input
                    type="text"
                    className="layer-input"
                    value={editName}
                    maxLength={64}
                    autoFocus
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename();
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                  />
                  <button type="button" className="layer-icon-btn" onClick={commitRename}>
                    <Check size={13} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="layer-name-btn"
                  onClick={() => onSelectActive(layer.id)}
                  title="Set active layer"
                >
                  <span className={`layer-dot ${isActive ? 'active' : ''}`} />
                  <span className="layer-name">{layer.name}</span>
                </button>
              )}

              {!isEditing && (
                <div className="layer-controls">
                  <button
                    type="button"
                    className="layer-icon-btn"
                    title="Move up"
                    disabled={dispIdx === 0}
                    onClick={() => moveLayer(layer.id, 1)}
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    className="layer-icon-btn"
                    title="Move down"
                    disabled={dispIdx === displayLayers.length - 1}
                    onClick={() => moveLayer(layer.id, -1)}
                  >
                    <ArrowDown size={12} />
                  </button>
                  <button
                    type="button"
                    className="layer-icon-btn"
                    title={layer.visible ? 'Hide layer' : 'Show layer'}
                    onClick={() => onUpdate(layer.id, { visible: !layer.visible })}
                  >
                    {layer.visible ? <Eye size={12} /> : <EyeOff size={12} />}
                  </button>
                  <button
                    type="button"
                    className="layer-icon-btn"
                    title={layer.locked ? 'Unlock layer' : 'Lock layer'}
                    onClick={() => onUpdate(layer.id, { locked: !layer.locked })}
                  >
                    {layer.locked ? <Lock size={12} /> : <Unlock size={12} />}
                  </button>
                  <button
                    type="button"
                    className="layer-icon-btn"
                    title="Rename layer"
                    onClick={() => {
                      setEditingId(layer.id);
                      setEditName(layer.name);
                    }}
                  >
                    <Edit2 size={11} />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <div className="layer-hint">Tip: put diagrams on a lower layer and notes on top.</div>
    </aside>
  );
}
