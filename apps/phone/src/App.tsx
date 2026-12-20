import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Copy,
  FileText,
  Maximize,
  Menu,
  MousePointer2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  chunkPoints,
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
  parseServerMessage,
  PROTOCOL_VERSION,
  recognizeShape,
  screenToWorld,
  unpackPoints,
  type ActiveTool,
  type AffineTransform,
  type CanvasBackground,
  type ClientMessage,
  type DrawingTool,
  type FrameObject,
  type PageSizePreset,
  type ImageObject,
  type InkPoint,
  type InkStyle,
  type InstrumentId,
  type InstrumentsState,
  type InstrumentTransform,
  type LayerRecord,
  type NotebookStatusInfo,
  type ShapeObject,
  type SnappingSettings,
  type StrokeRecord,
  type TextObject,
  type ViewportState,
} from '@smartnotebook/shared-protocol';
import { DockToolbar, type DockTab } from './components/DockToolbar';
import { InstrumentsOverlay } from './components/InstrumentsOverlay';
import { PhoneDrawer } from './components/PhoneDrawer';
import { PhonePageSheet } from './components/PhonePageSheet';
import { WritingPad, type PadActiveInkHandle } from './components/WritingPad';
import {
  clearPersistedSessionToken,
  hydratePhoneIdentity,
  loadSavedHost,
  persistSessionToken,
  saveCustomHost,
} from './lib/deviceIdentity';

const OUTBOX_KEY = 'smartnotebook.phone.outbox.v1';
const BASE_RECONNECT_MS = 1000;
const MAX_RECONNECT_MS = 8000;

type ConnState = 'connecting' | 'pending' | 'connected' | 'disconnected' | 'error';

function loadOutboxFromStorage(): Map<string, ClientMessage> {
  const map = new Map<string, ClientMessage>();
  try {
    const raw = localStorage.getItem(OUTBOX_KEY);
    if (!raw) return map;
    const arr = JSON.parse(raw) as ClientMessage[];
    if (Array.isArray(arr)) {
      for (const msg of arr) {
        if (msg && typeof msg === 'object' && 'operationId' in msg) {
          map.set(msg.operationId, msg);
        }
      }
    }
  } catch {
    // ignore corrupt outbox
  }
  return map;
}

function stripTokenFromUrl(deviceId?: string) {
  try {
    const nextParams = new URLSearchParams();
    if (deviceId) nextParams.set('device', deviceId);
    const qs = nextParams.toString();
    window.history.replaceState({}, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
  } catch {
    // ignore history errors
  }
}

export function App() {
  const docRef = useRef(new NotebookDocument());
  const activeInkRef = useRef<PadActiveInkHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const seqRef = useRef(0);
  const clockOffsetRef = useRef(0);
  const bestRttRef = useRef(Infinity);
  const pendingPingsRef = useRef<Map<string, number>>(new Map());
  const outboxRef = useRef<Map<string, ClientMessage>>(loadOutboxFromStorage());
  const pairingTokenRef = useRef<string | undefined>(undefined);
  const sessionTokenRef = useRef<string | undefined>(undefined);
  const deviceIdRef = useRef<string>('');
  const deviceLabelRef = useRef<string>('Phone Pad');
  const viewportEmitTimerRef = useRef<number | null>(null);
  const pendingRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(
    null,
  );
  const ackBadgeTimerRef = useRef<number | null>(null);
  const outboxPersistTimerRef = useRef<number | null>(null);
  const manualReconnectRef = useRef<(() => void) | null>(null);
  const backoffMsRef = useRef(BASE_RECONNECT_MS);

  const [connState, setConnState] = useState<ConnState>('connecting');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [customHost, setCustomHost] = useState<string>(() => loadSavedHost() ?? '');
  const [hostDraft, setHostDraft] = useState<string>(() => loadSavedHost() ?? window.location.host);
  const [pendingAcks, setPendingAcks] = useState(outboxRef.current.size);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [strokes, setStrokes] = useState<StrokeRecord[]>([]);
  const [texts, setTexts] = useState<TextObject[]>([]);
  const [images, setImages] = useState<ImageObject[]>([]);
  const [shapes, setShapes] = useState<ShapeObject[]>([]);
  const [frames, setFrames] = useState<FrameObject[]>([]);
  const [activeFrameId, setActiveFrameId] = useState<string | null>(null);
  const [focusMaskEnabled, setFocusMaskEnabled] = useState(false);
  const [showPageSheet, setShowPageSheet] = useState(false);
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
  const [openDockTab, setOpenDockTab] = useState<DockTab>(null);
  const [inkStyle, setInkStyle] = useState<InkStyle>('crisp');
  const [color, setColor] = useState<string>('#0f172a');
  const [size, setSize] = useState<number>(4.5);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [doubleTapPanEnabled, setDoubleTapPanEnabled] = useState(false);
  const [fullBoardView, setFullBoardView] = useState(false);
  const [showDrawer, setShowDrawer] = useState(false);
  const [notebookStatus, setNotebookStatus] = useState<NotebookStatusInfo | null>(null);
  const [fullscreenChromeHidden, setFullscreenChromeHidden] = useState(false);
  const [textModal, setTextModal] = useState<{ x: number; y: number; text: string } | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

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

  const persistOutboxSoon = useCallback(() => {
    if (outboxPersistTimerRef.current !== null) return;
    outboxPersistTimerRef.current = window.setTimeout(() => {
      outboxPersistTimerRef.current = null;
      try {
        if (outboxRef.current.size === 0) {
          localStorage.removeItem(OUTBOX_KEY);
        } else {
          const ordered = Array.from(outboxRef.current.values()).sort((a, b) => {
            const sa = 'sequence' in a ? a.sequence : 0;
            const sb = 'sequence' in b ? b.sequence : 0;
            return sa - sb;
          });
          localStorage.setItem(OUTBOX_KEY, JSON.stringify(ordered));
        }
      } catch {
        // ignore
      }
    }, 100);
  }, []);

  const scheduleAckBadgeUpdate = useCallback(() => {
    if (ackBadgeTimerRef.current !== null) return;
    ackBadgeTimerRef.current = window.setTimeout(() => {
      ackBadgeTimerRef.current = null;
      setPendingAcks(outboxRef.current.size);
    }, 150);
  }, []);

  const queueAndSend = useCallback(
    (msg: ClientMessage) => {
      if ('operationId' in msg) {
        outboxRef.current.set(msg.operationId, msg);
        persistOutboxSoon();
        scheduleAckBadgeUpdate();
      }
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(msg));
      }
    },
    [persistOutboxSoon, scheduleAckBadgeUpdate],
  );

  const makeEnvelope = useCallback(() => {
    const sequence = seqRef.current;
    seqRef.current += 1;
    return {
      operationId: createOperationId(),
      sequence,
      sentAtMs: Date.now(),
      clockOffsetMs: clockOffsetRef.current,
    };
  }, []);

  const handleCursorMove = useCallback(
    (x: number, y: number, tool: ActiveTool, curColor: string, curSize: number) => {
      const ws = wsRef.current;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify({ type: 'cursor:move', x, y, tool, color: curColor, size: curSize }));
    },
    [],
  );

  const handleCursorHide = useCallback(() => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'cursor:hide' }));
  }, []);

  useEffect(() => {
    let closedByUnmount = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const resolveWsUrl = () => {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const activeHost = customHost.trim() || window.location.host;
      return `${protocol}//${activeHost}/ws`;
    };

    const connect = () => {
      if (closedByUnmount) return;
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (wsRef.current && wsRef.current.readyState <= WebSocket.OPEN) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
      }

      setConnState('connecting');
      const ws = new WebSocket(resolveWsUrl());
      wsRef.current = ws;

      ws.addEventListener('open', () => {
        // Always transmit BOTH sessionToken and deviceId alongside any pairingToken so
        // the server prioritizes trusted-device reconnect even if a stale ?token= is in the URL.
        ws.send(
          JSON.stringify({
            type: 'session:hello',
            protocolVersion: PROTOCOL_VERSION,
            role: 'phone',
            deviceId: deviceIdRef.current,
            deviceLabel: deviceLabelRef.current,
            pairingToken: pairingTokenRef.current,
            sessionToken: sessionTokenRef.current,
            clientTimeMs: Date.now(),
          } satisfies ClientMessage),
        );
      });

      ws.addEventListener('message', (event) => {
        let json: unknown;
        try {
          json = JSON.parse(String(event.data));
        } catch {
          return;
        }
        const msg = parseServerMessage(json);
        if (!msg) return;

        switch (msg.type) {
          case 'pairing:pending':
            setStatusMsg(msg.message);
            setConnState('pending');
            break;

          case 'session:welcome': {
            if (msg.notebook) setNotebookStatus(msg.notebook);
            backoffMsRef.current = BASE_RECONNECT_MS;
            sessionTokenRef.current = msg.sessionToken;
            pairingTokenRef.current = undefined;
            void persistSessionToken(msg.sessionToken);
            // Strip one-time ?token= and keep durable ?device=<deviceId> so Desktop-site toggle
            // reloads cleanly and auto-reconnects with zero QR prompt.
            stripTokenFromUrl(deviceIdRef.current);

            let maxOutboxSeq = -1;
            const orderedOutbox = Array.from(outboxRef.current.values()).sort((a, b) => {
              const sa = 'sequence' in a ? a.sequence : 0;
              const sb = 'sequence' in b ? b.sequence : 0;
              return sa - sb;
            });
            for (const queued of orderedOutbox) {
              if ('sequence' in queued && queued.sequence > maxOutboxSeq) {
                maxOutboxSeq = queued.sequence;
              }
            }
            seqRef.current = Math.max(msg.nextSequence, maxOutboxSeq + 1);
            docRef.current.loadSnapshot(msg.snapshot);
            if (msg.instruments) setInstruments(msg.instruments);
            if (msg.snapping) setSnapping(msg.snapping);
            activeInkRef.current?.clearAll();
            syncCommittedFromDoc();
            setStatusMsg(null);
            setConnState('connected');

            for (const queued of orderedOutbox) {
              ws.send(JSON.stringify(queued));
            }

            if (pingTimer !== null) window.clearInterval(pingTimer);
            const sendPing = () => {
              if (ws.readyState !== WebSocket.OPEN) return;
              const pingId = Math.random().toString(36).slice(2, 10);
              pendingPingsRef.current.set(pingId, Date.now());
              ws.send(JSON.stringify({ type: 'ping', pingId, clientTimeMs: Date.now() }));
            };
            sendPing();
            pingTimer = window.setInterval(sendPing, 2000);
            break;
          }

          case 'pong': {
            const sentAt = pendingPingsRef.current.get(msg.pingId);
            if (sentAt !== undefined) {
              pendingPingsRef.current.delete(msg.pingId);
              const now = Date.now();
              const rtt = Math.max(0, now - sentAt);
              const offset = msg.serverTimeMs - (sentAt + now) / 2;
              if (rtt <= bestRttRef.current * 1.15 || !Number.isFinite(bestRttRef.current)) {
                bestRttRef.current = Math.min(bestRttRef.current, rtt);
                clockOffsetRef.current = offset;
              } else {
                clockOffsetRef.current = clockOffsetRef.current * 0.9 + offset * 0.1;
              }
              setRttMs(rtt);
            }
            break;
          }

          case 'ack':
            outboxRef.current.delete(msg.operationId);
            persistOutboxSoon();
            scheduleAckBadgeUpdate();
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
            break;

          case 'stroke:append': {
            const pts = msg.pts ? unpackPoints(msg.pts) : (msg.points ?? []);
            docRef.current.appendStroke(msg.strokeId, pts);
            activeInkRef.current?.appendRemotePoints(msg.strokeId, pts);
            break;
          }

          case 'stroke:commit': {
            const finalPts = msg.pts ? unpackPoints(msg.pts) : msg.points;
            if (finalPts && finalPts.length > 0) {
              activeInkRef.current?.appendRemotePoints(msg.strokeId, finalPts);
            }
            docRef.current.commitStroke(msg.strokeId, finalPts);
            syncCommittedFromDoc();
            activeInkRef.current?.removeStrokeDeferred(msg.strokeId);
            break;
          }

          case 'object:erase':
            docRef.current.eraseObjects(msg.strokeIds ?? [], msg.shapeIds ?? []);
            for (const id of msg.strokeIds ?? []) activeInkRef.current?.clearStrokeNow(id);
            syncCommittedFromDoc();
            break;

          case 'object:erase-area-applied':
            docRef.current.applyAreaEraseDelta(
              msg.removedStrokeIds,
              msg.addedStrokes,
              msg.removedShapeIds ?? [],
            );
            syncCommittedFromDoc();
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

          case 'notebook:status':
            setNotebookStatus(msg.notebook);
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
              if (target) {
                const vw = window.innerWidth;
                const vh = Math.max(240, window.innerHeight - 110);
                const zoom = Math.max(0.25, Math.min(2.2, Math.min((vw - 24) / target.width, (vh - 24) / target.height)));
                setViewport({
                  x: vw * 0.5 - (target.x + target.width * 0.5) * zoom,
                  y: vh * 0.5 - (target.y + target.height * 0.5) * zoom,
                  zoom,
                });
              }
            }
            break;
          }

          case 'history:sync':
            docRef.current.loadSnapshot(msg.snapshot);
            activeInkRef.current?.clearAll();
            syncCommittedFromDoc();
            break;

          case 'error':
            if (
              msg.code === 'TOKEN_INVALID' ||
              msg.code === 'TOKEN_EXPIRED' ||
              msg.code === 'PAIRING_REJECTED' ||
              msg.code === 'UNAUTHORIZED'
            ) {
              pairingTokenRef.current = undefined;
              stripTokenFromUrl(deviceIdRef.current);
              if (msg.code === 'UNAUTHORIZED' || msg.code === 'PAIRING_REJECTED') {
                sessionTokenRef.current = undefined;
                void clearPersistedSessionToken();
              }
              setStatusMsg(msg.message);
              setConnState('error');
            }
            break;
        }
      });

      ws.addEventListener('close', (ev) => {
        if (pingTimer !== null) {
          window.clearInterval(pingTimer);
          pingTimer = null;
        }
        if (closedByUnmount) return;
        if (ev.code === 4002 || ev.code === 4003) {
          setConnState('error');
          return;
        }
        setConnState('disconnected');
        const delay = backoffMsRef.current;
        backoffMsRef.current = Math.min(MAX_RECONNECT_MS, delay * 2);
        reconnectTimer = window.setTimeout(connect, delay);
      });

      ws.addEventListener('error', () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      });
    };

    manualReconnectRef.current = () => {
      backoffMsRef.current = BASE_RECONNECT_MS;
      connect();
    };

    void (async () => {
      const identity = await hydratePhoneIdentity();
      if (closedByUnmount) return;

      const params = new URLSearchParams(window.location.search);
      const urlDevice = params.get('device');
      const urlToken = params.get('token');

      deviceIdRef.current = urlDevice && urlDevice.length >= 4 ? urlDevice : identity.deviceId;
      deviceLabelRef.current = identity.deviceLabel;
      sessionTokenRef.current = identity.sessionToken ?? undefined;
      pairingTokenRef.current = urlToken ?? undefined;

      connect();
    })();

    return () => {
      closedByUnmount = true;
      manualReconnectRef.current = null;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (viewportEmitTimerRef.current !== null) window.clearTimeout(viewportEmitTimerRef.current);
      if (ackBadgeTimerRef.current !== null) window.clearTimeout(ackBadgeTimerRef.current);
      if (outboxPersistTimerRef.current !== null) window.clearTimeout(outboxPersistTimerRef.current);
      wsRef.current?.close();
    };
  }, [customHost, syncCommittedFromDoc, scheduleAckBadgeUpdate, persistOutboxSoon]);

  // Throttle viewport:update more aggressively when Chrome "Desktop site" enlarges the viewport
  const handleVisibleRectChange = useCallback(
    (rect: { x: number; y: number; width: number; height: number }) => {
      pendingRectRef.current = rect;
      if (viewportEmitTimerRef.current !== null) return;
      const delay = window.innerWidth > 900 && !fullBoardView ? 140 : 60;
      viewportEmitTimerRef.current = window.setTimeout(() => {
        viewportEmitTimerRef.current = null;
        const r = pendingRectRef.current;
        if (!r || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
        wsRef.current.send(JSON.stringify({ type: 'viewport:update', frame: r }));
      }, delay);
    },
    [fullBoardView],
  );

  // Authenticated Phone Image Import -> /api/assets/upload -> image:add on active layer
  const handleImportImageFile = useCallback(
    async (file: File) => {
      const mime = file.type as 'image/png' | 'image/jpeg' | 'image/webp';
      if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') {
        setUploadNotice('Only PNG, JPG, and WebP images are supported.');
        window.setTimeout(() => setUploadNotice(null), 2500);
        return;
      }
      if (!sessionTokenRef.current) {
        setUploadNotice('Connect to laptop before importing images.');
        window.setTimeout(() => setUploadNotice(null), 2500);
        return;
      }

      setUploadNotice('Uploading image…');
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });

        const dims = await new Promise<{ width: number; height: number }>((resolve) => {
          const img = new window.Image();
          img.onload = () =>
            resolve({ width: img.naturalWidth || 400, height: img.naturalHeight || 300 });
          img.onerror = () => resolve({ width: 400, height: 300 });
          img.src = dataUrl;
        });

        const baseUrl = customHost.trim()
          ? `${window.location.protocol}//${customHost.trim()}`
          : '';
        const res = await fetch(`${baseUrl}/api/assets/upload`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Session-Token': sessionTokenRef.current,
          },
          body: JSON.stringify({ dataUrl, mimeType: mime }),
        });
        if (!res.ok) throw new Error(`Upload failed (${res.status})`);
        const uploaded = (await res.json()) as {
          assetId: string;
          notebookId: string;
          mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
        };

        const maxW = 420;
        const scale = dims.width > maxW ? maxW / dims.width : 1;
        const w = Math.round(dims.width * scale);
        const h = Math.round(dims.height * scale);
        const center = screenToWorld(window.innerWidth / 2, window.innerHeight / 2, viewport);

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

        queueAndSend({ type: 'image:add', ...makeEnvelope(), image: imageObj });
        setActiveTool('lasso');
        setSelectedIds([imageObj.id]);
        setUploadNotice('Image added!');
        window.setTimeout(() => setUploadNotice(null), 1600);
      } catch (err) {
        setUploadNotice(err instanceof Error ? err.message : 'Image upload failed');
        window.setTimeout(() => setUploadNotice(null), 2600);
      }
    },
    [activeLayerId, customHost, viewport, queueAndSend, makeEnvelope],
  );

  const handleStrokeStart = useCallback(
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
        authorRole: 'phone',
        authorSessionId: 'local-phone',
        createdAtMs: Date.now(),
        layerId: activeLayerId,
      });
      queueAndSend({
        type: 'stroke:start',
        ...makeEnvelope(),
        strokeId,
        tool,
        style,
        color: strokeColor,
        size: strokeSize,
        opacity,
        point,
        layerId: activeLayerId,
      });
      return strokeId;
    },
    [activeLayerId, queueAndSend, makeEnvelope],
  );

  const handleStrokeAppend = useCallback(
    (strokeId: string, points: InkPoint[]) => {
      docRef.current.appendStroke(strokeId, points);
      for (const chunk of chunkPoints(points, MAX_APPEND_BATCH_SIZE)) {
        queueAndSend({ type: 'stroke:append', ...makeEnvelope(), strokeId, pts: packPoints(chunk) });
      }
    },
    [queueAndSend, makeEnvelope],
  );

  const handleStrokeCommit = useCallback(
    (strokeId: string, finalPoints: InkPoint[], allPoints: InkPoint[]) => {
      const chunks = chunkPoints(finalPoints, MAX_APPEND_BATCH_SIZE);
      for (let i = 0; i < Math.max(0, chunks.length - 1); i += 1) {
        queueAndSend({
          type: 'stroke:append',
          ...makeEnvelope(),
          strokeId,
          pts: packPoints(chunks[i]),
        });
      }
      const tail = chunks.length > 0 ? chunks[chunks.length - 1] : undefined;
      docRef.current.commitStroke(strokeId, finalPoints);
      syncCommittedFromDoc();
      queueAndSend({
        type: 'stroke:commit',
        ...makeEnvelope(),
        strokeId,
        pts: tail ? packPoints(tail) : undefined,
      });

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
    [syncCommittedFromDoc, queueAndSend, makeEnvelope, snapping, color, size, activeLayerId],
  );

  const handleShapeCreate = useCallback(
    (shape: ShapeObject) => {
      docRef.current.upsertShape(shape);
      syncCommittedFromDoc();
      queueAndSend({ type: 'shape:upsert', ...makeEnvelope(), shape });
      if (isLargeBoxForPageSuggestion(shape, docRef.current.getFrames())) {
        setBoxToPageSuggestion(shape);
      }
    },
    [syncCommittedFromDoc, queueAndSend, makeEnvelope],
  );

  const sendFrameFocus = useCallback((frameId: string | null, mask?: boolean) => {
    docRef.current.setFocusState(frameId, mask);
    setActiveFrameId(docRef.current.getActiveFrameId());
    setFocusMaskEnabled(docRef.current.isFocusMaskEnabled());
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'frame:focus',
          frameId: docRef.current.getActiveFrameId(),
          focusMaskEnabled: docRef.current.isFocusMaskEnabled(),
        }),
      );
    }
    if (frameId) {
      const target = docRef.current.getFrames().find((f) => f.id === frameId);
      if (target) {
        const vw = window.innerWidth;
        const vh = Math.max(240, window.innerHeight - 110);
        const zoom = Math.max(0.25, Math.min(2.2, Math.min((vw - 24) / target.width, (vh - 24) / target.height)));
        setViewport({
          x: vw * 0.5 - (target.x + target.width * 0.5) * zoom,
          y: vh * 0.5 - (target.y + target.height * 0.5) * zoom,
          zoom,
        });
      }
    }
  }, []);

  const handleCreateFrame = useCallback(
    (opts: {
      title: string;
      sizePreset: PageSizePreset;
      width: number;
      height: number;
      background: CanvasBackground;
    }) => {
      const existing = docRef.current.getFrames();
      const x = existing.length > 0 ? Math.round(existing[existing.length - 1].x + existing[existing.length - 1].width + 80) : 80;
      const y = existing.length > 0 ? Math.round(existing[existing.length - 1].y) : 80;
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
      queueAndSend({ type: 'frame:upsert', ...makeEnvelope(), frame });
      sendFrameFocus(frame.id);
    },
    [makeEnvelope, queueAndSend, sendFrameFocus, syncCommittedFromDoc],
  );

  const handleUpdateFrame = useCallback(
    (frame: FrameObject) => {
      docRef.current.upsertFrame(frame);
      syncCommittedFromDoc();
      queueAndSend({ type: 'frame:upsert', ...makeEnvelope(), frame });
    },
    [makeEnvelope, queueAndSend, syncCommittedFromDoc],
  );

  const handleDuplicateFrame = useCallback(
    (frameId: string) => {
      const dup = docRef.current.duplicateFrame(frameId);
      syncCommittedFromDoc();
      queueAndSend({ type: 'frame:duplicate', ...makeEnvelope(), frameId });
      if (dup) sendFrameFocus(dup.frame.id);
    },
    [makeEnvelope, queueAndSend, sendFrameFocus, syncCommittedFromDoc],
  );

  const handleReorderFrames = useCallback(
    (orderedIds: string[]) => {
      docRef.current.reorderFrames(orderedIds);
      syncCommittedFromDoc();
      queueAndSend({ type: 'frame:reorder', ...makeEnvelope(), orderedIds });
    },
    [makeEnvelope, queueAndSend, syncCommittedFromDoc],
  );

  const handleDeleteFrame = useCallback(
    (frameId: string) => {
      docRef.current.deleteFrame(frameId);
      syncCommittedFromDoc();
      queueAndSend({ type: 'frame:delete', ...makeEnvelope(), frameId });
    },
    [makeEnvelope, queueAndSend, syncCommittedFromDoc],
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
      background,
      createdAtMs: Date.now(),
    };
    docRef.current.upsertFrame(frame);
    docRef.current.eraseObjects([], [box.id]);
    syncCommittedFromDoc();
    queueAndSend({ type: 'frame:upsert', ...makeEnvelope(), frame });
    queueAndSend({ type: 'object:erase', ...makeEnvelope(), strokeIds: [], shapeIds: [box.id] });
    sendFrameFocus(frame.id);
  }, [background, boxToPageSuggestion, makeEnvelope, queueAndSend, sendFrameFocus, syncCommittedFromDoc]);

  const stepRemotePage = (delta: -1 | 1) => {
    const sorted = [...frames].sort((a, b) => a.order - b.order);
    if (sorted.length === 0) return;
    const cur = sorted.findIndex((f) => f.id === activeFrameId);
    const next = Math.max(0, Math.min(sorted.length - 1, (cur >= 0 ? cur : 0) + delta));
    sendFrameFocus(sorted[next].id);
  };

  const handleAcceptShapeSuggestion = () => {
    if (!shapeSuggestion) return;
    const { strokeId, shape } = shapeSuggestion;
    setShapeSuggestion(null);
    queueAndSend({ type: 'shape:convert-stroke', ...makeEnvelope(), strokeId, shape });
  };

  const handleInstrumentUpdate = useCallback((id: InstrumentId, next: InstrumentTransform) => {
    setInstruments((prev) => ({ ...prev, [id]: next }));
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'instrument:update', instrumentId: id, state: next }));
    }
  }, []);

  const handleToggleInstrument = (instrumentId: InstrumentId) => {
    setInstruments((prev) => {
      const next = { ...prev[instrumentId], visible: !prev[instrumentId].visible };
      const ws = wsRef.current;
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'instrument:update', instrumentId, state: next }));
      }
      return { ...prev, [instrumentId]: next };
    });
  };

  const handleCompassCommitArc = useCallback(
    (cx: number, cy: number, radius: number, startAngleDeg: number, sweepAngleDeg: number) => {
      const shape = computeCompassArcShape({
        createId: createOperationId,
        cx,
        cy,
        radius,
        startAngleDeg,
        sweepAngleDeg,
        color,
        strokeWidth: size,
        layerId: activeLayerId,
        showMeasurements: snapping.pinMeasurements,
      });
      handleShapeCreate(shape);
    },
    [activeLayerId, color, handleShapeCreate, size, snapping.pinMeasurements],
  );

  const handleCompassDrawCircle = useCallback(
    (cx: number, cy: number, radius: number) => {
      const shape = computeCompassArcShape({
        createId: createOperationId,
        cx,
        cy,
        radius,
        startAngleDeg: 0,
        sweepAngleDeg: 360,
        color,
        strokeWidth: size,
        layerId: activeLayerId,
        showMeasurements: snapping.pinMeasurements,
      });
      handleShapeCreate(shape);
    },
    [activeLayerId, color, handleShapeCreate, size, snapping.pinMeasurements],
  );

  const handleSnappingChange = (next: SnappingSettings) => {
    setSnapping(next);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'snapping:update', settings: next }));
    }
  };

  const handleErase = useCallback(
    (strokeIds: string[], shapeIds: string[] = []) => {
      if (strokeIds.length === 0 && shapeIds.length === 0) return;
      docRef.current.eraseObjects(strokeIds, shapeIds);
      syncCommittedFromDoc();
      queueAndSend({
        type: 'object:erase',
        ...makeEnvelope(),
        strokeIds,
        ...(shapeIds.length > 0 ? { shapeIds } : {}),
      });
    },
    [syncCommittedFromDoc, queueAndSend, makeEnvelope],
  );

  const handleEraseArea = useCallback(
    (cx: number, cy: number, radius: number) => {
      queueAndSend({ type: 'object:erase-area', ...makeEnvelope(), cx, cy, radius });
    },
    [queueAndSend, makeEnvelope],
  );

  const handleTransformSelected = useCallback(
    (ids: string[], transform: AffineTransform) => {
      queueAndSend({ type: 'object:transform', ...makeEnvelope(), ids, transform });
    },
    [queueAndSend, makeEnvelope],
  );

  const handleDuplicateSelected = () => {
    if (selectedIds.length === 0) return;
    queueAndSend({
      type: 'object:duplicate',
      ...makeEnvelope(),
      ids: selectedIds,
      offsetX: 24,
      offsetY: 24,
    });
  };

  const handleDeleteSelected = () => {
    if (selectedIds.length === 0) return;
    queueAndSend({ type: 'object:delete', ...makeEnvelope(), ids: selectedIds });
    setSelectedIds([]);
  };

  const commitTextModal = () => {
    if (!textModal || !textModal.text.trim()) {
      setTextModal(null);
      return;
    }
    const textObj: TextObject = {
      id: createOperationId(),
      kind: 'text',
      text: textModal.text.trim(),
      x: textModal.x,
      y: textModal.y,
      width: 240,
      fontSize: 22,
      color,
      rotation: 0,
      layerId: activeLayerId,
      createdAtMs: Date.now(),
    };
    queueAndSend({ type: 'text:upsert', ...makeEnvelope(), text: textObj });
    setTextModal(null);
  };

  const toggleFullscreen = async () => {
    const next = !fullscreenChromeHidden;
    setFullscreenChromeHidden(next);
    setOpenDockTab(null);
    try {
      if (next && !document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else if (!next && document.fullscreenElement) {
        await document.exitFullscreen();
      }
    } catch {
      // ignore
    }
  };

  const handleManualReconnect = () => {
    const trimmed = hostDraft.trim();
    if (trimmed && trimmed !== window.location.host) {
      saveCustomHost(trimmed);
      setCustomHost(trimmed);
    } else if (customHost) {
      saveCustomHost(null);
      setCustomHost('');
    }
    manualReconnectRef.current?.();
  };

  return (
    <div className="phone-shell">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) handleImportImageFile(file);
          e.target.value = '';
        }}
      />

      {!fullscreenChromeHidden && (
        <header className="pad-topbar">
          <div className="pad-status">
            <button
              type="button"
              className="mini-btn"
              onClick={() => setShowDrawer(true)}
              aria-label="Open menu"
            >
              <Menu size={16} />
            </button>
            <span className={`pad-badge ${connState}`}>
              {connState === 'connected' ? (
                <Wifi size={12} />
              ) : connState === 'pending' ? (
                <ShieldCheck size={12} />
              ) : (
                <WifiOff size={12} />
              )}
              {connState === 'connected'
                ? rttMs !== null
                  ? `${rttMs}ms`
                  : 'Live'
                : connState === 'pending'
                  ? 'Approval'
                  : connState === 'connecting'
                    ? 'Pairing…'
                    : 'Offline'}
            </span>
            {(connState === 'disconnected' || connState === 'error') && (
              <button
                type="button"
                className="mini-btn reconnect-mini"
                onClick={handleManualReconnect}
                title="Reconnect to laptop"
              >
                <RefreshCw size={12} />
                <span>Reconnect</span>
              </button>
            )}
            {pendingAcks > 0 && <span className="pad-queue">{pendingAcks} q</span>}
            {uploadNotice && <span className="pad-upload-chip">{uploadNotice}</span>}
          </div>

          <div className="pad-top-actions">
            {frames.length > 0 && (
              <>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => stepRemotePage(-1)}
                  title="Previous Page (Remote)"
                  aria-label="Previous page"
                >
                  <ChevronLeft size={14} />
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => stepRemotePage(1)}
                  title="Next Page (Remote)"
                  aria-label="Next page"
                >
                  <ChevronRight size={14} />
                </button>
              </>
            )}
            <button
              type="button"
              className={`mini-btn ${showPageSheet ? 'active' : ''}`}
              onClick={() => {
                setOpenDockTab(null);
                setShowPageSheet(true);
              }}
              title="Pages & Remote"
            >
              <FileText size={13} />
              <span>{frames.length > 0 ? frames.length : 'Pages'}</span>
            </button>
            <button
              type="button"
              className={`mini-btn ${activeTool === 'pointer' ? 'active' : ''}`}
              onClick={() => {
                setOpenDockTab(null);
                setActiveTool((t) => (t === 'pointer' ? 'pen' : 'pointer'));
              }}
              title="Toggle Pointer / Aim Cursor"
            >
              <MousePointer2 size={14} />
              <span>Aim</span>
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={toggleFullscreen}
              title="True Fullscreen"
            >
              <Maximize size={13} />
            </button>
          </div>
        </header>
      )}

      <main className="pad-canvas-wrap">
        <WritingPad
          ref={activeInkRef}
          strokes={strokes}
          texts={texts}
          images={images}
          shapes={shapes}
          frames={frames}
          activeFrameId={activeFrameId}
          focusMaskEnabled={focusMaskEnabled}
          layers={layers}
          activeLayerId={activeLayerId}
          background={background}
          viewport={viewport}
          onViewportChange={setViewport}
          onVisibleRectChange={handleVisibleRectChange}
          activeTool={activeTool}
          inkStyle={inkStyle}
          color={color}
          size={size}
          selectedIds={selectedIds}
          onSelectionChange={setSelectedIds}
          instruments={instruments}
          snapping={snapping}
          doubleTapPanEnabled={doubleTapPanEnabled}
          fullBoardView={fullBoardView}
          onDoubleTapToggleTool={() =>
            setActiveTool((prev) => (prev === 'pan' ? 'pen' : 'pan'))
          }
          onStrokeStart={handleStrokeStart}
          onStrokeAppend={handleStrokeAppend}
          onStrokeCommit={handleStrokeCommit}
          onShapeCreate={handleShapeCreate}
          onErase={handleErase}
          onEraseArea={handleEraseArea}
          onTransformSelected={handleTransformSelected}
          onRequestTextAt={(x, y) => setTextModal({ x, y, text: '' })}
          onCursorMove={handleCursorMove}
          onCursorHide={handleCursorHide}
          onCanvasInteract={() => setOpenDockTab(null)}
          overlayChildren={
            <InstrumentsOverlay
              instruments={instruments}
              viewport={viewport}
              snapping={snapping}
              activeColor={color}
              activeStrokeWidth={size}
              onUpdate={handleInstrumentUpdate}
              onCompassCommitArc={handleCompassCommitArc}
              onCompassDrawCircle={handleCompassDrawCircle}
            />
          }
        />

        {connState === 'pending' && statusMsg && (
          <div className="pad-overlay-pending">
            <ShieldCheck size={28} color="#2563eb" />
            <strong>Waiting for Approval</strong>
            <p>{statusMsg}</p>
          </div>
        )}

        {connState === 'error' && statusMsg && (
          <div className="pad-overlay-error">
            <strong>Connection / Pairing</strong>
            <p>{statusMsg}</p>
            <label className="pad-host-field">
              <span>Laptop host (if IP changed):</span>
              <input
                type="text"
                value={hostDraft}
                onChange={(e) => setHostDraft(e.target.value)}
                placeholder="192.168.x.x:47821"
              />
            </label>
            <div className="pad-modal-actions" style={{ justifyContent: 'center', marginTop: 10 }}>
              <button type="button" className="retry-btn" onClick={handleManualReconnect}>
                Reconnect
              </button>
            </div>
          </div>
        )}

        {textModal && (
          <div className="pad-overlay-pending">
            <strong>Add Text Box</strong>
            <textarea
              autoFocus
              rows={3}
              className="pad-text-input"
              placeholder="Type note…"
              value={textModal.text}
              onChange={(e) => setTextModal({ ...textModal, text: e.target.value })}
            />
            <div className="pad-modal-actions">
              <button type="button" className="retry-btn secondary" onClick={() => setTextModal(null)}>
                Cancel
              </button>
              <button type="button" className="retry-btn" onClick={commitTextModal}>
                Place
              </button>
            </div>
          </div>
        )}

        {boxToPageSuggestion && !fullscreenChromeHidden && (
          <div className="pad-suggest-pill" style={{ top: shapeSuggestion ? 46 : 10 }}>
            <FileText size={13} />
            <span>Convert to Page Frame?</span>
            <button type="button" className="pad-sug-ok" onClick={handleConvertBoxToFrame}>
              Convert
            </button>
            <button type="button" onClick={() => setBoxToPageSuggestion(null)}>
              Keep
            </button>
          </div>
        )}

                {shapeSuggestion && !fullscreenChromeHidden && (
          <div className="pad-suggest-pill">
            <Sparkles size={13} />
            <span>Convert to {shapeSuggestion.shape.shapeType}?</span>
            <button type="button" className="pad-sug-ok" onClick={handleAcceptShapeSuggestion}>
              Convert
            </button>
            <button type="button" onClick={() => setShapeSuggestion(null)}>
              Keep
            </button>
          </div>
        )}

        {selectedIds.length > 0 && activeTool === 'lasso' && !fullscreenChromeHidden && (
          <div className="pad-sel-pill">
            <span>{selectedIds.length} sel</span>
            <button type="button" onClick={handleDuplicateSelected}>
              <Copy size={13} /> Dup
            </button>
            <button type="button" className="danger" onClick={handleDeleteSelected}>
              <Trash2 size={13} /> Del
            </button>
          </div>
        )}
      </main>

      <PhonePageSheet
        open={showPageSheet}
        onClose={() => setShowPageSheet(false)}
        frames={frames}
        activeFrameId={activeFrameId}
        focusMaskEnabled={focusMaskEnabled}
        onSelectFrame={(id) => sendFrameFocus(id, id === null ? false : undefined)}
        onToggleFocusMask={() => sendFrameFocus(activeFrameId, !focusMaskEnabled)}
        onCreateFrame={handleCreateFrame}
        onUpdateFrame={handleUpdateFrame}
        onDuplicateFrame={handleDuplicateFrame}
        onReorderFrames={handleReorderFrames}
        onDeleteFrame={handleDeleteFrame}
      />

            <PhoneDrawer
        open={showDrawer}
        onClose={() => setShowDrawer(false)}
        onImportImage={() => fileInputRef.current?.click()}
        notebookStatus={notebookStatus}
        onOpenNotebook={(notebookId) => {
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'notebook:open', notebookId }));
          }
        }}
        layers={layers}
        activeLayerId={activeLayerId}
        onSelectActiveLayer={(layerId) => {
          const ws = wsRef.current;
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'layer:set-active', layerId }));
          }
        }}
        onCreateLayer={(name) => queueAndSend({ type: 'layer:create', ...makeEnvelope(), name })}
        onUpdateLayer={(layerId, patch) =>
          queueAndSend({ type: 'layer:update', ...makeEnvelope(), layerId, ...patch })
        }
        background={background}
        onBackgroundChange={(bg) => {
          docRef.current.setBackground(bg);
          syncCommittedFromDoc();
          queueAndSend({ type: 'canvas:background', ...makeEnvelope(), background: bg });
        }}
        inkStyle={inkStyle}
        onInkStyleChange={setInkStyle}
        instruments={instruments}
        onToggleInstrument={handleToggleInstrument}
        snapping={snapping}
        onSnappingChange={handleSnappingChange}
        activeTool={activeTool}
        onSelectTool={setActiveTool}
        doubleTapPanEnabled={doubleTapPanEnabled}
        onToggleDoubleTapPan={() => setDoubleTapPanEnabled((v) => !v)}
        fullBoardView={fullBoardView}
        onToggleFullBoardView={() => setFullBoardView((v) => !v)}
        zoomPercent={Math.round(viewport.zoom * 100)}
        onResetZoom={() => setViewport({ x: 0, y: 0, zoom: 1 })}
      />

      {fullscreenChromeHidden ? (
        <button
          type="button"
          className="pad-fullscreen-handle"
          onClick={toggleFullscreen}
          aria-label="Expand toolbar"
        >
          <ChevronUp size={14} /> <span className="pad-handle-bar" />
        </button>
      ) : (
        <DockToolbar
          compact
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
          onUndo={() => queueAndSend({ type: 'history:undo', ...makeEnvelope() })}
          onRedo={() => queueAndSend({ type: 'history:redo', ...makeEnvelope() })}
          onTriggerImageImport={() => fileInputRef.current?.click()}
        />
      )}
    </div>
  );
}
