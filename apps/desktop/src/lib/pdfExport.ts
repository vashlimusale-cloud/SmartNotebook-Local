import {
  PDFDocument,
  StandardFonts,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  rectangle,
  clip,
  endPath,
  degrees,
} from 'pdf-lib';
import {
  formatShapeMeasurement,
  getArrowHeadPoints,
  rectsIntersect,
  WORLD_UNITS_PER_CM,
  type FrameObject,
  type ImageObject,
  type LayerRecord,
  type ShapeObject,
  type StrokeRecord,
  type TextObject,
} from '@smartnotebook/shared-protocol';

const PT_PER_CM = 28.3465;

export interface PdfExportOptions {
  notebookTitle?: string;
  frames: FrameObject[];
  strokes: StrokeRecord[];
  shapes: ShapeObject[];
  texts: TextObject[];
  images: ImageObject[];
  layers: LayerRecord[];
  /** If omitted or empty, exports all frames in explicit order. */
  selectedFrameIds?: string[];
  includeBackgrounds?: boolean;
  includeMeasurements?: boolean;
  /** Optional loader returning raw PNG or JPEG bytes for an embedded ImageObject. */
  loadImageBytes?: (img: ImageObject) => Promise<{ bytes: Uint8Array; mimeType: string } | null>;
}

function parseHexColor(hex: string | null | undefined) {
  if (!hex || typeof hex !== 'string') return rgb(0.06, 0.09, 0.16);
  const clean = hex.replace('#', '');
  if (clean.length < 6) return rgb(0.06, 0.09, 0.16);
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return rgb(0.06, 0.09, 0.16);
  }
  return rgb(r, g, b);
}

/** Standard Helvetica uses WinAnsi encoding; replace unsupported glyphs safely. */
function toWinAnsiSafe(text: string): string {
  return text
    .replace(/×/g, 'x')
    .replace(/·/g, '-')
    .replace(/°/g, ' deg')
    .replace(/–|—/g, '-')
    .replace(/[^\x20-\x7E\n\r]/g, '');
}

export function getPdfPageDimensionsPt(frame: FrameObject): { widthPt: number; heightPt: number } {
  const isLandscape = frame.width > frame.height;
  if (frame.sizePreset === 'a4') {
    return isLandscape
      ? { widthPt: 841.89, heightPt: 595.28 }
      : { widthPt: 595.28, heightPt: 841.89 };
  }
  if (frame.sizePreset === 'a5') {
    return isLandscape
      ? { widthPt: 595.28, heightPt: 419.53 }
      : { widthPt: 419.53, heightPt: 595.28 };
  }
  const wPt = Math.max(144, Math.min(4000, (frame.width / WORLD_UNITS_PER_CM) * PT_PER_CM));
  const hPt = Math.max(144, Math.min(4000, (frame.height / WORLD_UNITS_PER_CM) * PT_PER_CM));
  return { widthPt: wPt, heightPt: hPt };
}

function getStrokeBounds(stroke: StrokeRecord) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of stroke.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  const pad = Math.max(4, stroke.size);
  return {
    x: minX - pad,
    y: minY - pad,
    width: Math.max(1, maxX - minX + pad * 2),
    height: Math.max(1, maxY - minY + pad * 2),
  };
}

function getShapeBounds(shape: ShapeObject) {
  if (shape.vertices && shape.vertices.length >= 2) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const v of shape.vertices) {
      if (v.x < minX) minX = v.x;
      if (v.y < minY) minY = v.y;
      if (v.x > maxX) maxX = v.x;
      if (v.y > maxY) maxY = v.y;
    }
    const pad = Math.max(6, shape.strokeWidth);
    return {
      x: minX - pad,
      y: minY - pad,
      width: Math.max(1, maxX - minX + pad * 2),
      height: Math.max(1, maxY - minY + pad * 2),
    };
  }
  return {
    x: shape.x - shape.strokeWidth,
    y: shape.y - shape.strokeWidth,
    width: shape.width + shape.strokeWidth * 2,
    height: shape.height + shape.strokeWidth * 2,
  };
}

function buildFallbackFrame(
  strokes: StrokeRecord[],
  shapes: ShapeObject[],
  texts: TextObject[],
  images: ImageObject[],
): FrameObject {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const expand = (x: number, y: number, w: number, h: number) => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };
  for (const s of strokes) {
    const b = getStrokeBounds(s);
    expand(b.x, b.y, b.width, b.height);
  }
  for (const sh of shapes) {
    const b = getShapeBounds(sh);
    expand(b.x, b.y, b.width, b.height);
  }
  for (const t of texts) expand(t.x, t.y, t.width, t.fontSize * 2);
  for (const img of images) expand(img.x, img.y, img.width, img.height);

  if (!Number.isFinite(minX)) {
    return {
      id: '00000000-0000-4000-8000-000000000001',
      kind: 'frame',
      title: 'Page 1',
      order: 0,
      x: 0,
      y: 0,
      width: 1050,
      height: 1485,
      sizePreset: 'a4',
      background: 'plain',
      createdAtMs: Date.now(),
    };
  }
  const pad = 48;
  return {
    id: '00000000-0000-4000-8000-000000000001',
    kind: 'frame',
    title: 'Canvas',
    order: 0,
    x: minX - pad,
    y: minY - pad,
    width: Math.max(400, maxX - minX + pad * 2),
    height: Math.max(300, maxY - minY + pad * 2),
    sizePreset: 'a4',
    background: 'plain',
    createdAtMs: Date.now(),
  };
}

/**
 * Generates a crisp, 100% offline vector-first multi-page PDF using pdf-lib.
 */
export async function exportNotebookToVectorPdf(options: PdfExportOptions): Promise<Uint8Array> {
  const {
    notebookTitle = 'SmartNotebook',
    frames,
    strokes,
    shapes,
    texts,
    images,
    layers,
    selectedFrameIds,
    includeBackgrounds = true,
    includeMeasurements = true,
    loadImageBytes,
  } = options;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(toWinAnsiSafe(notebookTitle));
  pdfDoc.setCreator('SmartNotebook Local (Phase 4 Vector PDF)');
  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);

  // Deduplicate and strictly sort frames by explicit page order
  const orderedAll = [...frames].sort((a, b) => a.order - b.order);
  const seen = new Set<string>();
  const uniqueOrdered = orderedAll.filter((f) => {
    if (seen.has(f.id)) return false;
    seen.add(f.id);
    return true;
  });

  const selectedSet =
    selectedFrameIds && selectedFrameIds.length > 0 ? new Set(selectedFrameIds) : null;
  let targetFrames = selectedSet
    ? uniqueOrdered.filter((f) => selectedSet.has(f.id))
    : uniqueOrdered;

  if (targetFrames.length === 0) {
    targetFrames = [buildFallbackFrame(strokes, shapes, texts, images)];
  }

  const visibleLayerIds = new Set(layers.filter((l) => l.visible).map((l) => l.id));
  const layerOrderMap = new Map(layers.map((l) => [l.id, l.order]));
  const isVisible = (layerId?: string) => !layerId || visibleLayerIds.size === 0 || visibleLayerIds.has(layerId);

  const visibleStrokes = strokes
    .filter((s) => isVisible(s.layerId))
    .sort((a, b) => (layerOrderMap.get(a.layerId ?? '') ?? 0) - (layerOrderMap.get(b.layerId ?? '') ?? 0));
  const visibleShapes = shapes
    .filter((sh) => isVisible(sh.layerId))
    .sort((a, b) => (layerOrderMap.get(a.layerId ?? '') ?? 0) - (layerOrderMap.get(b.layerId ?? '') ?? 0));
  const visibleTexts = texts.filter((t) => isVisible(t.layerId));
  const visibleImages = images.filter((img) => isVisible(img.layerId));

  for (const frame of targetFrames) {
    const { widthPt, heightPt } = getPdfPageDimensionsPt(frame);
    const page = pdfDoc.addPage([widthPt, heightPt]);

    const scaleX = widthPt / frame.width;
    const scaleY = heightPt / frame.height;
    const uniformScale = Math.min(scaleX, scaleY);
    const offsetXPt = (widthPt - frame.width * uniformScale) * 0.5;
    const offsetYPt = (heightPt - frame.height * uniformScale) * 0.5;

    const toPdfX = (wx: number) => offsetXPt + (wx - frame.x) * uniformScale;
    const toPdfY = (wy: number) => heightPt - offsetYPt - (wy - frame.y) * uniformScale;

    // 1. Page white background + per-page vector template (Plain / Ruled / Graph)
    page.drawRectangle({
      x: 0,
      y: 0,
      width: widthPt,
      height: heightPt,
      color: rgb(1, 1, 1),
    });

    page.pushOperators(
      pushGraphicsState(),
      rectangle(0, 0, widthPt, heightPt),
      clip(),
      endPath(),
    );

    if (includeBackgrounds) {
      if (frame.background === 'ruled') {
        const lineStep = 36;
        for (let wy = frame.y + lineStep; wy < frame.y + frame.height; wy += lineStep) {
          const py = toPdfY(wy);
          page.drawLine({
            start: { x: 0, y: py },
            end: { x: widthPt, y: py },
            thickness: 0.55,
            color: rgb(0.84, 0.89, 0.96),
          });
        }
        const marginX = toPdfX(frame.x + 72);
        page.drawLine({
          start: { x: marginX, y: 0 },
          end: { x: marginX, y: heightPt },
          thickness: 0.75,
          color: rgb(0.95, 0.72, 0.72),
        });
      } else if (frame.background === 'graph') {
        const minor = 25; // 0.5 cm
        for (let i = 1; i * minor < frame.width; i += 1) {
          const px = toPdfX(frame.x + i * minor);
          const isMajor = i % 2 === 0;
          page.drawLine({
            start: { x: px, y: 0 },
            end: { x: px, y: heightPt },
            thickness: isMajor ? 0.65 : 0.35,
            color: isMajor ? rgb(0.8, 0.86, 0.94) : rgb(0.9, 0.93, 0.97),
          });
        }
        for (let j = 1; j * minor < frame.height; j += 1) {
          const py = toPdfY(frame.y + j * minor);
          const isMajor = j % 2 === 0;
          page.drawLine({
            start: { x: 0, y: py },
            end: { x: widthPt, y: py },
            thickness: isMajor ? 0.65 : 0.35,
            color: isMajor ? rgb(0.8, 0.86, 0.94) : rgb(0.9, 0.93, 0.97),
          });
        }
      }
    }

    const frameRect = { x: frame.x, y: frame.y, width: frame.width, height: frame.height };

    // 2. Embedded Images
    if (loadImageBytes) {
      for (const img of visibleImages) {
        if (!rectsIntersect(frameRect, { x: img.x, y: img.y, width: img.width, height: img.height })) {
          continue;
        }
        try {
          const loaded = await loadImageBytes(img);
          if (!loaded) continue;
          const embedded =
            loaded.mimeType === 'image/png'
              ? await pdfDoc.embedPng(loaded.bytes)
              : loaded.mimeType === 'image/jpeg'
                ? await pdfDoc.embedJpg(loaded.bytes)
                : null;
          if (!embedded) continue;
          const wPt = img.width * uniformScale;
          const hPt = img.height * uniformScale;
          page.drawImage(embedded, {
            x: toPdfX(img.x),
            y: toPdfY(img.y + img.height),
            width: wPt,
            height: hPt,
            rotate: img.rotation ? degrees(-img.rotation) : undefined,
          });
        } catch {
          // Gracefully skip unreadable image
        }
      }
    }

    // 3. Vector Strokes
    for (const stroke of visibleStrokes) {
      if (stroke.points.length === 0) continue;
      if (!rectsIntersect(frameRect, getStrokeBounds(stroke))) continue;

      const color = parseHexColor(stroke.color);
      const thickness = Math.max(0.6, stroke.size * uniformScale);
      const opacity = stroke.opacity ?? 1;

      if (stroke.points.length === 1) {
        const pt = stroke.points[0];
        page.drawCircle({
          x: toPdfX(pt.x),
          y: toPdfY(pt.y),
          size: thickness * 0.5,
          color,
          opacity,
        });
      } else {
        for (let i = 1; i < stroke.points.length; i += 1) {
          const a = stroke.points[i - 1];
          const b = stroke.points[i];
          page.drawLine({
            start: { x: toPdfX(a.x), y: toPdfY(a.y) },
            end: { x: toPdfX(b.x), y: toPdfY(b.y) },
            thickness,
            color,
            opacity,
          });
        }
      }
    }

    // 4. Vector Shapes (+ optional pinned measurements)
    for (const sh of visibleShapes) {
      if (!rectsIntersect(frameRect, getShapeBounds(sh))) continue;

      const borderColor = parseHexColor(sh.color);
      const fillColor = sh.fillColor ? parseHexColor(sh.fillColor) : undefined;
      const borderWidth = Math.max(0.75, sh.strokeWidth * uniformScale);
      const opacity = sh.opacity ?? 1;

      if ((sh.shapeType === 'line' || sh.shapeType === 'arrow') && sh.vertices && sh.vertices.length >= 2) {
        const [a, b] = sh.vertices;
        page.drawLine({
          start: { x: toPdfX(a.x), y: toPdfY(a.y) },
          end: { x: toPdfX(b.x), y: toPdfY(b.y) },
          thickness: borderWidth,
          color: borderColor,
          opacity,
        });
        if (sh.shapeType === 'arrow') {
          const head = getArrowHeadPoints(a.x, a.y, b.x, b.y, sh.strokeWidth);
          page.drawLine({
            start: { x: toPdfX(b.x), y: toPdfY(b.y) },
            end: { x: toPdfX(head.left.x), y: toPdfY(head.left.y) },
            thickness: borderWidth,
            color: borderColor,
            opacity,
          });
          page.drawLine({
            start: { x: toPdfX(b.x), y: toPdfY(b.y) },
            end: { x: toPdfX(head.right.x), y: toPdfY(head.right.y) },
            thickness: borderWidth,
            color: borderColor,
            opacity,
          });
        }
      } else if (
        (sh.shapeType === 'triangle' || sh.shapeType === 'polygon') &&
        sh.vertices &&
        sh.vertices.length >= 3
      ) {
        for (let i = 0; i < sh.vertices.length; i += 1) {
          const a = sh.vertices[i];
          const b = sh.vertices[(i + 1) % sh.vertices.length];
          page.drawLine({
            start: { x: toPdfX(a.x), y: toPdfY(a.y) },
            end: { x: toPdfX(b.x), y: toPdfY(b.y) },
            thickness: borderWidth,
            color: borderColor,
            opacity,
          });
        }
      } else if (sh.shapeType === 'circle' || sh.shapeType === 'ellipse') {
        page.drawEllipse({
          x: toPdfX(sh.x + sh.width * 0.5),
          y: toPdfY(sh.y + sh.height * 0.5),
          xScale: sh.width * 0.5 * uniformScale,
          yScale: sh.height * 0.5 * uniformScale,
          borderColor,
          borderWidth,
          color: fillColor,
          opacity: fillColor ? opacity : undefined,
          borderOpacity: opacity,
        });
      } else if (sh.shapeType === 'arc') {
        const cx = sh.x + sh.width * 0.5;
        const cy = sh.y + sh.height * 0.5;
        const r = Math.max(sh.width, sh.height) * 0.5;
        const startDeg = sh.startAngleDeg ?? 0;
        const endDeg = sh.endAngleDeg ?? 90;
        const steps = Math.max(16, Math.ceil(Math.abs(endDeg - startDeg) / 5));
        for (let i = 0; i < steps; i += 1) {
          const a0 = ((startDeg + ((endDeg - startDeg) * i) / steps) * Math.PI) / 180;
          const a1 = ((startDeg + ((endDeg - startDeg) * (i + 1)) / steps) * Math.PI) / 180;
          page.drawLine({
            start: { x: toPdfX(cx + Math.cos(a0) * r), y: toPdfY(cy + Math.sin(a0) * r) },
            end: { x: toPdfX(cx + Math.cos(a1) * r), y: toPdfY(cy + Math.sin(a1) * r) },
            thickness: borderWidth,
            color: borderColor,
            opacity,
          });
        }
      } else {
        // Rectangle / Square
        page.drawRectangle({
          x: toPdfX(sh.x),
          y: toPdfY(sh.y + sh.height),
          width: sh.width * uniformScale,
          height: sh.height * uniformScale,
          borderColor,
          borderWidth,
          color: fillColor,
          opacity: fillColor ? opacity : undefined,
          borderOpacity: opacity,
          rotate: sh.rotation ? degrees(-sh.rotation) : undefined,
        });
      }

      if (includeMeasurements && sh.showMeasurements) {
        const m = formatShapeMeasurement(sh);
        const safeLabel = toWinAnsiSafe(m.label);
        if (safeLabel) {
          page.drawText(safeLabel, {
            x: Math.max(8, Math.min(widthPt - 100, toPdfX(m.anchorX) - 24)),
            y: Math.max(8, Math.min(heightPt - 14, toPdfY(m.anchorY))),
            size: 8.5,
            font,
            color: rgb(0.12, 0.25, 0.68),
          });
        }
      }
    }

    // 5. Text Boxes
    for (const t of visibleTexts) {
      const approxHeight = Math.max(t.fontSize * 1.5, t.text.split('\n').length * t.fontSize * 1.35);
      if (!rectsIntersect(frameRect, { x: t.x, y: t.y, width: t.width, height: approxHeight })) {
        continue;
      }
      const fontSizePt = Math.max(7, t.fontSize * uniformScale);
      const color = parseHexColor(t.color);
      const lines = toWinAnsiSafe(t.text).split('\n');
      lines.forEach((line, idx) => {
        if (!line) return;
        page.drawText(line, {
          x: toPdfX(t.x),
          y: toPdfY(t.y + t.fontSize * (idx + 1) * 1.25),
          size: fontSizePt,
          font,
          color,
        });
      });
    }

    page.pushOperators(popGraphicsState());
  }

  return pdfDoc.save();
}
