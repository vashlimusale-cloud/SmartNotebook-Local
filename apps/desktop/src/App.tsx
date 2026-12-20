import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ChevronUp,
  ClipboardPaste,
  Copy,
  FileDown,
  FileText,
  Presentation,
  Maximize,
  Maximize2,
  Menu,
  QrCode,
  Search,
  ShieldAlert,
  Sparkles,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  chunkPoints,
  clampZoom,
  computeCompassArcShape,
  createDefaultInstrumentsState,
  createOperationId,
  DEFAULT_LAYER_ID,
  DEFAULT_SNAPPING_SETTINGS,
  getToolDefaultOpacity,
  isLargeBoxForPageSuggestion,
  MAX_APPEND_BATCH_SIZE,
  NotebookDocument,
  packPoints,
  recognizeShape,
  screenToWorld,
  unpackPoints,
  worldToScreen,
  zoomAroundScreenPoint,
  type ActiveTool,
  type BackupRetentionPolicy,
  type BackupStatusInfo,
  type NotebookCoverStyle,
  type PdfImportedPage,
  type SearchHit,
  type AffineTransform,
  type CanvasBackground,
  type DrawingTool,
  type FrameObject,
  type PageSizePreset,
  type ImageObject,
  type InkPoint,
  type InkStyle,
  type InstrumentId,
  type InstrumentsState,
  type LayerRecord,
  type NotebookStatusInfo,
  type PairingInfo,
  type PairingRequestInfo,
  type PhoneFrame,
  type ServerMessage,
  type ShapeObject,
  type SnappingSettings,
  type StrokeRecord,
  type TextObject,
  type ViewportState,
} from '@smartnotebook/shared-protocol';
import { DockToolbar, type DockTab } from './components/DockToolbar';
import { PageStrip } from './components/PageStrip';
import { PdfExportModal } from './components/PdfExportModal';
import { PresentationOverlay } from './components/PresentationOverlay';
import { InstrumentsOverlay } from './components/InstrumentsOverlay';
import { LatencyHud } from './components/LatencyHud';
import { LayersPanel } from './components/LayersPanel';
import { GlobalSearchModal } from './components/GlobalSearchModal';
import { LibraryModal } from './components/LibraryModal';
import { PdfImportModal } from './components/PdfImportModal';
import { PairingApprovalToast } from './components/PairingApprovalToast';
import { PairingModal } from './components/PairingModal';
import { BackupModal, type LastRestoreBanner } from './components/BackupModal';
import { SidebarDrawer } from './components/SidebarDrawer';
import { SmartboardCanvas, type ActiveInkHandle } from './components/SmartboardCanvas';
import { DesktopHostClient, uploadImageAsset, type ConnectionState } from './lib/hostClient';
import { LatencyMetrics, type LatencySnapshot } from './lib/metrics';


interface TextEditorState {
  existingId: string | null;
  worldX: number;
  worldY: number;
  screenX: number;
  screenY: number;
  text: string;
  fontSize: number;
  color: string;
  width: number;
  rotation: number;
  layerId: string;
}

export function App() {
  const docRef = useRef(new NotebookDocument());
  const clientRef = useRef<DesktopHostClient | null>(null);
  const metricsRef = useRef(new LatencyMetrics());
  const activeInkRef = useRef<ActiveInkHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [strokes, setStrokes] = useState<StrokeRecord[]>([]);
  const [texts, setTexts] = useState<TextObject[]>([]);
  const [images, setImages] = useState<ImageObject[]>([]);
  const [shapes, setShapes] = useState<ShapeObject[]>([]);
  const [frames, setFrames] = useState<FrameObject[]>([]);
  const [activeFrameId, setActiveFrameId] = useState<string | null>(null);
  const [focusMaskEnabled, setFocusMaskEnabled] = useState(false);
  const [showPageStrip, setShowPageStrip] = useState(false);
  const [showPdfExport, setShowPdfExport] = useState(false);
  const [presentationMode, setPresentationMode] = useState<{ active: boolean; bookMode: boolean }>({
    active: false,
    bookMode: false,
  });
  const [boxToPageSuggestion, setBoxToPageSuggestion] = useState<ShapeObject | null>(null);
  const [instruments, setInstruments] = useState<InstrumentsState>(() =>
    createDefaultInstrumentsState(),
  );
  const [snapping, setSnapping] = useState<SnappingSettings>(() => ({
    ...DEFAULT_SNAPPING_SETTINGS,
  }));
  const [shapeSuggestion, setShapeSuggestion] = useState<{
    strokeId: string;
    shape: ShapeObject;
    confidence: number;
  } | null>(null);
  const [layers, setLayers] = useState<LayerRecord[]>([
    { id: DEFAULT_LAYER_ID, name: 'Notes', visible: true, locked: false, order: 0 },
  ]);
  const [activeLayerId, setActiveLayerId] = useState<string>(DEFAULT_LAYER_ID);
  const [background, setBackground] = useState<CanvasBackground>('graph');
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [viewport, setViewport] = useState<ViewportState>({ x: 0, y: 0, zoom: 1 });
  const [activeTool, setActiveTool] = useState<ActiveTool>('pen');
  const [inkStyle, setInkStyle] = useState<InkStyle>('crisp');
  const [color, setColor] = useState<string>('#0f172a');
  const [size, setSize] = useState<number>(4.5);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [clipboardIds, setClipboardIds] = useState<string[]>([]);
  const [textEditor, setTextEditor] = useState<TextEditorState | null>(null);
  const [pairingInfo, setPairingInfo] = useState<PairingInfo | null>(null);
  const [pendingRequests, setPendingRequests] = useState<PairingRequestInfo[]>([]);
  const [notebookStatus, setNotebookStatus] = useState<NotebookStatusInfo | null>(null);
  const [showNotebooks, setShowNotebooks] = useState(false);
  const [showLayers, setShowLayers] = useState(false);
  const [showDrawer, setShowDrawer] = useState(false);
  const [openDockTab, setOpenDockTab] = useState<DockTab>(null);
  const [showPairing, setShowPairing] = useState(false);
  const [showBackups, setShowBackups] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showPdfImport, setShowPdfImport] = useState(false);
  const pendingSearchJumpRef = useRef<SearchHit | null>(null);
  const [backupStatus, setBackupStatus] = useState<BackupStatusInfo | null>(null);
  const [lastRestoreBanner, setLastRestoreBanner] = useState<LastRestoreBanner | null>(null);
  const [showHud, setShowHud] = useState(true);
  const prevConnectedCountRef = useRef(0);
  const [fullscreenChromeHidden, setFullscreenChromeHidden] = useState(false);
  const [hudStats, setHudStats] = useState<LatencySnapshot>(() => metricsRef.current.getSnapshot());
  const [phoneFrames, setPhoneFrames] = useState<Map<string, PhoneFrame>>(new Map());

  const syncCommittedFromDoc = useCallback(() => {
    const snap = docRef.current.getSnapshot();
    setStrokes(docRef.current.getCommittedStrokes());
    setTexts(docRef.current.getTexts());
    setImages(docRef.current.getImages());
    setShapes(docRef.current.getShapes());
    setFrames(docRef.current.getFrames());
    setActiveFrameId(docRef.current.getActiveFrameId());
    setFocusMaskEnabled(docRef.current.isFocusMaskEnabled());
    setLayers(docRef.current.getLayers());
    setActiveLayerId(docRef.current.getActiveLayerId());
    setBackground(snap.background);
    setCanUndo(snap.canUndo);
    setCanRedo(snap.canRedo);
  }, []);

  const fitViewportToFrame = useCallback((frame: FrameObject, pad = 64) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const availW = Math.max(240, vw - pad * 2);
    const availH = Math.max(240, vh - pad * 2);
    const zoom = Math.max(0.25, Math.min(2.5, Math.min(availW / frame.width, availH / frame.height)));
    const x = vw * 0.5 - (frame.x + frame.width * 0.5) * zoom;
    const y = vh * 0.5 - (frame.y + frame.height * 0.5) * zoom;
    setViewport({ x, y, zoom });
  }, []);

  const recordRemoteLatency = useCallback(
    (
      msg: {
        authorSessionId: string;
        sequence: number;
        sentAtMs: number;
        clockOffsetMs?: number;
        serverSentAtMs: number;
      },
      immediate = false,
    ) => {
      const serverSent = msg.serverSentAtMs;
      const phoneOffset = msg.clockOffsetMs ?? 0;
      const desktopOffset = clientRef.current?.getClockOffsetMs() ?? 0;
      const measure = () => {
        const displayServerTime = Date.now() + desktopOffset;
        const sentServerTime = msg.sentAtMs + phoneOffset;
        metricsRef.current.recordRemoteEvent({
          sessionId: msg.authorSessionId,
          sequence: msg.sequence,
          e2eLatencyMs: displayServerTime - sentServerTime,
          serverToDisplayMs: displayServerTime - serverSent,
        });
      };
      if (immediate) measure();
      else requestAnimationFrame(measure);
    },
    [],
  );

  const handleActiveRenderTime = useCallback((ms: number) => {
    metricsRef.current.recordActiveRenderMs(ms);
  }, []);

  useEffect(() => {
    const client = new DesktopHostClient({
      onConnectionChange: setConnectionState,
      onClockSample: (rttMs, offsetMs) => {
        metricsRef.current.rttMs = rttMs;
        metricsRef.current.clockOffsetMs = offsetMs;
      },
      onMessage: (msg: ServerMessage) => {
        switch (msg.type) {
          case 'session:welcome':
            docRef.current.loadSnapshot(msg.snapshot);
            if (msg.pairing) {
              setPairingInfo(msg.pairing);
              setPendingRequests(msg.pairing.pendingRequests ?? []);
            }
            if (msg.notebook) setNotebookStatus(msg.notebook);
            if (msg.instruments) setInstruments(msg.instruments);
            if (msg.snapping) setSnapping(msg.snapping);
            activeInkRef.current?.clearAll();
            syncCommittedFromDoc();
            break;

          case 'pairing:request':
            setPendingRequests((prev) =>
              prev.some((r) => r.requestId === msg.request.requestId)
                ? prev
                : [...prev, msg.request],
            );
            break;

          case 'pairing:status': {
            const nextCount = msg.pairing.connectedPhones.length;
            // Auto-close QR pairing modal as soon as a phone pairs & connects!
            if (nextCount > prevConnectedCountRef.current) {
              setShowPairing(false);
            }
            prevConnectedCountRef.current = nextCount;
            setPairingInfo(msg.pairing);
            setPendingRequests(msg.pairing.pendingRequests ?? []);
            setPhoneFrames((prev) => {
              const activeIds = new Set(msg.pairing.connectedPhones.map((p) => p.sessionId));
              let changed = false;
              const next = new Map(prev);
              for (const k of next.keys()) {
                if (!activeIds.has(k)) {
                  next.delete(k);
                  activeInkRef.current?.hideRemoteCursor(k);
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
            break;
          }

          case 'notebook:status':
            setNotebookStatus(msg.notebook);
            break;

          case 'backup:status':
            setBackupStatus(msg.status);
            break;

          case 'backup:restore-result':
            setLastRestoreBanner({
              ok: msg.ok,
              snapshotId: msg.snapshotId,
              mode: msg.mode,
              preRestoreSnapshotId: msg.preRestoreSnapshotId,
              restoredNotebookId: msg.restoredNotebookId,
              error: msg.error,
            });
            break;

          case 'instruments:sync':
            setInstruments(msg.instruments);
            break;

          case 'snapping:sync':
            setSnapping(msg.settings);
            break;
          case 'frame:focus': {
            docRef.current.setFocusState(msg.frameId, msg.focusMaskEnabled);
            setActiveFrameId(msg.frameId);
            setFocusMaskEnabled(msg.focusMaskEnabled);
            if (msg.frameId) {
              const target = docRef.current.getFrames().find((f) => f.id === msg.frameId);
              if (target) fitViewportToFrame(target, 72);
            }
            break;
          }

          case 'cursor:move':
            activeInkRef.current?.setRemoteCursor(msg.cursor);
            break;

          case 'cursor:hide':
            activeInkRef.current?.hideRemoteCursor(msg.sessionId);
            break;

          case 'stroke:start':
            docRef.current.startStroke({
              strokeId: msg.strokeId,
              tool: msg.tool,
              style: msg.style,
              color: msg.color,
              size: msg.size,
              opacity: msg.opacity,
              point: msg.point,
              authorRole: msg.authorRole,
              authorSessionId: msg.authorSessionId,
              createdAtMs: msg.serverReceivedAtMs,
              layerId: msg.layerId,
            });
            activeInkRef.current?.startRemoteStroke(msg.strokeId, {
              tool: msg.tool,
              style: msg.style,
              color: msg.color,
              size: msg.size,
              opacity: msg.opacity,
              points: [msg.point],
            });
            metricsRef.current.recordRemotePoints(1);
            recordRemoteLatency(msg, true);
            break;

          case 'stroke:append': {
            const pts = msg.pts ? unpackPoints(msg.pts) : (msg.points ?? []);
            docRef.current.appendStroke(msg.strokeId, pts);
            activeInkRef.current?.appendRemotePoints(msg.strokeId, pts);
            metricsRef.current.recordRemotePoints(pts.length);
            recordRemoteLatency(msg, true);
            break;
          }

          case 'stroke:commit': {
            const finalPts = msg.pts ? unpackPoints(msg.pts) : msg.points;
            if (finalPts && finalPts.length > 0) {
              activeInkRef.current?.appendRemotePoints(msg.strokeId, finalPts);
              metricsRef.current.recordRemotePoints(finalPts.length);
            }
            docRef.current.commitStroke(msg.strokeId, finalPts);
            syncCommittedFromDoc();
            activeInkRef.current?.removeStrokeDeferred(msg.strokeId);
            recordRemoteLatency(msg, false);
            break;
          }

          case 'object:erase':
            docRef.current.eraseObjects(msg.strokeIds, msg.shapeIds ?? []);
            for (const id of msg.strokeIds) activeInkRef.current?.clearStrokeNow(id);
            syncCommittedFromDoc();
            recordRemoteLatency(msg, false);
            break;

          case 'object:erase-area-applied':
            docRef.current.applyAreaEraseDelta(
              msg.removedStrokeIds,
              msg.addedStrokes,
              msg.removedShapeIds ?? [],
            );
            syncCommittedFromDoc();
            recordRemoteLatency(msg, false);
            break;

          case 'object:duplicate-applied':
            docRef.current.loadSnapshot(msg.snapshot);
            syncCommittedFromDoc();
            setSelectedIds(msg.newIds);
            break;

          case 'canvas:background':
            docRef.current.setBackground(msg.background);
            syncCommittedFromDoc();
            break;

          case 'history:sync': {
            docRef.current.loadSnapshot(msg.snapshot);
            activeInkRef.current?.clearAll();
            syncCommittedFromDoc();
            const pendingHit = pendingSearchJumpRef.current;
            if (pendingHit) {
              pendingSearchJumpRef.current = null;
              if (pendingHit.frameId) {
                const target = docRef.current.getFrames().find((f) => f.id === pendingHit.frameId);
                if (target) {
                  const vw = window.innerWidth;
                  const vh = window.innerHeight;
                  const pad = 72;
                  const zoom = clampZoom(
                    Math.min((vw - pad * 2) / Math.max(1, target.width), (vh - pad * 2) / Math.max(1, target.height)),
                  );
                  setViewport({
                    x: Math.round(vw / 2 - (target.x + target.width / 2) * zoom),
                    y: Math.round(vh / 2 - (target.y + target.height / 2) * zoom),
                    zoom,
                  });
                  setActiveFrameId(target.id);
                  break;
                }
              }
              if (typeof pendingHit.x === 'number' && typeof pendingHit.y === 'number') {
                setViewport((prev) => ({
                  ...prev,
                  x: Math.round(window.innerWidth / 2 - pendingHit.x! * prev.zoom),
                  y: Math.round(window.innerHeight / 2 - pendingHit.y! * prev.zoom),
                }));
              }
            }
            break;
          }

          case 'viewport:update':
            setPhoneFrames((prev) => {
              const next = new Map(prev);
              next.set(msg.frame.sessionId, msg.frame);
              return next;
            });
            break;
        }
      },
    });
    clientRef.current = client;
    client.connect();
    return () => {
      client.disconnect();
      clientRef.current = null;
    };
  }, [syncCommittedFromDoc, recordRemoteLatency]);

  useEffect(() => {
    let rafId = 0;
    const tick = (t: number) => {
      metricsRef.current.recordFrame(t);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    const statsTimer = window.setInterval(() => {
      setHudStats(metricsRef.current.getSnapshot());
    }, 200);
    return () => {
      cancelAnimationFrame(rafId);
      window.clearInterval(statsTimer);
    };
  }, []);

  // Image upload helper (file picker or clipboard paste)
  const importImageFile = useCallback(
    async (file: File) => {
      const mime = file.type as 'image/png' | 'image/jpeg' | 'image/webp';
      if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') return;

      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });

      const dims = await new Promise<{ width: number; height: number }>((resolve) => {
        const img = new window.Image();
        img.onload = () => resolve({ width: img.naturalWidth || 400, height: img.naturalHeight || 300 });
        img.onerror = () => resolve({ width: 400, height: 300 });
        img.src = dataUrl;
      });

      const uploaded = await uploadImageAsset(dataUrl, mime);
      const maxW = 520;
      const scale = dims.width > maxW ? maxW / dims.width : 1;
      const center = screenToWorld(window.innerWidth / 2, window.innerHeight / 2, viewport);
      const w = Math.round(dims.width * scale);
      const h = Math.round(dims.height * scale);

      const imageObj: ImageObject = {
        id: createOperationId(),
        kind: 'image',
        assetId: uploaded.assetId,
        notebookId: uploaded.notebookId,
        mimeType: uploaded.mimeType,
        x: Math.round(center.x - w / 2),
        y: Math.round(center.y - h / 2),
        width: w,
        height: h,
        rotation: 0,
        layerId: activeLayerId,
        createdAtMs: Date.now(),
      };

      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({ type: 'image:add', ...env, image: imageObj });
      }
      setActiveTool('lasso');
      setSelectedIds([imageObj.id]);
    },
    [activeLayerId, viewport],
  );

  // Global clipboard paste handler for images (Ctrl+V screenshots!)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type === 'image/png' || item.type === 'image/jpeg' || item.type === 'image/webp') {
          const file = item.getAsFile();
          if (file) {
            e.preventDefault();
            importImageFile(file).catch(console.error);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [importImageFile]);

  const handleDuplicate = useCallback(
    (ids: string[], offset = 28) => {
      if (ids.length === 0) return;
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({
          type: 'object:duplicate',
          ...env,
          ids,
          offsetX: offset,
          offsetY: offset,
        });
      }
    },
    [],
  );

  const handleDeleteSelected = useCallback(() => {
    if (selectedIds.length === 0) return;
    const env = clientRef.current?.nextOp();
    if (env) {
      clientRef.current?.sendRaw({
        type: 'object:delete',
        ...env,
        ids: selectedIds,
      });
    }
    setSelectedIds([]);
  }, [selectedIds]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'l' || e.key === 'L') setShowHud((v) => !v);
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && selectedIds.length > 0) {
        setClipboardIds([...selectedIds]);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboardIds.length > 0) {
        e.preventDefault();
        handleDuplicate(clipboardIds, 32);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && selectedIds.length > 0) {
        e.preventDefault();
        handleDuplicate(selectedIds, 24);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedIds.length > 0) {
        e.preventDefault();
        handleDeleteSelected();
      } else if (e.key === 'Escape') {
        setSelectedIds([]);
        setTextEditor(null);
      } else if (e.key === '1') setActiveTool('pen');
      else if (e.key === '2') setActiveTool('pencil');
      else if (e.key === '3') setActiveTool('highlighter');
      else if (e.key === '4') setActiveTool('eraser');
      else if (e.key === '5') setActiveTool('area-eraser');
      else if (e.key === '6') setActiveTool('lasso');
      else if (e.key === '7') setActiveTool('text');
      else if (e.key === '8') setActiveTool('pointer');
      else if (e.key === '9' || e.key === ' ') setActiveTool('pan');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handleLocalStrokeStart = useCallback(
    (
      tool: DrawingTool,
      style: InkStyle,
      strokeColor: string,
      strokeSize: number,
      point: InkPoint,
    ): string => {
      const strokeId = createOperationId();
      const opacity = getToolDefaultOpacity(tool);
      docRef.current.startStroke({
        strokeId,
        tool,
        style,
        color: strokeColor,
        size: strokeSize,
        opacity,
        point,
        authorRole: 'desktop',
        authorSessionId: 'local-desktop',
        createdAtMs: Date.now(),
        layerId: activeLayerId,
      });
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({
          type: 'stroke:start',
          ...env,
          strokeId,
          tool,
          style,
          color: strokeColor,
          size: strokeSize,
          opacity,
          point,
          layerId: activeLayerId,
        });
      }
      return strokeId;
    },
    [activeLayerId],
  );

  const handleLocalStrokeAppend = useCallback((strokeId: string, points: InkPoint[]) => {
    docRef.current.appendStroke(strokeId, points);
    for (const chunk of chunkPoints(points, MAX_APPEND_BATCH_SIZE)) {
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({
          type: 'stroke:append',
          ...env,
          strokeId,
          pts: packPoints(chunk),
        });
      }
    }
  }, []);

  const handleLocalStrokeCommit = useCallback(
    (strokeId: string, finalPoints: InkPoint[], allPoints: InkPoint[]) => {
      const chunks = chunkPoints(finalPoints, MAX_APPEND_BATCH_SIZE);
      for (let i = 0; i < Math.max(0, chunks.length - 1); i += 1) {
        const env = clientRef.current?.nextOp();
        if (env) {
          clientRef.current?.sendRaw({
            type: 'stroke:append',
            ...env,
            strokeId,
            pts: packPoints(chunks[i]),
          });
        }
      }
      const tail = chunks.length > 0 ? chunks[chunks.length - 1] : undefined;
      docRef.current.commitStroke(strokeId, finalPoints);
      syncCommittedFromDoc();
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({
          type: 'stroke:commit',
          ...env,
          strokeId,
          pts: tail ? packPoints(tail) : undefined,
        });
      }

      // Non-destructive offline shape suggestion (raw ink is ALWAYS preserved unless user clicks Convert!)
      if (snapping.smartShapeSuggest && allPoints.length >= 2) {
        const rec = recognizeShape(
          allPoints,
          { color, strokeWidth: size, opacity: 1, layerId: activeLayerId },
          snapping,
        );
        if (rec.shape && rec.kind !== 'none') {
          setShapeSuggestion({ strokeId, shape: rec.shape, confidence: rec.confidence });
        } else {
          setShapeSuggestion(null);
        }
      }
    },
    [syncCommittedFromDoc, snapping, color, size, activeLayerId],
  );

  const handleLocalShapeCreate = useCallback(
    (shape: ShapeObject) => {
      docRef.current.upsertShape(shape);
      syncCommittedFromDoc();
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({ type: 'shape:upsert', ...env, shape });
      }
      if (isLargeBoxForPageSuggestion(shape, docRef.current.getFrames())) {
        setBoxToPageSuggestion(shape);
      }
    },
    [syncCommittedFromDoc],
  );

  useEffect(() => {
    if (selectedIds.length === 1) {
      const selShape = shapes.find((sh) => sh.id === selectedIds[0]);
      if (selShape && isLargeBoxForPageSuggestion(selShape, frames)) {
        setBoxToPageSuggestion(selShape);
        return;
      }
    }
  }, [selectedIds, shapes, frames]);

  const handleAcceptShapeSuggestion = () => {
    if (!shapeSuggestion) return;
    const { strokeId, shape } = shapeSuggestion;
    setShapeSuggestion(null);
    const env = clientRef.current?.nextOp();
    if (env) {
      clientRef.current?.sendRaw({
        type: 'shape:convert-stroke',
        ...env,
        strokeId,
        shape,
      });
    }
  };

  const handleInstrumentUpdate = useCallback(
    (instrumentId: InstrumentId, state: InstrumentsState[InstrumentId]) => {
      setInstruments((prev) => ({ ...prev, [instrumentId]: state }));
      clientRef.current?.sendRaw({ type: 'instrument:update', instrumentId, state });
    },
    [],
  );

  const handleToggleInstrument = useCallback(
    (instrumentId: InstrumentId) => {
      setInstruments((prev) => {
        const next = { ...prev[instrumentId], visible: !prev[instrumentId].visible };
        clientRef.current?.sendRaw({ type: 'instrument:update', instrumentId, state: next });
        return { ...prev, [instrumentId]: next };
      });
    },
    [],
  );

  const handleSnappingChange = useCallback((next: SnappingSettings) => {
    setSnapping(next);
    clientRef.current?.sendRaw({ type: 'snapping:update', settings: next });
  }, []);

  const handleLocalErase = useCallback(
    (strokeIds: string[], shapeIds: string[] = []) => {
      docRef.current.eraseObjects(strokeIds, shapeIds);
      syncCommittedFromDoc();
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({
          type: 'object:erase',
          ...env,
          strokeIds,
          shapeIds: shapeIds.length > 0 ? shapeIds : undefined,
        });
      }
    },
    [syncCommittedFromDoc],
  );

  const handleLocalEraseArea = useCallback((cx: number, cy: number, radius: number) => {
    const env = clientRef.current?.nextOp();
    if (env) {
      clientRef.current?.sendRaw({ type: 'object:erase-area', ...env, cx, cy, radius });
    }
  }, []);

  const handleTransformSelected = useCallback((ids: string[], transform: AffineTransform) => {
    const env = clientRef.current?.nextOp();
    if (env) {
      clientRef.current?.sendRaw({ type: 'object:transform', ...env, ids, transform });
    }
  }, []);

  const handleRequestTextEdit = useCallback(
    (existing: TextObject | null, worldX: number, worldY: number) => {
      const screen = worldToScreen(
        existing ? existing.x : worldX,
        existing ? existing.y : worldY,
        viewport,
      );
      setTextEditor({
        existingId: existing?.id ?? null,
        worldX: existing?.x ?? worldX,
        worldY: existing?.y ?? worldY,
        screenX: screen.x,
        screenY: screen.y,
        text: existing?.text ?? '',
        fontSize: existing?.fontSize ?? 22,
        color: existing?.color ?? color,
        width: existing?.width ?? 260,
        rotation: existing?.rotation ?? 0,
        layerId: existing?.layerId ?? activeLayerId,
      });
    },
    [viewport, color, activeLayerId],
  );

  const commitTextEditor = () => {
    if (!textEditor) return;
    const clean = textEditor.text.trim();
    if (clean) {
      const obj: TextObject = {
        id: textEditor.existingId ?? createOperationId(),
        kind: 'text',
        text: clean,
        x: textEditor.worldX,
        y: textEditor.worldY,
        width: textEditor.width,
        fontSize: textEditor.fontSize,
        color: textEditor.color,
        rotation: textEditor.rotation,
        layerId: textEditor.layerId,
        createdAtMs: Date.now(),
      };
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({ type: 'text:upsert', ...env, text: obj });
      }
    }
    setTextEditor(null);
  };

  const handleUndo = () => {
    const env = clientRef.current?.nextOp();
    if (env && clientRef.current?.sendRaw({ type: 'history:undo', ...env })) return;
    docRef.current.undo();
    syncCommittedFromDoc();
  };

  const handleRedo = () => {
    const env = clientRef.current?.nextOp();
    if (env && clientRef.current?.sendRaw({ type: 'history:redo', ...env })) return;
    docRef.current.redo();
    syncCommittedFromDoc();
  };

  const handleBackgroundChange = (nextBg: CanvasBackground) => {
    docRef.current.setBackground(nextBg);
    syncCommittedFromDoc();
    const env = clientRef.current?.nextOp();
    if (env) {
      clientRef.current?.sendRaw({ type: 'canvas:background', ...env, background: nextBg });
    }
  };

  const sendFrameFocus = useCallback((frameId: string | null, mask?: boolean) => {
    docRef.current.setFocusState(frameId, mask);
    setActiveFrameId(docRef.current.getActiveFrameId());
    setFocusMaskEnabled(docRef.current.isFocusMaskEnabled());
    clientRef.current?.sendRaw({
      type: 'frame:focus',
      frameId: docRef.current.getActiveFrameId(),
      focusMaskEnabled: docRef.current.isFocusMaskEnabled(),
    });
  }, []);

  const handleSelectFrame = useCallback(
    (frameId: string | null) => {
      sendFrameFocus(frameId, frameId === null ? false : undefined);
      if (frameId) {
        const target = docRef.current.getFrames().find((f) => f.id === frameId);
        if (target) fitViewportToFrame(target, 76);
      }
    },
    [fitViewportToFrame, sendFrameFocus],
  );

  const handleCreateFrame = useCallback(
    (opts: {
      title: string;
      sizePreset: PageSizePreset;
      width: number;
      height: number;
      background: CanvasBackground;
    }) => {
      const existing = docRef.current.getFrames();
      let x = 80;
      let y = 80;
      if (existing.length > 0) {
        const last = existing[existing.length - 1];
        x = Math.round(last.x + last.width + 80);
        y = Math.round(last.y);
      } else {
        const centerWorldX = (window.innerWidth * 0.5 - viewport.x) / viewport.zoom;
        const centerWorldY = (window.innerHeight * 0.5 - viewport.y) / viewport.zoom;
        x = Math.round(centerWorldX - opts.width * 0.5);
        y = Math.round(centerWorldY - opts.height * 0.5);
      }
      const frame: FrameObject = {
        id: createOperationId(),
        kind: 'frame',
        title: opts.title,
        order: existing.length,
        x,
        y,
        width: opts.width,
        height: opts.height,
        sizePreset: opts.sizePreset,
        background: opts.background,
        createdAtMs: Date.now(),
      };
      docRef.current.upsertFrame(frame);
      syncCommittedFromDoc();
      clientRef.current?.sendQueued((env) => ({ type: 'frame:upsert', ...env, frame }));
      sendFrameFocus(frame.id);
      fitViewportToFrame(frame, 76);
    },
    [fitViewportToFrame, sendFrameFocus, syncCommittedFromDoc, viewport],
  );

  const handleUpdateFrame = useCallback(
    (frame: FrameObject) => {
      docRef.current.upsertFrame(frame);
      syncCommittedFromDoc();
      clientRef.current?.sendQueued((env) => ({ type: 'frame:upsert', ...env, frame }));
    },
    [syncCommittedFromDoc],
  );

  const handleDuplicateFrame = useCallback(
    (frameId: string) => {
      const dup = docRef.current.duplicateFrame(frameId);
      syncCommittedFromDoc();
      clientRef.current?.sendQueued((env) => ({ type: 'frame:duplicate', ...env, frameId }));
      if (dup) {
        sendFrameFocus(dup.frame.id);
        fitViewportToFrame(dup.frame, 76);
      }
    },
    [fitViewportToFrame, sendFrameFocus, syncCommittedFromDoc],
  );

  const handleReorderFrames = useCallback(
    (orderedIds: string[]) => {
      docRef.current.reorderFrames(orderedIds);
      syncCommittedFromDoc();
      clientRef.current?.sendQueued((env) => ({ type: 'frame:reorder', ...env, orderedIds }));
    },
    [syncCommittedFromDoc],
  );

  const handleDeleteFrame = useCallback(
    (frameId: string) => {
      docRef.current.deleteFrame(frameId);
      syncCommittedFromDoc();
      clientRef.current?.sendQueued((env) => ({ type: 'frame:delete', ...env, frameId }));
    },
    [syncCommittedFromDoc],
  );

  const handleConvertBoxToFrame = useCallback(() => {
    if (!boxToPageSuggestion) return;
    const box = boxToPageSuggestion;
    setBoxToPageSuggestion(null);
    const existing = docRef.current.getFrames();
    const frame: FrameObject = {
      id: createOperationId(),
      kind: 'frame',
      title: `Page ${existing.length + 1}`,
      order: existing.length,
      x: Math.round(box.x),
      y: Math.round(box.y),
      width: Math.round(box.width),
      height: Math.round(box.height),
      sizePreset: 'custom',
      background: background,
      createdAtMs: Date.now(),
    };
    docRef.current.upsertFrame(frame);
    docRef.current.eraseObjects([], [box.id]);
    syncCommittedFromDoc();
    clientRef.current?.sendQueued((env) => ({ type: 'frame:upsert', ...env, frame }));
    clientRef.current?.sendQueued((env) => ({
      type: 'object:erase',
      ...env,
      strokeIds: [],
      shapeIds: [box.id],
    }));
    sendFrameFocus(frame.id);
  }, [background, boxToPageSuggestion, sendFrameFocus, syncCommittedFromDoc]);

  const handleStartPresentation = useCallback(
    (bookMode: boolean) => {
      const sorted = docRef.current.getFrames();
      if (sorted.length === 0) return;
      const target = sorted.find((f) => f.id === activeFrameId) ?? sorted[0];
      setShowPageStrip(false);
      setOpenDockTab(null);
      setPresentationMode({ active: true, bookMode });
      sendFrameFocus(target.id, true);
      fitViewportToFrame(target, 32);
    },
    [activeFrameId, fitViewportToFrame, sendFrameFocus],
  );

  const handleExitPresentation = useCallback(() => {
    setPresentationMode({ active: false, bookMode: false });
    sendFrameFocus(activeFrameId, false);
  }, [activeFrameId, sendFrameFocus]);

    const toggleFullscreen = async () => {
    const next = !fullscreenChromeHidden;
    setFullscreenChromeHidden(next);
    try {
      if (next && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else if (!next && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // Chrome/Tauri fallback still hides chrome smoothly
    }
  };

  const zoomStep = (multiplier: number) => {
    setViewport((vp) =>
      zoomAroundScreenPoint(
        vp,
        window.innerWidth / 2,
        window.innerHeight / 2,
        clampZoom(vp.zoom * multiplier),
      ),
    );
  };

  const connectedPhoneCount = pairingInfo?.connectedPhones.length ?? 0;
  const saveStatus = notebookStatus?.saveStatus ?? 'saved';

  useEffect(() => {
    const onSearchKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowSearch((v) => !v);
      }
    };
    window.addEventListener('keydown', onSearchKey);
    return () => window.removeEventListener('keydown', onSearchKey);
  }, []);

  const jumpToSearchHit = useCallback(
    (hit: SearchHit) => {
      if (hit.frameId) {
        const target = docRef.current.getFrames().find((f) => f.id === hit.frameId);
        if (target) {
          fitViewportToFrame(target, 72);
          setActiveFrameId(target.id);
          return;
        }
      }
      if (typeof hit.x === 'number' && typeof hit.y === 'number') {
        setViewport((prev) => ({
          ...prev,
          x: Math.round(window.innerWidth / 2 - hit.x! * prev.zoom),
          y: Math.round(window.innerHeight / 2 - hit.y! * prev.zoom),
        }));
      }
    },
    [fitViewportToFrame],
  );

  const handleSelectSearchHit = useCallback(
    (hit: SearchHit) => {
      const currentNbId = notebookStatus?.activeNotebook.id;
      if (currentNbId && hit.notebookId === currentNbId) {
        jumpToSearchHit(hit);
      } else {
        pendingSearchJumpRef.current = hit;
        clientRef.current?.openNotebook(hit.notebookId);
      }
    },
    [notebookStatus?.activeNotebook.id, jumpToSearchHit],
  );

  const handleUpdateNotebookMeta = useCallback(
    (
      notebookId: string,
      updates: {
        title?: string;
        folderId?: string | null;
        tags?: string[];
        isFavorite?: boolean;
        cover?: NotebookCoverStyle;
      },
    ) => {
      clientRef.current?.sendQueued((env) => ({
        type: 'notebook:update-meta',
        ...env,
        notebookId,
        ...updates,
      }));
    },
    [],
  );

  const handleArchiveNotebook = useCallback((notebookId: string, archived: boolean) => {
    clientRef.current?.sendQueued((env) => ({
      type: 'notebook:archive',
      ...env,
      notebookId,
      archived,
    }));
  }, []);

  const handleTrashNotebook = useCallback((notebookId: string, trashed: boolean) => {
    clientRef.current?.sendQueued((env) => ({
      type: 'notebook:trash',
      ...env,
      notebookId,
      trashed,
    }));
  }, []);

  const handleDeleteNotebookPermanent = useCallback((notebookId: string) => {
    clientRef.current?.sendQueued((env) => ({
      type: 'notebook:delete-permanent',
      ...env,
      notebookId,
    }));
  }, []);

  const handleCreateFolder = useCallback((name: string, color: string, icon: string) => {
    clientRef.current?.sendQueued((env) => ({
      type: 'folder:create',
      ...env,
      name,
      color,
      icon,
    }));
  }, []);

  const handleDeleteFolder = useCallback((folderId: string) => {
    clientRef.current?.sendQueued((env) => ({
      type: 'folder:delete',
      ...env,
      folderId,
    }));
  }, []);

  const handleImportPdfPages = useCallback((pdfName: string, pages: PdfImportedPage[]) => {
    clientRef.current?.sendQueued((env) => ({
      type: 'pdf:import-pages',
      ...env,
      pdfName,
      pages,
    }));
  }, []);

  const handleRequestBackupStatus = useCallback(() => {
    clientRef.current?.sendRaw({ type: 'backup:status' });
  }, []);

  const handleCreateBackup = useCallback((uploadImmediately: boolean) => {
    clientRef.current?.sendQueued((env) => ({
      type: 'backup:create',
      ...env,
      reason: 'manual',
      uploadImmediately,
    }));
  }, []);

  const handleRestoreBackup = useCallback((snapshotId: string, mode: 'full' | 'selective') => {
    clientRef.current?.sendQueued((env) => ({
      type: 'backup:restore',
      ...env,
      snapshotId,
      mode,
      includeAssets: true,
    }));
  }, []);

  const handlePruneBackups = useCallback(() => {
    clientRef.current?.sendQueued((env) => ({
      type: 'backup:prune',
      ...env,
    }));
  }, []);

  const handleUpdateBackupPolicy = useCallback(
    (updates: {
      retention?: Partial<BackupRetentionPolicy>;
      delayHours?: number;
      autoBackupEnabled?: boolean;
    }) => {
      clientRef.current?.sendQueued((env) => ({
        type: 'backup:policy-update',
        ...env,
        ...updates,
      }));
    },
    [],
  );

  const handleDriveSyncNow = useCallback((snapshotId?: string) => {
    clientRef.current?.sendQueued((env) => ({
      type: 'backup:drive-sync-now',
      ...env,
      snapshotId,
    }));
  }, []);

  const handleDriveDisconnect = useCallback(() => {
    clientRef.current?.sendQueued((env) => ({
      type: 'backup:drive-disconnect',
      ...env,
    }));
  }, []);

  return (
    <div className="app-shell">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) importImageFile(file).catch(console.error);
          e.target.value = '';
        }}
      />

      <SmartboardCanvas
        ref={activeInkRef}
        strokes={strokes}
        texts={texts}
        images={images}
        shapes={shapes}
        frames={frames}
        activeFrameId={activeFrameId}
        focusMaskEnabled={focusMaskEnabled}
        presentationMode={presentationMode.active}
        onSelectFrame={handleSelectFrame}
        onUpdateFrame={handleUpdateFrame}
        layers={layers}
        activeLayerId={activeLayerId}
        background={background}
        viewport={viewport}
        onViewportChange={setViewport}
        activeTool={activeTool}
        inkStyle={inkStyle}
        color={color}
        size={size}
        selectedIds={selectedIds}
        onSelectionChange={setSelectedIds}
        instruments={instruments}
        snapping={snapping}
        phoneFrames={Array.from(phoneFrames.values())}
        onActiveRenderTime={handleActiveRenderTime}
        onLocalStrokeStart={handleLocalStrokeStart}
        onLocalStrokeAppend={handleLocalStrokeAppend}
        onLocalStrokeCommit={handleLocalStrokeCommit}
        onLocalShapeCreate={handleLocalShapeCreate}
        onLocalErase={handleLocalErase}
        onCanvasInteract={() => setOpenDockTab(null)}
        onLocalEraseArea={handleLocalEraseArea}
        onTransformSelected={handleTransformSelected}
        onRequestTextEdit={handleRequestTextEdit}
      />

      <InstrumentsOverlay
        instruments={instruments}
        viewport={viewport}
        snapping={snapping}
        activeColor={color}
        activeStrokeWidth={size}
        onUpdate={handleInstrumentUpdate}
        onCompassCommitArc={(cx, cy, radius, startAngleDeg, sweepAngleDeg) =>
          handleLocalShapeCreate(
            computeCompassArcShape({
              cx,
              cy,
              radius,
              startAngleDeg,
              sweepAngleDeg,
              color,
              strokeWidth: size,
              layerId: activeLayerId,
              showMeasurements: snapping.pinMeasurements,
            }),
          )
        }
        onCompassDrawCircle={(cx, cy, radius) =>
          handleLocalShapeCreate({
            id: createOperationId(),
            kind: 'shape',
            shapeType: 'circle',
            x: cx - radius,
            y: cy - radius,
            width: radius * 2,
            height: radius * 2,
            color,
            strokeWidth: size,
            fillColor: null,
            opacity: 1,
            rotation: 0,
            layerId: activeLayerId,
            createdAtMs: Date.now(),
          })
        }
      />

      {/* Non-destructive Smart Shape Suggestion Pill */}
      {shapeSuggestion && !fullscreenChromeHidden && (
        <div className="shape-suggest-pill" role="status">
          <Sparkles size={14} />
          <span>
            Convert to <strong>{shapeSuggestion.shape.shapeType}</strong> (
            {Math.round(shapeSuggestion.confidence * 100)}%)?
          </span>
          <button type="button" className="sug-convert" onClick={handleAcceptShapeSuggestion}>
            Convert
          </button>
          <button type="button" className="sug-keep" onClick={() => setShapeSuggestion(null)}>
            Keep Ink
          </button>
        </div>
      )}

      {/* Inline Editable Text Overlay */}
      {textEditor && (
        <div
          className="text-editor-overlay"
          style={{ left: Math.max(16, textEditor.screenX), top: Math.max(64, textEditor.screenY) }}
        >
          <textarea
            autoFocus
            rows={3}
            value={textEditor.text}
            placeholder="Type note…"
            style={{
              fontSize: Math.max(14, textEditor.fontSize * viewport.zoom),
              color: textEditor.color,
              width: Math.max(180, textEditor.width * viewport.zoom),
            }}
            onChange={(e) => setTextEditor({ ...textEditor, text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setTextEditor(null);
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commitTextEditor();
            }}
          />
          <div className="text-editor-bar">
            <label>
              Size
              <input
                type="number"
                min={10}
                max={96}
                value={textEditor.fontSize}
                onChange={(e) =>
                  setTextEditor({ ...textEditor, fontSize: Number(e.target.value) || 20 })
                }
              />
            </label>
            <button type="button" className="btn-secondary" onClick={() => setTextEditor(null)}>
              Cancel
            </button>
            <button type="button" className="pill-btn primary" onClick={commitTextEditor}>
              Done
            </button>
          </div>
        </div>
      )}

      {/* Unobtrusive Fullscreen Handle Pill */}
      {fullscreenChromeHidden && (
        <button
          type="button"
          className="fullscreen-handle"
          onClick={toggleFullscreen}
          title="Expand toolbar"
        >
          <ChevronUp size={14} /> <span className="handle-bar" />
        </button>
      )}

      {!fullscreenChromeHidden && !presentationMode.active && (
        <>
          {/* Minimal Top Bar (secondary controls live cleanly inside ☰ Drawer) */}
          <header className="top-bar">
            <div className="top-left">
              <button
                type="button"
                className="icon-pill-btn"
                onClick={() => setShowDrawer(true)}
                title="Open menu"
                aria-label="Open menu"
              >
                <Menu size={18} />
              </button>

              <div className="brand-pill">
                <span className={`conn-dot ${connectionState}`} />
                <strong>{notebookStatus?.activeNotebook.title ?? 'SmartNotebook'}</strong>
                <span className={`save-chip ${saveStatus}`}>
                  {saveStatus === 'recovered' ? (
                    <>
                      <ShieldAlert size={11} /> Recovered
                    </>
                  ) : saveStatus === 'error' ? (
                    'Save Err'
                  ) : saveStatus === 'saving' ? (
                    'Saving…'
                  ) : (
                    <>
                      <CheckCircle2 size={11} /> Saved
                    </>
                  )}
                </span>
              </div>
            </div>

            <div className="top-actions">
              <button
                type="button"
                className={`pill-btn ${showNotebooks ? 'active' : ''}`}
                onClick={() => setShowNotebooks(true)}
                title="Notebook Library, Covers, Folders & Trash"
              >
                <BookOpen size={15} />
                Library
              </button>

              <button
                type="button"
                className={`pill-btn ${showSearch ? 'active' : ''}`}
                onClick={() => setShowSearch(true)}
                title="Global Offline Search (Ctrl+K)"
              >
                <Search size={15} />
                Search
              </button>

              <button
                type="button"
                className={`pill-btn ${showPageStrip ? 'active' : ''}`}
                onClick={() => setShowPageStrip((v) => !v)}
                title="Pages, Templates & Focus Mask"
              >
                <FileText size={15} />
                Pages{frames.length > 0 ? ` (${frames.length})` : ''}
              </button>

              {frames.length > 0 && (
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => handleStartPresentation(false)}
                  title="Presentation / Slide View"
                >
                  <Presentation size={15} />
                </button>
              )}

              <button
                type="button"
                className="pill-btn"
                onClick={() => setShowPdfExport(true)}
                title="Export Vector PDF"
              >
                <FileDown size={15} />
              </button>

              <button
                type="button"
                className="pill-btn"
                onClick={toggleFullscreen}
                title="True Fullscreen"
              >
                <Maximize size={15} />
              </button>

              <button
                type="button"
                className="pill-btn primary"
                onClick={() => setShowPairing(true)}
              >
                <QrCode size={15} />
                {connectedPhoneCount > 0 ? `Phone (${connectedPhoneCount})` : 'Pair Phone'}
              </button>
            </div>
          </header>

          {/* Selection Action Bar */}
          {selectedIds.length > 0 && activeTool === 'lasso' && (
            <div className="selection-bar">
              <span className="sel-count">{selectedIds.length} selected</span>
              <button
                type="button"
                className="sel-btn"
                onClick={() => setClipboardIds([...selectedIds])}
                title="Copy (Ctrl+C)"
              >
                <Copy size={14} /> Copy
              </button>
              <button
                type="button"
                className="sel-btn"
                disabled={clipboardIds.length === 0}
                onClick={() => handleDuplicate(clipboardIds, 32)}
                title="Paste (Ctrl+V)"
              >
                <ClipboardPaste size={14} /> Paste
              </button>
              <button
                type="button"
                className="sel-btn"
                onClick={() => handleDuplicate(selectedIds, 24)}
                title="Duplicate (Ctrl+D)"
              >
                <Copy size={14} /> Dup
              </button>
              <button
                type="button"
                className="sel-btn danger"
                onClick={handleDeleteSelected}
                title="Delete (Del)"
              >
                <Trash2 size={14} /> Delete
              </button>
            </div>
          )}

          {/* Minimal 6-Icon Floating Dock + Smart Auto-Closing Popovers */}
          <DockToolbar
            activeTool={activeTool}
            onSelectTool={setActiveTool}
            openTab={openDockTab}
            onChangeOpenTab={setOpenDockTab}
            color={color}
            onChangeColor={setColor}
            size={size}
            onChangeSize={setSize}
            inkStyle={inkStyle}
            onChangeInkStyle={setInkStyle}
            instruments={instruments}
            onToggleInstrument={handleToggleInstrument}
            snapping={snapping}
            onUpdateSnapping={(patch) => handleSnappingChange({ ...snapping, ...patch })}
            canUndo={canUndo}
            canRedo={canRedo}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onTriggerImageImport={() => fileInputRef.current?.click()}
          />

          <div className="sn-zoom-pill" aria-label="Canvas zoom">
            <button type="button" className="tool-btn" onClick={() => zoomStep(1 / 1.2)} title="Zoom out">
              <ZoomOut size={15} />
            </button>
            <span className="zoom-label">{Math.round(viewport.zoom * 100)}%</span>
            <button type="button" className="tool-btn" onClick={() => zoomStep(1.2)} title="Zoom in">
              <ZoomIn size={15} />
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={() => setViewport({ x: 0, y: 0, zoom: 1 })}
              title="Reset View"
            >
              <Maximize2 size={14} />
            </button>
          </div>

          {showHud && (
            <LatencyHud
              stats={hudStats}
              strokeCount={strokes.length}
              zoom={viewport.zoom}
              onReset={() => {
                metricsRef.current.reset();
                setHudStats(metricsRef.current.getSnapshot());
              }}
              onClose={() => setShowHud(false)}
            />
          )}

          {showLayers && (
            <LayersPanel
              layers={layers}
              activeLayerId={activeLayerId}
              onSelectActive={(layerId) => clientRef.current?.sendRaw({ type: 'layer:set-active', layerId })}
              onCreate={(name) => {
                const env = clientRef.current?.nextOp();
                if (env) clientRef.current?.sendRaw({ type: 'layer:create', ...env, name });
              }}
              onUpdate={(layerId, patch) => {
                const env = clientRef.current?.nextOp();
                if (env) clientRef.current?.sendRaw({ type: 'layer:update', ...env, layerId, ...patch });
              }}
              onReorder={(orderedIds) => {
                const env = clientRef.current?.nextOp();
                if (env) clientRef.current?.sendRaw({ type: 'layer:reorder', ...env, orderedIds });
              }}
              onClose={() => setShowLayers(false)}
            />
          )}
        </>
      )}

      <PairingApprovalToast
        requests={pendingRequests}
        onDecision={(reqId, approved, remember) => {
          clientRef.current?.sendPairingDecision(reqId, approved, remember);
          if (approved) {
            setShowPairing(false);
          }
        }}
      />

      {boxToPageSuggestion && !presentationMode.active && (
        <div className="shape-suggest-pill" style={{ top: 112 }}>
          <FileText size={14} />
          <span>Convert box to Page Frame?</span>
          <button type="button" className="sug-convert" onClick={handleConvertBoxToFrame}>
            Convert
          </button>
          <button type="button" className="sug-dismiss" onClick={() => setBoxToPageSuggestion(null)}>
            Dismiss
          </button>
        </div>
      )}

      <PageStrip
        open={showPageStrip && !presentationMode.active}
        onClose={() => setShowPageStrip(false)}
        frames={frames}
        activeFrameId={activeFrameId}
        focusMaskEnabled={focusMaskEnabled}
        onSelectFrame={handleSelectFrame}
        onToggleFocusMask={() => sendFrameFocus(activeFrameId, !focusMaskEnabled)}
        onCreateFrame={handleCreateFrame}
        onUpdateFrame={handleUpdateFrame}
        onDuplicateFrame={handleDuplicateFrame}
        onReorderFrames={handleReorderFrames}
        onDeleteFrame={handleDeleteFrame}
        onStartPresentation={handleStartPresentation}
        onOpenPdfExport={() => setShowPdfExport(true)}
      />

      <PresentationOverlay
        active={presentationMode.active}
        bookMode={presentationMode.bookMode}
        onToggleBookMode={() =>
          setPresentationMode((prev) => ({ ...prev, bookMode: !prev.bookMode }))
        }
        frames={frames}
        currentIndex={Math.max(
          0,
          [...frames]
            .sort((a, b) => a.order - b.order)
            .findIndex((f) => f.id === activeFrameId),
        )}
        onNavigate={(nextIdx) => {
          const sorted = [...frames].sort((a, b) => a.order - b.order);
          const target = sorted[nextIdx];
          if (target) {
            sendFrameFocus(target.id, true);
            fitViewportToFrame(target, 32);
          }
        }}
        onExit={handleExitPresentation}
      />

      <PdfExportModal
        open={showPdfExport}
        onClose={() => setShowPdfExport(false)}
        notebookTitle={notebookStatus?.activeNotebook.title ?? 'SmartNotebook'}
        frames={frames}
        strokes={strokes}
        shapes={shapes}
        texts={texts}
        images={images}
        layers={layers}
      />

            <SidebarDrawer
        open={showDrawer}
        onClose={() => setShowDrawer(false)}
        notebookStatus={notebookStatus}
        onOpenNotebooks={() => setShowNotebooks(true)}
        backupStatus={backupStatus}
        onOpenBackups={() => setShowBackups(true)}
        onOpenSearch={() => setShowSearch(true)}
        onOpenPdfImport={() => setShowPdfImport(true)}
        background={background}
        onBackgroundChange={handleBackgroundChange}
        inkStyle={inkStyle}
        onInkStyleChange={setInkStyle}
        layerCount={layers.length}
        showLayers={showLayers}
        onToggleLayers={() => setShowLayers((v) => !v)}
        showHud={showHud}
        onToggleHud={() => setShowHud((v) => !v)}
        instruments={instruments}
        onToggleInstrument={handleToggleInstrument}
        snapping={snapping}
        onSnappingChange={handleSnappingChange}
        pairingInfo={pairingInfo}
        onOpenPairing={() => setShowPairing(true)}
        onRevokeDevice={(deviceId) => clientRef.current?.revokeDevice(deviceId)}
      />

      {showNotebooks && notebookStatus && (
        <LibraryModal
          status={notebookStatus}
          onCreate={(title) => clientRef.current?.createNotebook(title)}
          onOpen={(id) => clientRef.current?.openNotebook(id)}
          onUpdateMeta={handleUpdateNotebookMeta}
          onArchive={handleArchiveNotebook}
          onTrash={handleTrashNotebook}
          onDeletePermanent={handleDeleteNotebookPermanent}
          onCreateFolder={handleCreateFolder}
          onDeleteFolder={handleDeleteFolder}
          onOpenGlobalSearch={() => setShowSearch(true)}
          onClose={() => setShowNotebooks(false)}
        />
      )}

      <GlobalSearchModal
        open={showSearch}
        onClose={() => setShowSearch(false)}
        onSelectHit={handleSelectSearchHit}
      />

      <PdfImportModal
        open={showPdfImport}
        onClose={() => setShowPdfImport(false)}
        onImportPages={handleImportPdfPages}
      />

      <BackupModal
        open={showBackups}
        onClose={() => setShowBackups(false)}
        status={backupStatus}
        activeNotebookId={notebookStatus?.activeNotebook.id ?? null}
        lastRestore={lastRestoreBanner}
        onClearLastRestore={() => setLastRestoreBanner(null)}
        onRequestRefresh={handleRequestBackupStatus}
        onCreateSnapshot={handleCreateBackup}
        onRestoreSnapshot={handleRestoreBackup}
        onPruneSnapshots={handlePruneBackups}
        onUpdatePolicy={handleUpdateBackupPolicy}
        onDriveSyncNow={handleDriveSyncNow}
        onDriveDisconnect={handleDriveDisconnect}
      />

      {showPairing && (
        <PairingModal
          livePairing={pairingInfo}
          onRegenerate={(ip) => clientRef.current?.regeneratePairing(ip)}
          onRevokeDevice={(deviceId) => clientRef.current?.revokeDevice(deviceId)}
          onClose={() => setShowPairing(false)}
        />
      )}
    </div>
  );
}
