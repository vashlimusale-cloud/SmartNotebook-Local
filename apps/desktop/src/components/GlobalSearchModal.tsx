import { useEffect, useRef, useState } from 'react';
import { BookOpen, FileText, LayoutTemplate, Search, X } from 'lucide-react';
import type { SearchHit } from '@smartnotebook/shared-protocol';
import { getHostHttpOrigin } from '../lib/hostClient';

interface GlobalSearchModalProps {
  open: boolean;
  onClose: () => void;
  onSelectHit: (hit: SearchHit) => void;
}

export function GlobalSearchModal({ open, onClose, onSelectHit }: GlobalSearchModalProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTimeout(() => inputRef.current?.focus(), 20);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setHits([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        const res = await fetch(
          `${getHostHttpOrigin()}/api/search?q=${encodeURIComponent(trimmed)}&includeArchived=${includeArchived ? '1' : '0'}`,
        );
        if (!res.ok) return;
        const data = (await res.json()) as { ok?: boolean; hits?: SearchHit[] };
        if (!cancelled && data.ok) {
          setHits(data.hits ?? []);
        }
      } catch {
        // ignore offline/transient
      } finally {
        if (!cancelled) setLoading(false);
      }
    }, 110);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, includeArchived]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card sn-search-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Global Offline Search"
      >
        <div className="sn-search-input-row">
          <Search size={17} className="sn-search-icon" />
          <input
            ref={inputRef}
            type="text"
            className="sn-search-input"
            placeholder="Search notebooks, folders, tags, page frames, or canvas text…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose();
              if (e.key === 'Enter' && hits.length > 0) {
                onSelectHit(hits[0]);
                onClose();
              }
            }}
          />
          <button type="button" className="hud-icon-btn" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className="sn-search-meta-bar">
          <label className="sn-backup-checkbox">
            <input
              type="checkbox"
              checked={includeArchived}
              onChange={(e) => setIncludeArchived(e.target.checked)}
            />
            <span>Include archived notebooks</span>
          </label>
          <span className="muted-sm">
            {loading ? 'Searching…' : query.trim() ? `${hits.length} result(s)` : 'Ctrl+K · 100% Offline'}
          </span>
        </div>

        <div className="sn-search-results">
          {!query.trim() ? (
            <p className="muted-sm" style={{ padding: '14px 4px' }}>
              Type to search across all notebook titles, subjects, tags, Phase 4 page titles, and
              canvas text boxes.
            </p>
          ) : hits.length === 0 && !loading ? (
            <p className="muted-sm" style={{ padding: '14px 4px' }}>
              No matches found for “{query.trim()}”.
            </p>
          ) : (
            <ul className="sn-search-list">
              {hits.map((hit, idx) => (
                <li key={`${hit.kind}-${hit.notebookId}-${hit.frameId ?? idx}`}>
                  <button
                    type="button"
                    className="sn-search-hit-btn"
                    onClick={() => {
                      onSelectHit(hit);
                      onClose();
                    }}
                  >
                    <span className={`sn-hit-kind sn-hit-${hit.kind}`}>
                      {hit.kind === 'notebook' ? (
                        <BookOpen size={14} />
                      ) : hit.kind === 'frame' ? (
                        <LayoutTemplate size={14} />
                      ) : (
                        <FileText size={14} />
                      )}
                    </span>
                    <span className="sn-hit-body">
                      <span className="sn-hit-title">{hit.snippet}</span>
                      <span className="sn-hit-sub">
                        {hit.notebookTitle}
                        {hit.folderName ? ` · ${hit.folderName}` : ''}
                        {hit.kind === 'frame'
                          ? ' · Jump to Page Frame'
                          : hit.kind === 'text'
                            ? ' · Jump to Text'
                            : ' · Open Notebook'}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
