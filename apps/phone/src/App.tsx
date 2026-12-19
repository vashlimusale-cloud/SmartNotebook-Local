import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Eraser,
  Grid3X3,
  Hand,
  Highlighter,
  Maximize,
  Minimize,
  PenTool,
  Redo2,
  RotateCcw,
  Undo2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  createOperationId,
  NotebookDocument,
  parseServerMessage,
  PROTOCOL_VERSION,
  type ActiveTool,
  type CanvasBackground,
  type ClientMessage,
  type DrawingTool,
  type InkPoint,
  type StrokeRecord,
  type ViewportState,
} from '@smartnotebook/shared-protocol';
import { WritingPad } from './components/WritingPad';

const PALETTE = ['#0f172a', '#1d4ed8', '#dc2626', '#059669', '#d97706', '#7c3aed'];
const WIDTH_PRESETS = [2.5, 4.5, 8, 13];
const SESSION_KEY = 'smartnotebook.phone.sessionToken';

type ConnState = 'connecting' | 'connected' | 'disconnected' | 'error';

function detectDeviceLabel(): string {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) {
    const match = ua.match(/Android\s[\d.]+;\s*([^;)]+)/i);
    if (match?.[1]) return match[1].trim().slice(0, 32);
    return 'Android Phone';
  }
  return 'Mobile Writing Pad';
}

export function App() {
  const docRef = useRef(new NotebookDocument());
  const wsRef = useRef<WebSocket | null>(null);
  const seqRef = useRef(0);
  const clockOffsetRef = useRef(0);
  const bestRttRef = useRef(Infinity);
  const pendingPingsRef = useRef<Map<string, number>>(new Map());
  const outboxRef = useRef<Map<string, ClientMessage>>(new Map());
  const pairingTokenRef = useRef<string | undefined>(undefined);
  const sessionTokenRef = useRef<string | undefined>(undefined);
  const viewportEmitTimerRef = useRef<number | null>(null);
  const pendingRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(
    null,
  );

  const [connState, setConnState] = useState<ConnState>('connecting');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pendingAcks, setPendingAcks] = useState(0);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [strokes, setStrokes] = useState<StrokeRecord[]>([]);
  const [background, setBackground] = useState<CanvasBackground>('graph');
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [viewport, setViewport] = useState<ViewportState>({ x: 0, y: 0, zoom: 1 });
  const [activeTool, setActiveTool] = useState<ActiveTool>('pen');
  const [color, setColor] = useState<string>('#0f172a');
  const [size, setSize] = useState<number>(4.5);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const syncFromDoc = useCallback(() => {
    const snap = docRef.current.getSnapshot();
    setStrokes(snap.strokes);
    setBackground(snap.background);
    setCanUndo(snap.canUndo);
    setCanRedo(snap.canRedo);
  }, []);

  const queueAndSend = useCallback((msg: ClientMessage) => {
    if ('operationId' in msg) {
      outboxRef.current.set(msg.operationId, msg);
      setPendingAcks(outboxRef.current.size);
    }
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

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

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlToken = params.get('token');
    if (urlToken) {
      pairingTokenRef.current = urlToken;
    }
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
        const hello: ClientMessage = {
          type: 'session:hello',
          protocolVersion: PROTOCOL_VERSION,
          role: 'phone',
          deviceLabel: detectDeviceLabel(),
          pairingToken: pairingTokenRef.current,
          sessionToken: pairingTokenRef.current ? undefined : sessionTokenRef.current,
          clientTimeMs: Date.now(),
        };
        ws.send(JSON.stringify(hello));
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
          case 'session:welcome':
            sessionTokenRef.current = msg.sessionToken;
            pairingTokenRef.current = undefined;
            try {
              localStorage.setItem(SESSION_KEY, msg.sessionToken);
            } catch {
              // ignore
            }
            // Strip one-time token from URL so reloads reuse sessionToken cleanly
            if (window.location.search.includes('token=')) {
              window.history.replaceState({}, '', window.location.pathname);
            }
            // Resume sequence safely above both server record and any queued local ops
            let maxOutboxSeq = -1;
            for (const queued of outboxRef.current.values()) {
              if ('sequence' in queued && queued.sequence > maxOutboxSeq) {
                maxOutboxSeq = queued.sequence;
              }
            }
            seqRef.current = Math.max(msg.nextSequence, maxOutboxSeq + 1);
            docRef.current.loadSnapshot(msg.snapshot);
            syncFromDoc();
            setErrorMsg(null);
            setConnState('connected');

            // Flush any unacked outbox operations (guaranteed no silent stroke loss across Wi-Fi blips)
            for (const queued of outboxRef.current.values()) {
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
            setPendingAcks(outboxRef.current.size);
            break;

          case 'stroke:start':
            docRef.current.startStroke({
              strokeId: msg.strokeId,
              tool: msg.tool,
              color: msg.color,
              size: msg.size,
              opacity: msg.opacity,
              point: msg.point,
              authorRole: msg.authorRole,
              authorSessionId: msg.authorSessionId,
              createdAtMs: msg.serverReceivedAtMs,
            });
            syncFromDoc();
            break;

          case 'stroke:append':
            docRef.current.appendStroke(msg.strokeId, msg.points);
            syncFromDoc();
            break;

          case 'stroke:commit':
            docRef.current.commitStroke(msg.strokeId, msg.points);
            syncFromDoc();
            break;

          case 'object:erase':
            docRef.current.eraseStrokes(msg.strokeIds);
            syncFromDoc();
            break;

          case 'canvas:background':
            docRef.current.setBackground(msg.background);
            syncFromDoc();
            break;

          case 'history:sync':
            docRef.current.loadSnapshot(msg.snapshot);
            syncFromDoc();
            break;

          case 'error':
            if (
              msg.code === 'TOKEN_INVALID' ||
              msg.code === 'TOKEN_EXPIRED' ||
              msg.code === 'UNAUTHORIZED'
            ) {
              setErrorMsg(msg.message);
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
        // Don't spin endlessly on rejected pairing token
        if (ev.code === 4002 || ev.code === 4003) {
          setConnState('error');
          return;
        }
        setConnState('disconnected');
        reconnectTimer = window.setTimeout(connect, 1500);
      });

      ws.addEventListener('error', () => {
        ws.close();
      });
    };

    connect();

    return () => {
      closedByUnmount = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      if (pingTimer !== null) window.clearInterval(pingTimer);
      if (viewportEmitTimerRef.current !== null) window.clearTimeout(viewportEmitTimerRef.current);
      wsRef.current?.close();
    };
  }, [syncFromDoc]);

  const handleVisibleRectChange = useCallback(
    (rect: { x: number; y: number; width: number; height: number }) => {
      pendingRectRef.current = rect;
      if (viewportEmitTimerRef.current !== null) return;
      viewportEmitTimerRef.current = window.setTimeout(() => {
        viewportEmitTimerRef.current = null;
        const r = pendingRectRef.current;
        if (!r || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
        wsRef.current.send(JSON.stringify({ type: 'viewport:update', frame: r }));
      }, 60);
    },
    [],
  );

  const handleStrokeStart = useCallback(
    (tool: DrawingTool, strokeColor: string, strokeSize: number, point: InkPoint): string => {
      const strokeId = createOperationId();
      const opacity = tool === 'highlighter' ? 0.36 : 1;
      docRef.current.startStroke({
        strokeId,
        tool,
        color: strokeColor,
        size: strokeSize,
        opacity,
        point,
        authorRole: 'phone',
        authorSessionId: 'local-phone',
        createdAtMs: Date.now(),
      });
      syncFromDoc();
      queueAndSend({
        type: 'stroke:start',
        ...makeEnvelope(),
        strokeId,
        tool,
        color: strokeColor,
        size: strokeSize,
        opacity,
        point,
      });
      return strokeId;
    },
    [syncFromDoc, queueAndSend, makeEnvelope],
  );

  const handleStrokeAppend = useCallback(
    (strokeId: string, points: InkPoint[]) => {
      docRef.current.appendStroke(strokeId, points);
      syncFromDoc();
      queueAndSend({
        type: 'stroke:append',
        ...makeEnvelope(),
        strokeId,
        points,
      });
    },
    [syncFromDoc, queueAndSend, makeEnvelope],
  );

  const handleStrokeCommit = useCallback(
    (strokeId: string, finalPoints: InkPoint[]) => {
      docRef.current.commitStroke(strokeId, finalPoints);
      syncFromDoc();
      queueAndSend({
        type: 'stroke:commit',
        ...makeEnvelope(),
        strokeId,
        points: finalPoints.length > 0 ? finalPoints : undefined,
      });
    },
    [syncFromDoc, queueAndSend, makeEnvelope],
  );

  const handleErase = useCallback(
    (strokeIds: string[]) => {
      docRef.current.eraseStrokes(strokeIds);
      syncFromDoc();
      queueAndSend({
        type: 'object:erase',
        ...makeEnvelope(),
        strokeIds,
      });
    },
    [syncFromDoc, queueAndSend, makeEnvelope],
  );

  const handleUndo = () => {
    queueAndSend({ type: 'history:undo', ...makeEnvelope() });
  };

  const handleRedo = () => {
    queueAndSend({ type: 'history:redo', ...makeEnvelope() });
  };

  const cycleBackground = () => {
    const order: CanvasBackground[] = ['graph', 'ruled', 'plain'];
    const next = order[(order.indexOf(background) + 1) % order.length];
    docRef.current.setBackground(next);
    syncFromDoc();
    queueAndSend({ type: 'canvas:background', ...makeEnvelope(), background: next });
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      // ignore on unsupported browsers
    }
  };

  return (
    <div className="phone-shell">
      <header className="pad-topbar">
        <div className="pad-status">
          <span className={`pad-badge ${connState}`}>
            {connState === 'connected' ? <Wifi size={13} /> : <WifiOff size={13} />}
            {connState === 'connected'
              ? rttMs !== null
                ? `${rttMs}ms`
                : 'Live'
              : connState === 'connecting'
                ? 'Pairing…'
                : 'Offline'}
          </span>
          {pendingAcks > 0 && <span className="pad-queue">{pendingAcks} queued</span>}
        </div>

        <div className="pad-top-actions">
          <button type="button" className="mini-btn" onClick={cycleBackground} title="Background">
            <Grid3X3 size={15} />
            <span>{background[0].toUpperCase() + background.slice(1)}</span>
          </button>
          <button
            type="button"
            className="mini-btn"
            onClick={() => setViewport({ x: 0, y: 0, zoom: 1 })}
            title="Reset zoom"
          >
            <RotateCcw size={14} />
            <span>{Math.round(viewport.zoom * 100)}%</span>
          </button>
          <button type="button" className="mini-btn" onClick={toggleFullscreen} title="Fullscreen">
            {isFullscreen ? <Minimize size={15} /> : <Maximize size={15} />}
          </button>
        </div>
      </header>

      <main className="pad-canvas-wrap">
        <WritingPad
          strokes={strokes}
          background={background}
          viewport={viewport}
          onViewportChange={setViewport}
          onVisibleRectChange={handleVisibleRectChange}
          activeTool={activeTool}
          color={color}
          size={size}
          onStrokeStart={handleStrokeStart}
          onStrokeAppend={handleStrokeAppend}
          onStrokeCommit={handleStrokeCommit}
          onErase={handleErase}
        />

        {connState === 'error' && errorMsg && (
          <div className="pad-overlay-error">
            <strong>Pairing Required</strong>
            <p>{errorMsg}</p>
            <button type="button" className="retry-btn" onClick={() => window.location.reload()}>
              Retry
            </button>
          </div>
        )}
      </main>

      {/* Option B Full Mobile Toolbar */}
      <footer className="pad-toolbar" aria-label="Writing pad toolbar">
        <div className="pad-tool-row">
          <button
            type="button"
            className={`pad-tool-btn ${activeTool === 'pen' ? 'active' : ''}`}
            onClick={() => setActiveTool('pen')}
          >
            <PenTool size={18} />
          </button>
          <button
            type="button"
            className={`pad-tool-btn ${activeTool === 'highlighter' ? 'active' : ''}`}
            onClick={() => setActiveTool('highlighter')}
          >
            <Highlighter size={18} />
          </button>
          <button
            type="button"
            className={`pad-tool-btn ${activeTool === 'eraser' ? 'active' : ''}`}
            onClick={() => setActiveTool('eraser')}
          >
            <Eraser size={18} />
          </button>
          <button
            type="button"
            className={`pad-tool-btn ${activeTool === 'pan' ? 'active' : ''}`}
            onClick={() => setActiveTool('pan')}
          >
            <Hand size={18} />
          </button>

          <div className="pad-sep" />

          <button type="button" className="pad-tool-btn" onClick={handleUndo} disabled={!canUndo}>
            <Undo2 size={18} />
          </button>
          <button type="button" className="pad-tool-btn" onClick={handleRedo} disabled={!canRedo}>
            <Redo2 size={18} />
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

          <div className="pad-sep" />

          <div className="pad-widths">
            {WIDTH_PRESETS.map((w) => (
              <button
                key={w}
                type="button"
                className={`pad-width-btn ${size === w ? 'active' : ''}`}
                onClick={() => setSize(w)}
              >
                <span
                  className="pad-width-dot"
                  style={{ width: Math.min(18, w + 4), height: Math.min(18, w + 4) }}
                />
              </button>
            ))}
          </div>
        </div>
      </footer>
    </div>
  );
}
