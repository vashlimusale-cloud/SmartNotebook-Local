import { useState } from 'react';
import { BookOpen, Check, Edit2, Plus, X } from 'lucide-react';
import type { NotebookStatusInfo } from '@smartnotebook/shared-protocol';

interface NotebookMenuProps {
  status: NotebookStatusInfo;
  onCreate: (title: string) => void;
  onOpen: (notebookId: string) => void;
  onRename: (notebookId: string, title: string) => void;
  onClose: () => void;
}

export function NotebookMenu({ status, onCreate, onOpen, onRename, onClose }: NotebookMenuProps) {
  const [newTitle, setNewTitle] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newTitle.trim();
    if (!clean) return;
    onCreate(clean);
    setNewTitle('');
  };

  const commitRename = () => {
    if (!editingId) return;
    const clean = editTitle.trim();
    if (clean) onRename(editingId, clean);
    setEditingId(null);
    setEditTitle('');
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="notebook-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2>
              <BookOpen size={18} style={{ verticalAlign: 'middle', marginRight: 6 }} />
              Notebooks
            </h2>
            <p className="modal-subtitle">
              Single active notebook · Stored locally in SQLite + atomic versioned packages.
            </p>
          </div>
          <button type="button" className="hud-icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <form className="nb-create-row" onSubmit={handleCreate}>
          <input
            type="text"
            className="nb-input"
            placeholder="New notebook title…"
            value={newTitle}
            maxLength={120}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <button type="submit" className="pill-btn primary" disabled={!newTitle.trim()}>
            <Plus size={14} /> Create
          </button>
        </form>

        <ul className="nb-list">
          {status.notebooks.map((nb) => {
            const isEditing = editingId === nb.id;
            return (
              <li key={nb.id} className={`nb-item ${nb.isActive ? 'active' : ''}`}>
                {isEditing ? (
                  <div className="nb-edit-row">
                    <input
                      type="text"
                      className="nb-input"
                      value={editTitle}
                      maxLength={120}
                      autoFocus
                      onChange={(e) => setEditTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitRename();
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                    />
                    <button type="button" className="btn-icon" onClick={commitRename} title="Save">
                      <Check size={14} />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    className="nb-open-btn"
                    onClick={() => {
                      if (!nb.isActive) onOpen(nb.id);
                      onClose();
                    }}
                  >
                    <div className="nb-title-row">
                      <strong>{nb.title}</strong>
                      {nb.isActive && <span className="phase-badge">Active</span>}
                    </div>
                    <span className="nb-meta">
                      {nb.strokeCount} strokes · rev {nb.revision} ·{' '}
                      {new Date(nb.updatedAtMs).toLocaleTimeString()}
                    </span>
                  </button>
                )}

                {!isEditing && (
                  <button
                    type="button"
                    className="btn-icon"
                    title="Rename notebook"
                    onClick={() => {
                      setEditingId(nb.id);
                      setEditTitle(nb.title);
                    }}
                  >
                    <Edit2 size={13} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
