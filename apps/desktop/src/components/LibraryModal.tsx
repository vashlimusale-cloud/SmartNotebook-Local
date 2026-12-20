import { useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  FolderPlus,
  ImagePlus,
  LayoutGrid,
  List,
  Palette,
  Plus,
  RotateCcw,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CoverPattern,
  CoverPreset,
  NotebookCoverStyle,
  NotebookStatusInfo,
  NotebookSummary,
} from '@smartnotebook/shared-protocol';
import { getHostHttpOrigin } from '../lib/hostClient';

interface LibraryModalProps {
  status: NotebookStatusInfo;
  onClose: () => void;
  onCreate: (title: string) => void;
  onOpen: (notebookId: string) => void;
  onUpdateMeta: (
    notebookId: string,
    updates: {
      title?: string;
      folderId?: string | null;
      tags?: string[];
      isFavorite?: boolean;
      cover?: NotebookCoverStyle;
    },
  ) => void;
  onArchive: (notebookId: string, archived: boolean) => void;
  onTrash: (notebookId: string, trashed: boolean) => void;
  onDeletePermanent: (notebookId: string) => void;
  onCreateFolder: (name: string, color: string, icon: string) => void;
  onDeleteFolder: (folderId: string) => void;
  onOpenGlobalSearch: () => void;
}

type ShelfSection = 'all' | 'favorites' | 'archived' | 'trash';
type SortBy = 'lastOpened' | 'updated' | 'title' | 'strokes';

const COVER_PRESETS: Array<{ id: CoverPreset; bg: string; accent: string }> = [
  { id: 'classic-blue', bg: 'linear-gradient(135deg, #1d4ed8, #3b82f6)', accent: '#1d4ed8' },
  { id: 'emerald', bg: 'linear-gradient(135deg, #047857, #10b981)', accent: '#047857' },
  { id: 'amber', bg: 'linear-gradient(135deg, #b45309, #f59e0b)', accent: '#b45309' },
  { id: 'rose', bg: 'linear-gradient(135deg, #be123c, #f43f5e)', accent: '#be123c' },
  { id: 'indigo', bg: 'linear-gradient(135deg, #4338ca, #6366f1)', accent: '#4338ca' },
  { id: 'plum', bg: 'linear-gradient(135deg, #7e22ce, #a855f7)', accent: '#7e22ce' },
  { id: 'teal', bg: 'linear-gradient(135deg, #0f766e, #14b8a6)', accent: '#0f766e' },
  { id: 'slate', bg: 'linear-gradient(135deg, #334155, #64748b)', accent: '#334155' },
];

const COVER_ICONS = ['📘', '📐', '⚛️', '🧪', '🧬', '💻', '📝', '🎨', '🌍', '📊'];
const COVER_PATTERNS: CoverPattern[] = ['gradient', 'solid', 'grid', 'dots', 'ruled'];

function resolveCoverAssetUrl(url: string): string {
  if (/^https?:\/\//i.test(url) || url.startsWith('data:')) return url;
  return `${getHostHttpOrigin()}${url.startsWith('/') ? '' : '/'}${url}`;
}

function getCoverStyleCss(cover?: NotebookCoverStyle): React.CSSProperties {
  const preset = COVER_PRESETS.find((p) => p.id === (cover?.preset ?? 'classic-blue')) ?? COVER_PRESETS[0];
  if (cover?.customCoverAssetUrl) {
    const resolved = resolveCoverAssetUrl(cover.customCoverAssetUrl);
    return {
      backgroundImage: `linear-gradient(to top, rgba(15,23,42,0.7), rgba(15,23,42,0.12)), url("${resolved}")`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
    };
  }
  const baseBg = cover?.pattern === 'solid' ? preset.accent : preset.bg;
  return { background: baseBg };
}

export function LibraryModal({
  status,
  onClose,
  onCreate,
  onOpen,
  onUpdateMeta,
  onArchive,
  onTrash,
  onDeletePermanent,
  onCreateFolder,
  onDeleteFolder,
  onOpenGlobalSearch,
}: LibraryModalProps) {
  const [section, setSection] = useState<ShelfSection>('all');
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [sortBy, setSortBy] = useState<SortBy>('lastOpened');
  const [newTitle, setNewTitle] = useState('');
  const [newFolderName, setNewFolderName] = useState('');
  const [editingNb, setEditingNb] = useState<NotebookSummary | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editFolderId, setEditFolderId] = useState<string>('');
  const [editTags, setEditTags] = useState('');
  const [editCover, setEditCover] = useState<NotebookCoverStyle>({
    preset: 'classic-blue',
    pattern: 'gradient',
    icon: '📘',
  });
  const [uploadingCover, setUploadingCover] = useState(false);
  const [confirmPermDeleteId, setConfirmPermDeleteId] = useState<string | null>(null);
  const coverFileRef = useRef<HTMLInputElement | null>(null);

  const folders = status.folders ?? [];
  const folderMap = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);

  const filteredNotebooks = useMemo(() => {
    const list = status.notebooks.filter((nb) => {
      if (section === 'trash') return Boolean(nb.deletedAtMs);
      if (nb.deletedAtMs) return false;
      if (section === 'archived') return Boolean(nb.archivedAtMs);
      if (nb.archivedAtMs) return false;
      if (section === 'favorites' && !nb.isFavorite) return false;
      if (selectedFolderId && nb.folderId !== selectedFolderId) return false;
      return true;
    });

    return [...list].sort((a, b) => {
      // Pinned favorites float to top in active views
      if (section === 'all' && Boolean(a.isFavorite) !== Boolean(b.isFavorite)) {
        return a.isFavorite ? -1 : 1;
      }
      if (sortBy === 'title') return a.title.localeCompare(b.title);
      if (sortBy === 'updated') return b.updatedAtMs - a.updatedAtMs;
      if (sortBy === 'strokes') return b.strokeCount - a.strokeCount;
      return b.lastOpenedAtMs - a.lastOpenedAtMs;
    });
  }, [status.notebooks, section, selectedFolderId, sortBy]);

  const counts = useMemo(() => {
    let active = 0;
    let favs = 0;
    let archived = 0;
    let trash = 0;
    for (const nb of status.notebooks) {
      if (nb.deletedAtMs) trash += 1;
      else if (nb.archivedAtMs) archived += 1;
      else {
        active += 1;
        if (nb.isFavorite) favs += 1;
      }
    }
    return { active, favs, archived, trash };
  }, [status.notebooks]);

  const openEditor = (nb: NotebookSummary) => {
    setEditingNb(nb);
    setEditTitle(nb.title);
    setEditFolderId(nb.folderId ?? '');
    setEditTags((nb.tags ?? []).join(', '));
    setEditCover({
      preset: nb.cover?.preset ?? 'classic-blue',
      pattern: nb.cover?.pattern ?? 'gradient',
      icon: nb.cover?.icon ?? '📘',
      customCoverAssetUrl: nb.cover?.customCoverAssetUrl ?? null,
    });
  };

  const handleSaveEditor = () => {
    if (!editingNb) return;
    const tags = editTags
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
    onUpdateMeta(editingNb.id, {
      title: editTitle.trim() || editingNb.title,
      folderId: editFolderId || null,
      tags,
      cover: editCover,
    });
    setEditingNb(null);
  };

  const handleUploadCustomCover = async (file: File | null) => {
    if (!file || !editingNb) return;
    setUploadingCover(true);
    try {
      const res = await fetch(
        `${getHostHttpOrigin()}/api/notebooks/${encodeURIComponent(editingNb.id)}/cover`,
        {
          method: 'POST',
          headers: { 'Content-Type': file.type || 'image/png' },
          body: file,
        },
      );
      if (res.ok) {
        const data = (await res.json()) as { url?: string };
        if (data.url) {
          setEditCover((prev) => ({ ...prev, customCoverAssetUrl: data.url }));
        }
      }
    } finally {
      setUploadingCover(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card sn-library-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Notebook Library"
      >
        {/* Header */}
        <div className="modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <strong>Notebook Library</strong>
            <span className="muted-sm">{counts.active} active</span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              type="button"
              className="pill-btn"
              onClick={() => {
                onClose();
                onOpenGlobalSearch();
              }}
            >
              <Search size={14} /> Search (Ctrl+K)
            </button>
            <button type="button" className="hud-icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="sn-library-layout">
          {/* Left Rail: Sections + Folders */}
          <aside className="sn-library-rail">
            <button
              type="button"
              className={`sn-rail-item ${section === 'all' && !selectedFolderId ? 'active' : ''}`}
              onClick={() => {
                setSection('all');
                setSelectedFolderId(null);
              }}
            >
              <span>All Notebooks</span>
              <span className="sn-rail-count">{counts.active}</span>
            </button>
            <button
              type="button"
              className={`sn-rail-item ${section === 'favorites' ? 'active' : ''}`}
              onClick={() => {
                setSection('favorites');
                setSelectedFolderId(null);
              }}
            >
              <span>
                <Star size={13} /> Favorites
              </span>
              <span className="sn-rail-count">{counts.favs}</span>
            </button>
            <button
              type="button"
              className={`sn-rail-item ${section === 'archived' ? 'active' : ''}`}
              onClick={() => {
                setSection('archived');
                setSelectedFolderId(null);
              }}
            >
              <span>
                <Archive size={13} /> Archived
              </span>
              <span className="sn-rail-count">{counts.archived}</span>
            </button>
            <button
              type="button"
              className={`sn-rail-item ${section === 'trash' ? 'active' : ''}`}
              onClick={() => {
                setSection('trash');
                setSelectedFolderId(null);
              }}
            >
              <span>
                <Trash2 size={13} /> Trash
              </span>
              <span className="sn-rail-count">{counts.trash}</span>
            </button>

            <div className="sn-rail-divider">Subjects / Folders</div>
            <div className="sn-rail-folders">
              {folders.map((fld) => (
                <div key={fld.id} className="sn-rail-folder-row">
                  <button
                    type="button"
                    className={`sn-rail-item ${selectedFolderId === fld.id ? 'active' : ''}`}
                    onClick={() => {
                      setSection('all');
                      setSelectedFolderId(fld.id === selectedFolderId ? null : fld.id);
                    }}
                  >
                    <span>
                      {fld.icon} {fld.name}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="hud-icon-btn"
                    title="Delete folder"
                    onClick={() => {
                      if (selectedFolderId === fld.id) setSelectedFolderId(null);
                      onDeleteFolder(fld.id);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
            <form
              className="sn-rail-add-folder"
              onSubmit={(e) => {
                e.preventDefault();
                if (!newFolderName.trim()) return;
                onCreateFolder(newFolderName.trim(), '#2563eb', '📁');
                setNewFolderName('');
              }}
            >
              <input
                type="text"
                placeholder="New subject…"
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
              />
              <button type="submit" className="hud-icon-btn" title="Add subject folder">
                <FolderPlus size={14} />
              </button>
            </form>
          </aside>

          {/* Main Shelf */}
          <div className="sn-library-main">
            {/* Create + View/Sort Controls */}
            <div className="sn-library-toolbar">
              <form
                className="sn-library-create"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!newTitle.trim()) return;
                  onCreate(newTitle.trim());
                  setNewTitle('');
                  setSection('all');
                  setSelectedFolderId(null);
                }}
              >
                <input
                  type="text"
                  placeholder="New notebook title…"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                />
                <button type="submit" className="pill-btn primary">
                  <Plus size={14} /> Create
                </button>
              </form>

              <div className="sn-library-controls">
                <select
                  aria-label="Sort notebooks"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortBy)}
                >
                  <option value="lastOpened">Last Opened</option>
                  <option value="updated">Last Modified</option>
                  <option value="title">Title (A–Z)</option>
                  <option value="strokes">Most Ink</option>
                </select>
                <button
                  type="button"
                  className={`hud-icon-btn ${viewMode === 'grid' ? 'active' : ''}`}
                  onClick={() => setViewMode('grid')}
                  title="Grid view"
                >
                  <LayoutGrid size={15} />
                </button>
                <button
                  type="button"
                  className={`hud-icon-btn ${viewMode === 'list' ? 'active' : ''}`}
                  onClick={() => setViewMode('list')}
                  title="List view"
                >
                  <List size={15} />
                </button>
              </div>
            </div>

            {/* Inline Cover & Metadata Editor */}
            {editingNb && (
              <div className="sn-cover-editor">
                <div className="sn-cover-editor-head">
                  <strong>Customize Cover &amp; Details</strong>
                  <button type="button" className="hud-icon-btn" onClick={() => setEditingNb(null)}>
                    <X size={14} />
                  </button>
                </div>
                <div className="sn-cover-editor-grid">
                  <div className={`sn-cover-preview sn-pat-${editCover.pattern}`} style={getCoverStyleCss(editCover)}>
                    <span className="sn-cover-icon">{editCover.icon}</span>
                    <span className="sn-cover-title">{editTitle || editingNb.title}</span>
                  </div>
                  <div className="sn-backup-form">
                    <label>
                      <span>Title</span>
                      <input value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
                    </label>
                    <label>
                      <span>Subject / Folder</span>
                      <select value={editFolderId} onChange={(e) => setEditFolderId(e.target.value)}>
                        <option value="">None</option>
                        {folders.map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.icon} {f.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      <span>Tags (comma separated)</span>
                      <input
                        placeholder="algebra, exam, chapter-1"
                        value={editTags}
                        onChange={(e) => setEditTags(e.target.value)}
                      />
                    </label>
                    <div className="sn-swatch-row">
                      {COVER_PRESETS.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`sn-swatch ${editCover.preset === p.id && !editCover.customCoverAssetUrl ? 'active' : ''}`}
                          style={{ background: p.bg }}
                          onClick={() =>
                            setEditCover((prev) => ({
                              ...prev,
                              preset: p.id,
                              customCoverAssetUrl: null,
                            }))
                          }
                          aria-label={p.id}
                        />
                      ))}
                    </div>
                    <div className="sn-icon-row">
                      {COVER_ICONS.map((ic) => (
                        <button
                          key={ic}
                          type="button"
                          className={`sn-icon-pick ${editCover.icon === ic ? 'active' : ''}`}
                          onClick={() => setEditCover((prev) => ({ ...prev, icon: ic }))}
                        >
                          {ic}
                        </button>
                      ))}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                      {COVER_PATTERNS.map((pat) => (
                        <button
                          key={pat}
                          type="button"
                          className={`pill-btn ${editCover.pattern === pat ? 'primary' : ''}`}
                          onClick={() => setEditCover((prev) => ({ ...prev, pattern: pat }))}
                        >
                          {pat}
                        </button>
                      ))}
                      <input
                        ref={coverFileRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          void handleUploadCustomCover(e.target.files?.[0] ?? null);
                          e.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        className="pill-btn"
                        disabled={uploadingCover}
                        onClick={() => coverFileRef.current?.click()}
                      >
                        <ImagePlus size={13} /> {uploadingCover ? 'Uploading…' : 'Cover Image'}
                      </button>
                    </div>
                    <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                      <button type="button" className="pill-btn" onClick={() => setEditingNb(null)}>
                        Cancel
                      </button>
                      <button type="button" className="pill-btn primary" onClick={handleSaveEditor}>
                        Save Changes
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Shelf Items */}
            {filteredNotebooks.length === 0 ? (
              <p className="muted-sm" style={{ padding: '24px 8px' }}>
                No notebooks in this view.
              </p>
            ) : (
              <div className={viewMode === 'grid' ? 'sn-shelf-grid' : 'sn-shelf-list'}>
                {filteredNotebooks.map((nb) => {
                  const folder = nb.folderId ? folderMap.get(nb.folderId) : null;
                  const isTrash = Boolean(nb.deletedAtMs);
                  const isArchived = Boolean(nb.archivedAtMs);
                  return (
                    <div
                      key={nb.id}
                      className={`sn-nb-card ${nb.isActive ? 'active' : ''} ${viewMode === 'list' ? 'list' : ''}`}
                    >
                      <button
                        type="button"
                        className={`sn-nb-cover sn-pat-${nb.cover?.pattern ?? 'gradient'}`}
                        style={getCoverStyleCss(nb.cover)}
                        disabled={isTrash}
                        onClick={() => {
                          if (!isTrash) {
                            onOpen(nb.id);
                            onClose();
                          }
                        }}
                      >
                        <span className="sn-cover-icon">{nb.cover?.icon ?? '📘'}</span>
                        {nb.isActive && <span className="sn-nb-active-pill">Active</span>}
                      </button>

                      <div className="sn-nb-card-body">
                        <div className="sn-nb-card-title-row">
                          <strong className="sn-nb-card-title">{nb.title}</strong>
                          {!isTrash && (
                            <button
                              type="button"
                              className={`hud-icon-btn ${nb.isFavorite ? 'sn-star-active' : ''}`}
                              title={nb.isFavorite ? 'Unfavorite' : 'Pin to Favorites'}
                              onClick={() => onUpdateMeta(nb.id, { isFavorite: !nb.isFavorite })}
                            >
                              <Star size={14} fill={nb.isFavorite ? 'currentColor' : 'none'} />
                            </button>
                          )}
                        </div>
                        <div className="sn-nb-card-meta">
                          {folder ? `${folder.icon} ${folder.name} · ` : ''}
                          {nb.strokeCount} strokes · {nb.frameCount ?? 0} pages
                        </div>
                        {nb.tags && nb.tags.length > 0 && (
                          <div className="sn-tag-row">
                            {nb.tags.map((t) => (
                              <span key={t} className="sn-tag-chip">
                                #{t}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="sn-nb-card-actions">
                          {isTrash ? (
                            <>
                              <button
                                type="button"
                                className="pill-btn"
                                onClick={() => onTrash(nb.id, false)}
                              >
                                <RotateCcw size={12} /> Restore
                              </button>
                              {confirmPermDeleteId === nb.id ? (
                                <button
                                  type="button"
                                  className="pill-btn sn-btn-danger"
                                  onClick={() => {
                                    onDeletePermanent(nb.id);
                                    setConfirmPermDeleteId(null);
                                  }}
                                >
                                  Confirm Delete (Auto-Backup First)
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="pill-btn"
                                  onClick={() => setConfirmPermDeleteId(nb.id)}
                                >
                                  <Trash2 size={12} /> Delete Forever
                                </button>
                              )}
                            </>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="pill-btn"
                                onClick={() => openEditor(nb)}
                                title="Customize cover, folder, tags"
                              >
                                <Palette size={12} /> Cover
                              </button>
                              <button
                                type="button"
                                className="pill-btn"
                                onClick={() => onArchive(nb.id, !isArchived)}
                                title={isArchived ? 'Unarchive' : 'Archive notebook'}
                              >
                                {isArchived ? <ArchiveRestore size={12} /> : <Archive size={12} />}
                              </button>
                              <button
                                type="button"
                                className="pill-btn"
                                onClick={() => onTrash(nb.id, true)}
                                title="Move to Trash"
                              >
                                <Trash2 size={12} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
