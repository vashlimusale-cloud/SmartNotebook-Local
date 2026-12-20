import { useEffect, useState } from 'react';
import { BookOpen, ChevronLeft, ChevronRight, Presentation, X } from 'lucide-react';
import type { FrameObject } from '@smartnotebook/shared-protocol';

export interface PresentationOverlayProps {
  active: boolean;
  bookMode: boolean;
  onToggleBookMode: () => void;
  frames: FrameObject[];
  currentIndex: number;
  onNavigate: (nextIndex: number) => void;
  onExit: () => void;
}

export function PresentationOverlay({
  active,
  bookMode,
  onToggleBookMode,
  frames,
  currentIndex,
  onNavigate,
  onExit,
}: PresentationOverlayProps) {
  const [flipDir, setFlipDir] = useState<'next' | 'prev' | null>(null);

  const sorted = [...frames].sort((a, b) => a.order - b.order);
  const total = sorted.length;
  const safeIndex = Math.max(0, Math.min(total - 1, currentIndex));
  const currentFrame = sorted[safeIndex];

  const go = (delta: -1 | 1) => {
    const next = safeIndex + delta;
    if (next < 0 || next >= total) return;
    if (bookMode) {
      setFlipDir(delta > 0 ? 'next' : 'prev');
      window.setTimeout(() => setFlipDir(null), 420);
    }
    onNavigate(next);
  };

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onExit();
      } else if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault();
        go(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        go(-1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!active || total === 0) return null;

  return (
    <div className={`sn-present-chrome ${bookMode ? 'book-mode' : ''}`}>
      {/* Book-Flip animated page-turn sheen */}
      {bookMode && flipDir && (
        <div className={`sn-book-flip-sheet flip-${flipDir}`} aria-hidden="true">
          <div className="sn-book-spine" />
        </div>
      )}

      {/* Subtle floating bottom controls */}
      <div className="sn-present-bar" onPointerDown={(e) => e.stopPropagation()}>
        <button
          type="button"
          className="sn-present-btn"
          onClick={() => go(-1)}
          disabled={safeIndex <= 0}
          aria-label="Previous page"
        >
          <ChevronLeft size={18} />
        </button>

        <div className="sn-present-info">
          <strong>{currentFrame?.title ?? `Page ${safeIndex + 1}`}</strong>
          <span>
            {safeIndex + 1} / {total} · {currentFrame?.sizePreset.toUpperCase()}
          </span>
        </div>

        <button
          type="button"
          className="sn-present-btn"
          onClick={() => go(1)}
          disabled={safeIndex >= total - 1}
          aria-label="Next page"
        >
          <ChevronRight size={18} />
        </button>

        <div className="sn-present-sep" />

        <button
          type="button"
          className={`sn-present-mode-btn ${bookMode ? 'active' : ''}`}
          onClick={onToggleBookMode}
          title="Switch between Slide View and Book Page-Flip View"
        >
          {bookMode ? <BookOpen size={15} /> : <Presentation size={15} />}
          <span>{bookMode ? 'Book Flip' : 'Slide View'}</span>
        </button>

        <button type="button" className="sn-present-exit" onClick={onExit} title="Exit Presentation (Esc)">
          <X size={16} /> Exit
        </button>
      </div>
    </div>
  );
}
