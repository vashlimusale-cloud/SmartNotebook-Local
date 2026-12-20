import { useRef, useState } from 'react';
import { FileUp, Layers, X } from 'lucide-react';
import type { PdfImportedPage } from '@smartnotebook/shared-protocol';
import { inspectLocalPdf, renderAndUploadPdfPages } from '../lib/pdfImport';

interface PdfImportModalProps {
  open: boolean;
  onClose: () => void;
  onImportPages: (pdfName: string, pages: PdfImportedPage[]) => void;
}

export function PdfImportModal({ open, onClose, onImportPages }: PdfImportModalProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pageCount, setPageCount] = useState<number>(0);
  const [fromPage, setFromPage] = useState<number>(1);
  const [toPage, setToPage] = useState<number>(1);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleFilePick = async (file: File | null) => {
    setError(null);
    setSelectedFile(null);
    setPageCount(0);
    if (!file) return;
    try {
      setBusy(true);
      const info = await inspectLocalPdf(file);
      setSelectedFile(file);
      setPageCount(info.pageCount);
      setFromPage(1);
      setToPage(Math.min(info.pageCount, 30));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read PDF file.');
    } finally {
      setBusy(false);
    }
  };

  const handleImport = async () => {
    if (!selectedFile) return;
    setBusy(true);
    setError(null);
    try {
      const pages = await renderAndUploadPdfPages({
        file: selectedFile,
        fromPage,
        toPage,
        onProgress: (current, total) => setProgress({ current, total }),
      });
      onImportPages(selectedFile.name, pages);
      setSelectedFile(null);
      setPageCount(0);
      setProgress(null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'PDF import failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div
        className="modal-card sn-pdf-import-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Import PDF as Annotatable Pages"
      >
        <div className="modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FileUp size={18} />
            <strong>Import PDF (Offline Workbook Pages)</strong>
          </div>
          <button
            type="button"
            className="hud-icon-btn"
            disabled={busy}
            onClick={onClose}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <p className="muted-sm" style={{ marginBottom: 12 }}>
          Renders each PDF page 100% offline at high DPI into locked background Page Frames so you
          can write, highlight, erase, and use geometry tools right on top of worksheets or
          textbooks.
        </p>

        <input
          ref={fileRef}
          type="file"
          accept="application/pdf,.pdf"
          style={{ display: 'none' }}
          onChange={(e) => {
            void handleFilePick(e.target.files?.[0] ?? null);
            e.target.value = '';
          }}
        />

        <button
          type="button"
          className="pill-btn"
          style={{ width: '100%', justifyContent: 'center', marginBottom: 12 }}
          disabled={busy}
          onClick={() => fileRef.current?.click()}
        >
          <FileUp size={15} /> {selectedFile ? `Selected: ${selectedFile.name}` : 'Choose Local PDF File…'}
        </button>

        {pageCount > 0 && (
          <div className="sn-backup-form" style={{ marginBottom: 12 }}>
            <div className="muted-sm">
              <Layers size={13} style={{ verticalAlign: 'middle' }} /> {pageCount} page(s) detected
              — creates ordered Phase 4 Page Frames on a locked PDF background layer.
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label>
                <span>From Page</span>
                <input
                  type="number"
                  min={1}
                  max={pageCount}
                  value={fromPage}
                  disabled={busy}
                  onChange={(e) => setFromPage(Math.max(1, Math.min(pageCount, Number(e.target.value) || 1)))}
                />
              </label>
              <label>
                <span>To Page</span>
                <input
                  type="number"
                  min={fromPage}
                  max={pageCount}
                  value={toPage}
                  disabled={busy}
                  onChange={(e) => setToPage(Math.max(fromPage, Math.min(pageCount, Number(e.target.value) || fromPage)))}
                />
              </label>
            </div>
          </div>
        )}

        {progress && (
          <div className="sn-import-progress">
            <div className="muted-sm">
              Rendering page {progress.current} of {progress.total} offline…
            </div>
            <div className="sn-progress-bar">
              <div
                className="sn-progress-fill"
                style={{ width: `${Math.round((progress.current / progress.total) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {error && <div className="sn-backup-alert sn-backup-alert-warn">{error}</div>}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <button type="button" className="pill-btn" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="pill-btn primary"
            disabled={busy || !selectedFile || pageCount === 0}
            onClick={handleImport}
          >
            {busy ? 'Importing…' : `Import ${pageCount > 0 ? toPage - fromPage + 1 : ''} Page(s)`}
          </button>
        </div>
      </div>
    </div>
  );
}
