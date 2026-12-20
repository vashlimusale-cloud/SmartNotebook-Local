import * as pdfjsLib from 'pdfjs-dist';
// @ts-expect-error Vite ?url asset import for offline bundled pdf.js worker
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PdfImportedPage } from '@smartnotebook/shared-protocol';
import { uploadImageAsset } from './hostClient';

// Bundle worker locally via Vite ?url so PDF rendering is 100% offline
pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const TARGET_WORLD_WIDTH = 1050; // Calibrated A4 width in world units (21cm * 50u/cm)
const RENDER_SCALE = 2.0; // Crisp high-DPI rasterization for zooming/annotation

export async function inspectLocalPdf(file: File): Promise<{ pageCount: number; fileName: string }> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;
  try {
    return {
      pageCount: pdf.numPages,
      fileName: file.name,
    };
  } finally {
    await loadingTask.destroy();
  }
}

export async function renderAndUploadPdfPages(params: {
  file: File;
  fromPage: number;
  toPage: number;
  onProgress?: (current: number, total: number) => void;
}): Promise<PdfImportedPage[]> {
  const { file, onProgress } = params;
  const bytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;

  const baseName = file.name.replace(/\.pdf$/i, '').trim() || 'PDF';
  const start = Math.max(1, Math.min(pdf.numPages, params.fromPage));
  const end = Math.max(start, Math.min(pdf.numPages, params.toPage));
  const total = end - start + 1;
  const results: PdfImportedPage[] = [];

  try {
    for (let pageNum = start; pageNum <= end; pageNum += 1) {
      onProgress?.(pageNum - start + 1, total);
      const page = await pdf.getPage(pageNum);
      const viewport = page.getViewport({ scale: RENDER_SCALE });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable for PDF rendering');

      // White paper backdrop so transparent PDFs render crisply
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport, canvas }).promise;

      const dataUrl = canvas.toDataURL('image/png');
      const uploaded = await uploadImageAsset(dataUrl, 'image/png');

      const aspect = canvas.height / canvas.width;
      const worldWidth = TARGET_WORLD_WIDTH;
      const worldHeight = Math.max(200, Math.round(worldWidth * aspect));

      results.push({
        assetId: uploaded.assetId,
        url: uploaded.url,
        widthPx: canvas.width,
        heightPx: canvas.height,
        worldWidth,
        worldHeight,
        title: `${baseName} · p.${pageNum}`.slice(0, 80),
      });

      page.cleanup();
    }
    return results;
  } finally {
    await loadingTask.destroy();
  }
}
