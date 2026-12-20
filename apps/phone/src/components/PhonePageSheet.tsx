import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  FilePlus2,
  Trash2,
  X,
} from 'lucide-react';
import {
  PAGE_SIZE_PRESETS,
  type CanvasBackground,
  type FrameObject,
  type PageSizePreset,
} from '@smartnotebook/shared-protocol';

export interface PhonePageSheetProps {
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
}

export function PhonePageSheet({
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
}: PhonePageSheetProps) {
  const [sizePreset, setSizePreset] = useState<PageSizePreset>('a4');
  const [bgTemplate, setBgTemplate] = useState<CanvasBackground>('ruled');

  if (!open) return null;

  const sorted = [...frames].sort((a, b) => a.order - b.order);
  const activeIdx = sorted.findIndex((f) => f.id === activeFrameId);

  const handleAdd = () => {
    const dims = PAGE_SIZE_PRESETS[sizePreset];
    onCreateFrame({
      title: `Page ${sorted.length + 1}`,
      sizePreset,
      width: dims.width,
      height: dims.height,
      background: bgTemplate,
    });
  };

  const move = (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= sorted.length) return;
    const ids = sorted.map((f) => f.id);
    const [item] = ids.splice(idx, 1);
    ids.splice(target, 0, item);
    onReorderFrames(ids);
  };

  const stepPage = (delta: -1 | 1) => {
    if (sorted.length === 0) return;
    const base = activeIdx >= 0 ? activeIdx : 0;
    const next = Math.max(0, Math.min(sorted.length - 1, base + delta));
    onSelectFrame(sorted[next].id);
  };

  return (
    <div className="pdrawer-backdrop" onClick={onClose}>
      <div className="sn-phone-sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Pages & Remote">
        <div className="sn-phone-sheet-head">
          <strong>Pages ({sorted.length})</strong>
          <button type="button" className="pdrawer-close" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {/* Remote Slide Prev/Next + Focus Mask */}
        <div className="sn-phone-remote-row">
          <button
            type="button"
            className="sn-phone-remote-btn"
            disabled={sorted.length === 0 || activeIdx <= 0}
            onClick={() => stepPage(-1)}
          >
            <ChevronLeft size={16} /> Prev
          </button>
          <button
            type="button"
            className={`sn-phone-remote-btn ${focusMaskEnabled ? 'active' : ''}`}
            disabled={!activeFrameId}
            onClick={onToggleFocusMask}
          >
            {focusMaskEnabled ? <Eye size={14} /> : <EyeOff size={14} />}
            Mask
          </button>
          <button
            type="button"
            className="sn-phone-remote-btn"
            disabled={sorted.length === 0 || (activeIdx >= 0 && activeIdx >= sorted.length - 1)}
            onClick={() => stepPage(1)}
          >
            Next <ChevronRight size={16} />
          </button>
        </div>

        {/* Add Page Bar */}
        <div className="sn-phone-add-box">
          <div className="sn-phone-seg">
            {(['a4', 'a5', 'custom'] as PageSizePreset[]).map((p) => (
              <button
                key={p}
                type="button"
                className={sizePreset === p ? 'active' : ''}
                onClick={() => setSizePreset(p)}
              >
                {p.toUpperCase()}
              </button>
            ))}
          </div>
          <div className="sn-phone-seg">
            {(['plain', 'ruled', 'graph'] as CanvasBackground[]).map((tpl) => (
              <button
                key={tpl}
                type="button"
                className={bgTemplate === tpl ? 'active' : ''}
                onClick={() => setBgTemplate(tpl)}
              >
                {tpl[0].toUpperCase() + tpl.slice(1)}
              </button>
            ))}
          </div>
          <button type="button" className="pdrawer-primary-btn" onClick={handleAdd}>
            <FilePlus2 size={15} /> Add Page Frame
          </button>
        </div>

        {activeFrameId && (
          <button
            type="button"
            className="pdrawer-toggle-btn"
            style={{ justifyContent: 'center' }}
            onClick={() => {
              onSelectFrame(null);
              onClose();
            }}
          >
            Exit Page Focus (Infinite Canvas)
          </button>
        )}

        {/* Ordered Page List */}
        <div className="sn-phone-page-list">
          {sorted.length === 0 ? (
            <p className="sn-ps-empty">No pages yet. Tap Add Page Frame above.</p>
          ) : (
            sorted.map((frame, idx) => (
              <div
                key={frame.id}
                className={`sn-phone-page-row ${frame.id === activeFrameId ? 'active' : ''}`}
                onClick={() => {
                  onSelectFrame(frame.id);
                  onClose();
                }}
              >
                <span className="sn-phone-page-num">{idx + 1}</span>
                <div className="sn-phone-page-info">
                  <strong>{frame.title}</strong>
                  <span>
                    {frame.sizePreset.toUpperCase()} · {frame.background}
                  </span>
                </div>
                <div className="sn-phone-page-actions" onClick={(e) => e.stopPropagation()}>
                  <button
                    type="button"
                    onClick={() => {
                      const nextBg: CanvasBackground =
                        frame.background === 'plain'
                          ? 'ruled'
                          : frame.background === 'ruled'
                            ? 'graph'
                            : 'plain';
                      onUpdateFrame({ ...frame, background: nextBg });
                    }}
                    title="Cycle page template"
                  >
                    {frame.background[0].toUpperCase()}
                  </button>
                  <button type="button" disabled={idx === 0} onClick={() => move(idx, -1)}>
                    <ArrowUp size={13} />
                  </button>
                  <button type="button" disabled={idx === sorted.length - 1} onClick={() => move(idx, 1)}>
                    <ArrowDown size={13} />
                  </button>
                  <button type="button" onClick={() => onDuplicateFrame(frame.id)}>
                    <Copy size={13} />
                  </button>
                  <button type="button" className="danger" onClick={() => onDeleteFrame(frame.id)}>
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
