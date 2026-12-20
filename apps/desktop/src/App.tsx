import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronUp,
  Circle,
  CircleSlash,
  ClipboardPaste,
  Copy,
  Eraser,
  Hand,
  Hexagon,
  Highlighter,
  ImagePlus,
  Lasso,
  Maximize,
  Maximize2,
  Menu,
  Minus,
  MousePointer2,
  Pen,
  Pencil,
  QrCode,
  Redo2,
  ShieldAlert,
  Sparkles,
  Square,
  Trash2,
  Type,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  chunkPoints,
  clampZoom,
  createDefaultInstrumentsState,
  createOperationId,
  DEFAULT_LAYER_ID,
  DEFAULT_SNAPPING_SETTINGS,
  getToolDefaultOpacity,
  MAX_APPEND_BATCH_SIZE,
  NotebookDocument,
  packPoints,
  recognizeShape,
  screenToWorld,
  unpackPoints,
  worldToScreen,
  zoomAroundScreenPoint,
  type ActiveTool,
  type AffineTransform,
  type CanvasBackground,
  type DrawingTool,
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
import { InstrumentsOverlay } from './components/InstrumentsOverlay';
import { LatencyHud } from './components/LatencyHud';
import { LayersPanel } from './components/LayersPanel';
import { NotebookMenu } from './components/NotebookMenu';
import { PairingApprovalToast } from './components/PairingApprovalToast';
import { PairingModal } from './components/PairingModal';
import { SidebarDrawer } from './components/SidebarDrawer';
import { SmartboardCanvas, type ActiveInkHandle } from './components/SmartboardCanvas';
import { DesktopHostClient, uploadImageAsset, type ConnectionState } from './lib/hostClient';
import { LatencyMetrics, type LatencySnapshot } from './lib/metrics';

const PALETTE = ['#0f172a', '#1d4ed8', '#dc2626', '#059669', '#d97706', '#7c3aed'];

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
  const [showPairing, setShowPairing] = useState(false);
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
    setLayers(docRef.current.getLayers());
    setActiveLayerId(docRef.current.getActiveLayerId());
    setBackground(snap.background);
    setCanUndo(snap.canUndo);
    setCanRedo(snap.canRedo);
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

          case 'instruments:sync':
            setInstruments(msg.instruments);
            break;

          case 'snapping:sync':
            setSnapping(msg.settings);
            break;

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
            docRef.current.eraseStrokes(msg.strokeIds);
            for (const id of msg.strokeIds) activeInkRef.current?.clearStrokeNow(id);
            syncCommittedFromDoc();
            recordRemoteLatency(msg, false);
            break;

          case 'object:erase-area-applied':
            docRef.current.applyAreaEraseDelta(msg.removedStrokeIds, msg.addedStrokes);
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

          case 'history:sync':
            docRef.current.loadSnapshot(msg.snapshot);
            activeInkRef.current?.clearAll();
            syncCommittedFromDoc();
            break;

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
    },
    [syncCommittedFromDoc],
  );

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
    (strokeIds: string[]) => {
      docRef.current.eraseStrokes(strokeIds);
      syncCommittedFromDoc();
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({ type: 'object:erase', ...env, strokeIds });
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
        onLocalEraseArea={handleLocalEraseArea}
        onTransformSelected={handleTransformSelected}
        onRequestTextEdit={handleRequestTextEdit}
      />

      <InstrumentsOverlay
        instruments={instruments}
        viewport={viewport}
        snapping={snapping}
        onUpdate={handleInstrumentUpdate}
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

      {!fullscreenChromeHidden && (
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

          {/* Bottom Floating Smartboard Toolbar */}
          <nav className="toolbar" aria-label="Drawing toolbar">
            <button
              type="button"
              className={`tool-btn ${activeTool === 'pen' ? 'active' : ''}`}
              onClick={() => setActiveTool('pen')}
              title="Pen (1)"
            >
              <Pen size={17} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'pencil' ? 'active' : ''}`}
              onClick={() => setActiveTool('pencil')}
              title="Pencil (2)"
            >
              <Pencil size={17} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'highlighter' ? 'active' : ''}`}
              onClick={() => setActiveTool('highlighter')}
              title="Highlighter (3)"
            >
              <Highlighter size={17} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'eraser' ? 'active' : ''}`}
              onClick={() => setActiveTool('eraser')}
              title="Stroke Eraser (4)"
            >
              <Eraser size={17} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'area-eraser' ? 'active' : ''}`}
              onClick={() => setActiveTool('area-eraser')}
              title="Area Eraser (5)"
            >
              <CircleSlash size={17} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'lasso' ? 'active' : ''}`}
              onClick={() => setActiveTool('lasso')}
              title="Lasso / Select (6)"
            >
              <Lasso size={17} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'text' ? 'active' : ''}`}
              onClick={() => setActiveTool('text')}
              title="Text Box (7)"
            >
              <Type size={17} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'shape-line' ? 'active' : ''}`}
              onClick={() => setActiveTool('shape-line')}
              title="Line"
            >
              <Minus size={17} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'shape-rect' ? 'active' : ''}`}
              onClick={() => setActiveTool('shape-rect')}
              title="Rectangle / Square"
            >
              <Square size={16} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'shape-circle' ? 'active' : ''}`}
              onClick={() => setActiveTool('shape-circle')}
              title="Circle"
            >
              <Circle size={16} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'shape-polygon' ? 'active' : ''}`}
              onClick={() => setActiveTool('shape-polygon')}
              title="Polygon (click vertices, dbl-click to close)"
            >
              <Hexagon size={16} />
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={() => fileInputRef.current?.click()}
              title="Import Image (PNG/JPG/WebP) or Ctrl+V paste"
            >
              <ImagePlus size={17} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'pointer' ? 'active' : ''}`}
              onClick={() => setActiveTool('pointer')}
              title="Pointer / Aim (8)"
            >
              <MousePointer2 size={17} />
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'pan' ? 'active' : ''}`}
              onClick={() => setActiveTool('pan')}
              title="Pan (9 / Space)"
            >
              <Hand size={17} />
            </button>

            <div className="divider" />

            <div className="swatches">
              {PALETTE.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={`swatch ${color === hex ? 'active' : ''}`}
                  style={{ backgroundColor: hex }}
                  onClick={() => setColor(hex)}
                  aria-label={`Color ${hex}`}
                />
              ))}
            </div>

            <div className="divider" />

            <label className="width-slider-wrap" title={`Width ${size.toFixed(1)}px`}>
              <input
                type="range"
                min={1.5}
                max={24}
                step={0.5}
                value={size}
                onChange={(e) => setSize(Number(e.target.value))}
                className="width-slider"
              />
              <span className="width-val">{size.toFixed(1)}</span>
            </label>

            <div className="divider" />

            <button
              type="button"
              className="tool-btn"
              onClick={handleUndo}
              disabled={!canUndo}
              title="Undo (Ctrl+Z)"
            >
              <Undo2 size={17} />
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={handleRedo}
              disabled={!canRedo}
              title="Redo (Ctrl+Shift+Z)"
            >
              <Redo2 size={17} />
            </button>

            <div className="divider" />

            <button type="button" className="tool-btn" onClick={() => zoomStep(1 / 1.2)} title="Zoom out">
              <ZoomOut size={16} />
            </button>
            <span className="zoom-label">{Math.round(viewport.zoom * 100)}%</span>
            <button type="button" className="tool-btn" onClick={() => zoomStep(1.2)} title="Zoom in">
              <ZoomIn size={16} />
            </button>
            <button
              type="button"
              className="tool-btn"
              onClick={() => setViewport({ x: 0, y: 0, zoom: 1 })}
              title="Reset View"
            >
              <Maximize2 size={15} />
            </button>
          </nav>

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

      <SidebarDrawer
        open={showDrawer}
        onClose={() => setShowDrawer(false)}
        notebookStatus={notebookStatus}
        onOpenNotebooks={() => setShowNotebooks(true)}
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
        <NotebookMenu
          status={notebookStatus}
          onCreate={(title) => clientRef.current?.createNotebook(title)}
          onOpen={(id) => clientRef.current?.openNotebook(id)}
          onRename={(id, title) => clientRef.current?.renameNotebook(id, title)}
          onClose={() => setShowNotebooks(false)}
        />
      )}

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
