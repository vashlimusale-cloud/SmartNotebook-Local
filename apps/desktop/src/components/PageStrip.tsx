import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Copy,
  Eye,
  EyeOff,
  FileDown,
  FilePlus2,
  Presentation,
  Trash2,
  X,
} from 'lucide-react';
import {
  PAGE_SIZE_PRESETS,
  type CanvasBackground,
  type FrameObject,
  type PageSizePreset,
} from '@smartnotebook/shared-protocol';

export interface PageStripProps {
  open: boolean;
  onClose: () => void;
  frames: FrameObject[];
  activeFrameId: string | null;
  focusMaskEnabled: boolean;
  onSelectFrame: (frameId: string | null) => void;
  onToggleFocusMask: () => void;
  onCreateFrame: (opts: {
    title: string;
    sizePreset: PageSizePreset;
    width: number;
    height: number;
    background: CanvasBackground;
  }) => void;
  onUpdateFrame: (frame: FrameObject) => void;
  onDuplicateFrame: (frameId: string) => void;
  onReorderFrames: (orderedIds: string[]) => void;
  onDeleteFrame: (frameId: string) => void;
  onStartPresentation: (bookMode: boolean) => void;
  onOpenPdfExport: () => void;
}

export function PageStrip({
  open,
  onClose,
  frames,
  activeFrameId,
  focusMaskEnabled,
  onSelectFrame,
  onToggleFocusMask,
  onCreateFrame,
  onUpdateFrame,
  onDuplicateFrame,
  onReorderFrames,
  onDeleteFrame,
  onStartPresentation,
  onOpenPdfExport,
}: PageStripProps) {
  const [sizePreset, setSizePreset] = useState<PageSizePreset>('a4');
  const [customW, setCustomW] = useState(1200);
  const [customH, setCustomH] = useState(800);
  const [bgTemplate, setBgTemplate] = useState<CanvasBackground>('ruled');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [titleDraft, setTitleDraft] = useState('');

  if (!open) return null;

  const sorted = [...frames].sort((a, b) => a.order - b.order);

  const handleAddPage = () => {
    const dims =
      sizePreset === 'custom'
        ? { width: Math.max(300, Math.min(4000, customW)), height: Math.max(250, Math.min(4000, customH)) }
        : PAGE_SIZE_PRESETS[sizePreset];
    onCreateFrame({
      title: `Page ${sorted.length + 1}`,
      sizePreset,
      width: dims.width,
      height: dims.height,
      background: bgTemplate,
    });
  };

  const moveFrame = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= sorted.length) return;
    const ids = sorted.map((f) => f.id);
    const [item] = ids.splice(index, 1);
    ids.splice(target, 0, item);
    onReorderFrames(ids);
  };

  return (
    <aside className="sn-page-strip" aria-label="Pages & Frames" onPointerDown={(e) => e.stopPropagation()}>
      <div className="sn-ps-header">
        <div className="sn-ps-title">
          <strong>Pages</strong>
          <span className="sn-ps-count">{sorted.length}</span>
        </div>
        <button type="button" className="sn-ps-close" onClick={onClose} aria-label="Close Pages">
          <X size={16} />
        </button>
      </div>

      {/* Mode & Export Quick Bar */}
      <div className="sn-ps-actions">
        <button
          type="button"
          className={`sn-ps-pill ${focusMaskEnabled ? 'active' : ''}`}
          onClick={onToggleFocusMask}
          disabled={!activeFrameId}
          title="Dim canvas outside the active page frame"
        >
          {focusMaskEnabled ? <Eye size={13} /> : <EyeOff size={13} />}
          Focus Mask
        </button>
        <button
          type="button"
          className="sn-ps-pill"
          onClick={() => onStartPresentation(false)}
          disabled={sorted.length === 0}
          title="Full-screen Slide / PPT Presentation View"
        >
          <Presentation size={13} /> Present
        </button>
        <button
          type="button"
          className="sn-ps-pill"
          onClick={() => onStartPresentation(true)}
          disabled={sorted.length === 0}
          title="Book / Page-Flip View"
        >
          <BookOpen size={13} /> Flip
        </button>
        <button
          type="button"
          className="sn-ps-pill primary"
          onClick={onOpenPdfExport}
          title="Export multi-page Vector PDF"
        >
          <FileDown size={13} /> PDF
        </button>
      </div>

      {/* Add New Page Box */}
      <div className="sn-ps-creator">
        <div className="sn-ps-row">
          {(['a4', 'a5', 'custom'] as PageSizePreset[]).map((preset) => (
            <button
              key={preset}
              type="button"
              className={`sn-ps-seg ${sizePreset === preset ? 'active' : ''}`}
              onClick={() => setSizePreset(preset)}
            >
              {preset.toUpperCase()}
            </button>
          ))}
        </div>

        {sizePreset === 'custom' && (
          <div className="sn-ps-custom-dims">
            <label>
              W
              <input
                type="number"
                min={300}
                max={4000}
                value={customW}
                onChange={(e) => setCustomW(Number(e.target.value) || 1200)}
              />
            </label>
            <label>
              H
              <input
                type="number"
                min={250}
                max={4000}
                value={customH}
                onChange={(e) => setCustomH(Number(e.target.value) || 800)}
              />
            </label>
          </div>
        )}

        <div className="sn-ps-row">
          {(['plain', 'ruled', 'graph'] as CanvasBackground[]).map((tpl) => (
            <button
              key={tpl}
              type="button"
              className={`sn-ps-seg ${bgTemplate === tpl ? 'active' : ''}`}
              onClick={() => setBgTemplate(tpl)}
            >
              {tpl[0].toUpperCase() + tpl.slice(1)}
            </button>
          ))}
        </div>

        <button type="button" className="sn-ps-add-btn" onClick={handleAddPage}>
          <FilePlus2 size={15} /> Add Page Frame
        </button>
      </div>

      {/* Infinite Canvas Reset Option */}
      {activeFrameId && (
        <button
          type="button"
          className="sn-ps-infinite-btn"
          onClick={() => onSelectFrame(null)}
        >
          Return to Infinite Canvas View
        </button>
      )}

      {/* Ordered Page Cards */}
      <div className="sn-ps-list">
        {sorted.length === 0 ? (
          <p className="sn-ps-empty">
            No pages yet. Add an A4, A5, or Custom page above—or draw a large rectangle on the canvas to convert it into a page frame.
          </p>
        ) : (
          sorted.map((frame, index) => {
            const isActive = frame.id === activeFrameId;
            return (
              <div
                key={frame.id}
                className={`sn-ps-card ${isActive ? 'active' : ''}`}
                onClick={() => onSelectFrame(frame.id)}
              >
                <div className={`sn-ps-thumb tpl-${frame.background}`}>
                  <span className="sn-ps-num">{index + 1}</span>
                  <span className="sn-ps-badge">{frame.sizePreset.toUpperCase()}</span>
                </div>

                <div className="sn-ps-meta">
                  {editingId === frame.id ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const clean = titleDraft.trim();
                        if (clean) onUpdateFrame({ ...frame, title: clean });
                        setEditingId(null);
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        autoFocus
                        className="sn-ps-title-input"
                        value={titleDraft}
                        maxLength={80}
                        onChange={(e) => setTitleDraft(e.target.value)}
                        onBlur={() => {
                          const clean = titleDraft.trim();
                          if (clean && clean !== frame.title) {
                            onUpdateFrame({ ...frame, title: clean });
                          }
                          setEditingId(null);
                        }}
                      />
                    </form>
                  ) : (
                    <div
                      className="sn-ps-name"
                      onDoubleClick={(e) => {
                        e.stopPropagation();
                        setEditingId(frame.id);
                        setTitleDraft(frame.title);
                      }}
                      title="Double-click to rename page"
                    >
                      {frame.title}
                    </div>
                  )}

                  <div className="sn-ps-tpl-row" onClick={(e) => e.stopPropagation()}>
                    {(['plain', 'ruled', 'graph'] as CanvasBackground[]).map((tpl) => (
                      <button
                        key={tpl}
                        type="button"
                        className={`sn-ps-mini-tpl ${frame.background === tpl ? 'active' : ''}`}
                        onClick={() => onUpdateFrame({ ...frame, background: tpl })}
                      >
                        {tpl[0].toUpperCase()}
                      </button>
                    ))}
                  </div>

                  <div className="sn-ps-card-btns" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => moveFrame(index, -1)}
                      title="Move page up"
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      disabled={index === sorted.length - 1}
                      onClick={() => moveFrame(index, 1)}
                      title="Move page down"
                    >
                      <ArrowDown size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onDuplicateFrame(frame.id)}
                      title="Duplicate page & contents"
                    >
                      <Copy size={12} />
                    </button>
                    <button
                      type="button"
                      className="danger"
                      onClick={() => onDeleteFrame(frame.id)}
                      title="Delete page frame (keeps ink)"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
