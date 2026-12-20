import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronUp,
  CircleSlash,
  Copy,
  Eraser,
  Hand,
  Highlighter,
  Lasso,
  Maximize,
  Menu,
  MousePointer2,
  Pen,
  Pencil,
  Redo2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  chunkPoints,
  createDefaultInstrumentsState,
  createOperationId,
  DEFAULT_LAYER_ID,
  DEFAULT_SNAPPING_SETTINGS,
  getToolDefaultOpacity,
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
  type ImageObject,
  type InkPoint,
  type InkStyle,
  type InstrumentId,
  type InstrumentsState,
  type LayerRecord,
  type ShapeObject,
  type SnappingSettings,
  type StrokeRecord,
  type TextObject,
  type ViewportState,
} from '@smartnotebook/shared-protocol';
import { PhoneDrawer } from './components/PhoneDrawer';
import { WritingPad, type PadActiveInkHandle } from './components/WritingPad';

const PALETTE = ['#0f172a', '#1d4ed8', '#dc2626', '#059669', '#d97706', '#7c3aed'];
const SESSION_KEY = 'smartnotebook.phone.sessionToken';
const DEVICE_ID_KEY = 'smartnotebook.phone.deviceId';
const DEVICE_LABEL_KEY = 'smartnotebook.phone.deviceLabel';
const OUTBOX_KEY = 'smartnotebook.phone.outbox.v1';

type ConnState = 'connecting' | 'pending' | 'connected' | 'disconnected' | 'error';

function detectOrLoadDeviceLabel(): string {
  try {
    const saved = localStorage.getItem(DEVICE_LABEL_KEY);
    if (saved && saved.trim()) return saved.trim().slice(0, 32);
  } catch {
    // ignore
  }
  const ua = navigator.userAgent;
  let label = 'Mobile Writing Pad';
  if (/android/i.test(ua)) {
    const match = ua.match(/Android\s[\d.]+;\s*([^;)]+)/i);
    label = match?.[1] ? match[1].trim().slice(0, 32) : 'Android Phone';
  }
  try {
    localStorage.setItem(DEVICE_LABEL_KEY, label);
  } catch {
    // ignore
  }
  return label;
}

/**
 * Resolves a stable deviceId from either URL (?device=...) or localStorage so toggling
 * Android Chrome to "Desktop site" never loses device identity or forces a re-pair.
 */
function getOrCreateDeviceId(): string {
  try {
    const params = new URLSearchParams(window.location.search);
    const urlDevice = params.get('device');
    if (urlDevice && urlDevice.length >= 4) {
      localStorage.setItem(DEVICE_ID_KEY, urlDevice);
      return urlDevice;
    }
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.length >= 4) return existing;
    const created = `phone-${createOperationId()}`;
    localStorage.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    return `phone-${createOperationId()}`;
  }
}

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
  const deviceIdRef = useRef<string>(getOrCreateDeviceId());
  const deviceLabelRef = useRef<string>(detectOrLoadDeviceLabel());
  const viewportEmitTimerRef = useRef<number | null>(null);
  const pendingRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(
    null,
  );
  const ackBadgeTimerRef = useRef<number | null>(null);
  const outboxPersistTimerRef = useRef<number | null>(null);

  const [connState, setConnState] = useState<ConnState>('connecting');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [pendingAcks, setPendingAcks] = useState(outboxRef.current.size);
  const [rttMs, setRttMs] = useState<number | null>(null);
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
  const [doubleTapPanEnabled, setDoubleTapPanEnabled] = useState(false);
  const [fullBoardView, setFullBoardView] = useState(false);
  const [showDrawer, setShowDrawer] = useState(false);
  const [fullscreenChromeHidden, setFullscreenChromeHidden] = useState(false);
  const [textModal, setTextModal] = useState<{ x: number; y: number; text: string } | null>(null);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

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
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) pairingTokenRef.current = urlToken;
    try {
      sessionTokenRef.current = localStorage.getItem(SESSION_KEY) ?? undefined;
    } catch {
      sessionTokenRef.current = undefined;
    }

    let closedByUnmount = false;
    let reconnectTimer: number | null = null;
    let pingTimer: number | null = null;

    const connect = () => {
      if (closedByUnmount) return;
      setConnState('connecting');
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.addEventListener('open', () => {
        ws.send(
          JSON.stringify({
            type: 'session:hello',
            protocolVersion: PROTOCOL_VERSION,
            role: 'phone',
            deviceId: deviceIdRef.current,
            deviceLabel: deviceLabelRef.current,
            pairingToken: pairingTokenRef.current,
            sessionToken: pairingTokenRef.current ? undefined : sessionTokenRef.current,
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
            sessionTokenRef.current = msg.sessionToken;
            pairingTokenRef.current = undefined;
            try {
              localStorage.setItem(SESSION_KEY, msg.sessionToken);
            } catch {
              // ignore
            }
            // Persist ?device=<deviceId> in URL (strip one-time ?token=) so toggling Chrome "Desktop site"
            // reloads cleanly and auto-reconnects without requiring another QR scan!
            const nextParams = new URLSearchParams();
            nextParams.set('device', deviceIdRef.current);
            window.history.replaceState({}, '', `${window.location.pathname}?${nextParams.toString()}`);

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
            docRef.current.eraseStrokes(msg.strokeIds);
            for (const id of msg.strokeIds) activeInkRef.current?.clearStrokeNow(id);
            syncCommittedFromDoc();
            break;

          case 'object:erase-area-applied':
            docRef.current.applyAreaEraseDelta(msg.removedStrokeIds, msg.addedStrokes);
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

          case 'instruments:sync':
            setInstruments(msg.instruments);
            break;

          case 'snapping:sync':
            setSnapping(msg.settings);
            break;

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
        reconnectTimer = window.setTimeout(connect, 1500);
      });

      ws.addEventListener('error', () => ws.close());
    };

    connect();
    return () => {
      closedByUnmount = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (viewportEmitTimerRef.current !== null) window.clearTimeout(viewportEmitTimerRef.current);
      if (ackBadgeTimerRef.current !== null) window.clearTimeout(ackBadgeTimerRef.current);
      if (outboxPersistTimerRef.current !== null) window.clearTimeout(outboxPersistTimerRef.current);
      wsRef.current?.close();
    };
  }, [syncCommittedFromDoc, scheduleAckBadgeUpdate, persistOutboxSoon]);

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

        const res = await fetch('/api/assets/upload', {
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
    [activeLayerId, viewport, queueAndSend, makeEnvelope],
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
    },
    [syncCommittedFromDoc, queueAndSend, makeEnvelope],
  );

  const handleAcceptShapeSuggestion = () => {
    if (!shapeSuggestion) return;
    const { strokeId, shape } = shapeSuggestion;
    setShapeSuggestion(null);
    queueAndSend({ type: 'shape:convert-stroke', ...makeEnvelope(), strokeId, shape });
  };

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

  const handleSnappingChange = (next: SnappingSettings) => {
    setSnapping(next);
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'snapping:update', settings: next }));
    }
  };

  const handleErase = useCallback(
    (strokeIds: string[]) => {
      docRef.current.eraseStrokes(strokeIds);
      syncCommittedFromDoc();
      queueAndSend({ type: 'object:erase', ...makeEnvelope(), strokeIds });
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
            {pendingAcks > 0 && <span className="pad-queue">{pendingAcks} q</span>}
            {uploadNotice && <span className="pad-upload-chip">{uploadNotice}</span>}
          </div>

          <div className="pad-top-actions">
            <button
              type="button"
              className={`mini-btn ${activeTool === 'pointer' ? 'active' : ''}`}
              onClick={() => setActiveTool((t) => (t === 'pointer' ? 'pen' : 'pointer'))}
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
            <strong>Pairing Required</strong>
            <p>{statusMsg}</p>
            <button type="button" className="retry-btn" onClick={() => window.location.reload()}>
              Retry
            </button>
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

        {shapeSuggestion && !fullscreenChromeHidden && (
          <div className="pad-suggest-pill">
            <Sparkles size={13} />
            <span>{shapeSuggestion.shape.shapeType}?</span>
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

      <PhoneDrawer
        open={showDrawer}
        onClose={() => setShowDrawer(false)}
        onImportImage={() => fileInputRef.current?.click()}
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
        <footer className="pad-toolbar" aria-label="Writing pad toolbar">
          <div className="pad-tool-row">
            <button
              type="button"
              className={`pad-tool-btn ${activeTool === 'pen' ? 'active' : ''}`}
              onClick={() => setActiveTool('pen')}
              title="Pen"
            >
              <Pen size={16} />
            </button>
            <button
              type="button"
              className={`pad-tool-btn ${activeTool === 'pencil' ? 'active' : ''}`}
              onClick={() => setActiveTool('pencil')}
              title="Pencil"
            >
              <Pencil size={16} />
            </button>
            <button
              type="button"
              className={`pad-tool-btn ${activeTool === 'highlighter' ? 'active' : ''}`}
              onClick={() => setActiveTool('highlighter')}
              title="Highlighter"
            >
              <Highlighter size={16} />
            </button>
            <button
              type="button"
              className={`pad-tool-btn ${activeTool === 'eraser' ? 'active' : ''}`}
              onClick={() => setActiveTool('eraser')}
              title="Stroke Eraser"
            >
              <Eraser size={16} />
            </button>
            <button
              type="button"
              className={`pad-tool-btn ${activeTool === 'area-eraser' ? 'active' : ''}`}
              onClick={() => setActiveTool('area-eraser')}
              title="Area Eraser"
            >
              <CircleSlash size={16} />
            </button>
            <button
              type="button"
              className={`pad-tool-btn ${activeTool === 'lasso' ? 'active' : ''}`}
              onClick={() => setActiveTool('lasso')}
              title="Lasso / Select"
            >
              <Lasso size={16} />
            </button>
            <button
              type="button"
              className={`pad-tool-btn ${activeTool === 'text' ? 'active' : ''}`}
              onClick={() => setActiveTool('text')}
              title="Text"
            >
              <Type size={16} />
            </button>
            <button
              type="button"
              className={`pad-tool-btn ${activeTool === 'pointer' ? 'active pointer-active' : ''}`}
              onClick={() => setActiveTool('pointer')}
              title="Pointer"
            >
              <MousePointer2 size={16} />
            </button>
            <button
              type="button"
              className={`pad-tool-btn ${activeTool === 'pan' ? 'active' : ''}`}
              onClick={() => setActiveTool('pan')}
              title="Pan"
            >
              <Hand size={16} />
            </button>
          </div>

          <div className="pad-tool-row secondary">
            <div className="pad-swatches">
              {PALETTE.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={`pad-swatch ${color === hex ? 'active' : ''}`}
                  style={{ backgroundColor: hex }}
                  onClick={() => setColor(hex)}
                  aria-label={`Color ${hex}`}
                />
              ))}
            </div>

            <label className="pad-slider-wrap">
              <input
                type="range"
                min={1.5}
                max={24}
                step={0.5}
                value={size}
                onChange={(e) => setSize(Number(e.target.value))}
                className="pad-slider"
              />
              <span className="pad-size-val">{size.toFixed(1)}</span>
            </label>

            <button
              type="button"
              className="pad-hist-btn"
              onClick={() => queueAndSend({ type: 'history:undo', ...makeEnvelope() })}
              disabled={!canUndo}
            >
              <Undo2 size={16} />
            </button>
            <button
              type="button"
              className="pad-hist-btn"
              onClick={() => queueAndSend({ type: 'history:redo', ...makeEnvelope() })}
              disabled={!canRedo}
            >
              <Redo2 size={16} />
            </button>
          </div>
        </footer>
      )}
    </div>
  );
}
