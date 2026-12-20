import { useEffect, useState } from 'react';
import { CheckSquare, FileDown, Square, X } from 'lucide-react';
import type {
  FrameObject,
  ImageObject,
  LayerRecord,
  ShapeObject,
  StrokeRecord,
  TextObject,
} from '@smartnotebook/shared-protocol';
import { exportNotebookToVectorPdf } from '../lib/pdfExport';
import { getHostHttpOrigin } from '../lib/hostClient';

export interface PdfExportModalProps {
  open: boolean;
  onClose: () => void;
  notebookTitle: string;
  frames: FrameObject[];
  strokes: StrokeRecord[];
  shapes: ShapeObject[];
  texts: TextObject[];
  images: ImageObject[];
  layers: LayerRecord[];
}

export function PdfExportModal({
  open,
  onClose,
  notebookTitle,
  frames,
  strokes,
  shapes,
  texts,
  images,
  layers,
}: PdfExportModalProps) {
  const sorted = [...frames].sort((a, b) => a.order - b.order);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [includeBackgrounds, setIncludeBackgrounds] = useState(true);
  const [includeMeasurements, setIncludeMeasurements] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedIds(sorted.map((f) => f.id));
      setErrorMsg(null);
    }
  }, [open, frames.length]);

  if (!open) return null;

  const allSelected = sorted.length > 0 && selectedIds.length === sorted.length;

  const toggleId = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleExport = async () => {
    setExporting(true);
    setErrorMsg(null);
    try {
      const pdfBytes = await exportNotebookToVectorPdf({
        notebookTitle,
        frames: sorted,
        strokes,
        shapes,
        texts,
        images,
        layers,
        selectedFrameIds: sorted.length > 0 ? selectedIds : undefined,
        includeBackgrounds,
        includeMeasurements,
        loadImageBytes: async (img) => {
          const res = await fetch(`${getHostHttpOrigin()}/api/assets/${img.notebookId}/${img.assetId}`);
          if (!res.ok) return null;
          const buf = await res.arrayBuffer();
          return { bytes: new Uint8Array(buf), mimeType: img.mimeType };
        },
      });

      const blob = new Blob([pdfBytes.slice().buffer], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const safeName = (notebookTitle || 'SmartNotebook').replace(/[^\w\- ]+/g, '').trim() || 'SmartNotebook';
      a.href = url;
      a.download = `${safeName}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 4000);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PDF export failed');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="sn-pdf-modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Export Vector PDF">
        <div className="modal-header">
          <strong style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <FileDown size={17} /> Export Vector PDF
          </strong>
          <button type="button" className="btn-icon" onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <p className="sn-pdf-sub">
          Generates a crisp, 100% offline vector PDF preserving page order, sizes, templates, strokes, shapes, text, and images.
        </p>

        {/* Page Selection Preview Grid */}
        {sorted.length > 0 ? (
          <div className="sn-pdf-pages-box">
            <div className="sn-pdf-pages-head">
              <span>
                Pages ({selectedIds.length} of {sorted.length} selected)
              </span>
              <button
                type="button"
                className="sn-pdf-link-btn"
                onClick={() => setSelectedIds(allSelected ? [] : sorted.map((f) => f.id))}
              >
                {allSelected ? 'Deselect All' : 'Select All'}
              </button>
            </div>

            <div className="sn-pdf-preview-grid">
              {sorted.map((frame, idx) => {
                const checked = selectedIds.includes(frame.id);
                return (
                  <button
                    key={frame.id}
                    type="button"
                    className={`sn-pdf-page-card ${checked ? 'selected' : ''}`}
                    onClick={() => toggleId(frame.id)}
                  >
                    <div className={`sn-pdf-mini-paper tpl-${frame.background}`}>
                      <span className="sn-pdf-page-num">{idx + 1}</span>
                      <span className="sn-pdf-page-check">
                        {checked ? <CheckSquare size={14} /> : <Square size={14} />}
                      </span>
                    </div>
                    <span className="sn-pdf-page-title">{frame.title}</span>
                    <span className="sn-pdf-page-meta">
                      {frame.sizePreset.toUpperCase()} · {frame.background}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="sn-pdf-empty-note">
            No explicit page frames yet—will export the entire infinite canvas fitted onto an A4 vector page.
          </div>
        )}

        {/* Export Options */}
        <div className="sn-pdf-options">
          <label className="sn-pdf-check">
            <input
              type="checkbox"
              checked={includeBackgrounds}
              onChange={(e) => setIncludeBackgrounds(e.target.checked)}
            />
            <span>Include per-page paper templates (Plain / Ruled / Graph)</span>
          </label>
          <label className="sn-pdf-check">
            <input
              type="checkbox"
              checked={includeMeasurements}
              onChange={(e) => setIncludeMeasurements(e.target.checked)}
            />
            <span>Include pinned shape measurement labels</span>
          </label>
        </div>

        {errorMsg && <div className="sn-pdf-error">{errorMsg}</div>}

        <div className="sn-pdf-footer">
          <button type="button" className="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={exporting || (sorted.length > 0 && selectedIds.length === 0)}
            onClick={handleExport}
          >
            <FileDown size={15} />
            {exporting
              ? 'Generating PDF…'
              : `Export ${sorted.length > 0 ? `${selectedIds.length} Page${selectedIds.length === 1 ? '' : 's'}` : 'Canvas'} PDF`}
          </button>
        </div>
      </div>
    </div>
  );
}
