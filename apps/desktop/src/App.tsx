import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Eraser,
  Grid3X3,
  Hand,
  Highlighter,
  Maximize2,
  PenTool,
  QrCode,
  Redo2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  clampZoom,
  createOperationId,
  NotebookDocument,
  zoomAroundScreenPoint,
  type ActiveTool,
  type CanvasBackground,
  type DrawingTool,
  type InkPoint,
  type PairingInfo,
  type PhoneFrame,
  type ServerMessage,
  type StrokeRecord,
  type ViewportState,
} from '@smartnotebook/shared-protocol';
import { LatencyHud } from './components/LatencyHud';
import { PairingModal } from './components/PairingModal';
import { SmartboardCanvas } from './components/SmartboardCanvas';
import { DesktopHostClient, type ConnectionState } from './lib/hostClient';
import { LatencyMetrics, type LatencySnapshot } from './lib/metrics';

const PALETTE = ['#0f172a', '#1d4ed8', '#dc2626', '#059669', '#d97706', '#7c3aed'];
const WIDTH_PRESETS = [2.5, 4.5, 8, 13];

export function App() {
  const docRef = useRef(new NotebookDocument());
  const clientRef = useRef<DesktopHostClient | null>(null);
  const metricsRef = useRef(new LatencyMetrics());

  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [strokes, setStrokes] = useState<StrokeRecord[]>([]);
  const [background, setBackground] = useState<CanvasBackground>('graph');
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [viewport, setViewport] = useState<ViewportState>({ x: 0, y: 0, zoom: 1 });
  const [activeTool, setActiveTool] = useState<ActiveTool>('pen');
  const [color, setColor] = useState<string>('#0f172a');
  const [size, setSize] = useState<number>(4.5);
  const [pairingInfo, setPairingInfo] = useState<PairingInfo | null>(null);
  const [showPairing, setShowPairing] = useState(false);
  const [showHud, setShowHud] = useState(true);
  const [hudStats, setHudStats] = useState<LatencySnapshot>(() => metricsRef.current.getSnapshot());
  const [phoneFrames, setPhoneFrames] = useState<Map<string, PhoneFrame>>(new Map());

  const syncFromDoc = useCallback(() => {
    const snap = docRef.current.getSnapshot();
    setStrokes(snap.strokes);
    setBackground(snap.background);
    setCanUndo(snap.canUndo);
    setCanRedo(snap.canRedo);
  }, []);

  const measurePostRenderLatency = useCallback(
    (msg: {
      authorSessionId: string;
      sequence: number;
      sentAtMs: number;
      clockOffsetMs?: number;
      serverSentAtMs: number;
    }) => {
      const serverSent = msg.serverSentAtMs;
      const phoneOffset = msg.clockOffsetMs ?? 0;
      const desktopOffset = clientRef.current?.getClockOffsetMs() ?? 0;
      // Wait for next paint frame to reflect true stroke-to-display latency
      requestAnimationFrame(() => {
        const displayServerTime = Date.now() + desktopOffset;
        const sentServerTime = msg.sentAtMs + phoneOffset;
        const e2eMs = displayServerTime - sentServerTime;
        const srvToDisplayMs = displayServerTime - serverSent;
        metricsRef.current.recordRemoteEvent({
          sessionId: msg.authorSessionId,
          sequence: msg.sequence,
          e2eLatencyMs: e2eMs,
          serverToDisplayMs: srvToDisplayMs,
        });
      });
    },
    [],
  );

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
            }
            syncFromDoc();
            break;

          case 'pairing:status':
            setPairingInfo(msg.pairing);
            // Prune frames for disconnected phones
            setPhoneFrames((prev) => {
              const activeIds = new Set(msg.pairing.connectedPhones.map((p) => p.sessionId));
              let changed = false;
              const next = new Map(prev);
              for (const k of next.keys()) {
                if (!activeIds.has(k)) {
                  next.delete(k);
                  changed = true;
                }
              }
              return changed ? next : prev;
            });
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
            measurePostRenderLatency(msg);
            break;

          case 'stroke:append':
            docRef.current.appendStroke(msg.strokeId, msg.points);
            syncFromDoc();
            measurePostRenderLatency(msg);
            break;

          case 'stroke:commit':
            docRef.current.commitStroke(msg.strokeId, msg.points);
            syncFromDoc();
            measurePostRenderLatency(msg);
            break;

          case 'object:erase':
            docRef.current.eraseStrokes(msg.strokeIds);
            syncFromDoc();
            measurePostRenderLatency(msg);
            break;

          case 'canvas:background':
            docRef.current.setBackground(msg.background);
            syncFromDoc();
            break;

          case 'history:sync':
            docRef.current.loadSnapshot(msg.snapshot);
            syncFromDoc();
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
  }, [syncFromDoc, measurePostRenderLatency]);

  // Continuous FPS & HUD refresh loop
  useEffect(() => {
    let rafId = 0;
    const tick = (t: number) => {
      metricsRef.current.recordFrame(t);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    const statsTimer = window.setInterval(() => {
      setHudStats(metricsRef.current.getSnapshot());
    }, 250);
    return () => {
      cancelAnimationFrame(rafId);
      window.clearInterval(statsTimer);
    };
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === 'l' || e.key === 'L') {
        setShowHud((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if (e.key === '1') {
        setActiveTool('pen');
      } else if (e.key === '2') {
        setActiveTool('highlighter');
      } else if (e.key === '3') {
        setActiveTool('eraser');
      } else if (e.key === '4' || e.key === ' ') {
        setActiveTool('pan');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const handleLocalStrokeStart = useCallback(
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
        authorRole: 'desktop',
        authorSessionId: 'local-desktop',
        createdAtMs: Date.now(),
      });
      syncFromDoc();
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({
          type: 'stroke:start',
          ...env,
          strokeId,
          tool,
          color: strokeColor,
          size: strokeSize,
          opacity,
          point,
        });
      }
      return strokeId;
    },
    [syncFromDoc],
  );

  const handleLocalStrokeAppend = useCallback(
    (strokeId: string, points: InkPoint[]) => {
      docRef.current.appendStroke(strokeId, points);
      syncFromDoc();
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({
          type: 'stroke:append',
          ...env,
          strokeId,
          points,
        });
      }
    },
    [syncFromDoc],
  );

  const handleLocalStrokeCommit = useCallback(
    (strokeId: string, finalPoints: InkPoint[]) => {
      docRef.current.commitStroke(strokeId, finalPoints);
      syncFromDoc();
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({
          type: 'stroke:commit',
          ...env,
          strokeId,
          points: finalPoints.length > 0 ? finalPoints : undefined,
        });
      }
    },
    [syncFromDoc],
  );

  const handleLocalErase = useCallback(
    (strokeIds: string[]) => {
      docRef.current.eraseStrokes(strokeIds);
      syncFromDoc();
      const env = clientRef.current?.nextOp();
      if (env) {
        clientRef.current?.sendRaw({
          type: 'object:erase',
          ...env,
          strokeIds,
        });
      }
    },
    [syncFromDoc],
  );

  const handleUndo = () => {
    const env = clientRef.current?.nextOp();
    if (env && clientRef.current?.sendRaw({ type: 'history:undo', ...env })) return;
    docRef.current.undo();
    syncFromDoc();
  };

  const handleRedo = () => {
    const env = clientRef.current?.nextOp();
    if (env && clientRef.current?.sendRaw({ type: 'history:redo', ...env })) return;
    docRef.current.redo();
    syncFromDoc();
  };

  const handleBackgroundChange = (nextBg: CanvasBackground) => {
    docRef.current.setBackground(nextBg);
    syncFromDoc();
    const env = clientRef.current?.nextOp();
    if (env) {
      clientRef.current?.sendRaw({
        type: 'canvas:background',
        ...env,
        background: nextBg,
      });
    }
  };

  const zoomStep = (multiplier: number) => {
    setViewport((vp) =>
      zoomAroundScreenPoint(vp, window.innerWidth / 2, window.innerHeight / 2, clampZoom(vp.zoom * multiplier)),
    );
  };

  const connectedPhoneCount = pairingInfo?.connectedPhones.length ?? 0;

  return (
    <div className="app-shell">
      <SmartboardCanvas
        strokes={strokes}
        background={background}
        viewport={viewport}
        onViewportChange={setViewport}
        activeTool={activeTool}
        color={color}
        size={size}
        phoneFrames={Array.from(phoneFrames.values())}
        onLocalStrokeStart={handleLocalStrokeStart}
        onLocalStrokeAppend={handleLocalStrokeAppend}
        onLocalStrokeCommit={handleLocalStrokeCommit}
        onLocalErase={handleLocalErase}
      />

      {/* Top Status Bar */}
      <header className="top-bar">
        <div className="brand-pill">
          <span className={`conn-dot ${connectionState}`} />
          <strong>SmartNotebook</strong>
          <span className="phase-badge">Phase 0</span>
        </div>

        <div className="top-actions">
          <div className="bg-toggle" role="group" aria-label="Canvas background">
            <Grid3X3 size={14} className="bg-icon" />
            {(['plain', 'ruled', 'graph'] as CanvasBackground[]).map((bg) => (
              <button
                key={bg}
                type="button"
                className={`bg-btn ${background === bg ? 'active' : ''}`}
                onClick={() => handleBackgroundChange(bg)}
              >
                {bg[0].toUpperCase() + bg.slice(1)}
              </button>
            ))}
          </div>

          <button
            type="button"
            className={`pill-btn ${showHud ? 'active' : ''}`}
            onClick={() => setShowHud((v) => !v)}
            title="Toggle Latency HUD (L)"
          >
            <Activity size={15} /> HUD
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

      {/* Bottom Floating Smartboard Toolbar */}
      <nav className="toolbar" aria-label="Drawing toolbar">
        <button
          type="button"
          className={`tool-btn ${activeTool === 'pen' ? 'active' : ''}`}
          onClick={() => setActiveTool('pen')}
          title="Pen (1)"
        >
          <PenTool size={18} />
        </button>
        <button
          type="button"
          className={`tool-btn ${activeTool === 'highlighter' ? 'active' : ''}`}
          onClick={() => setActiveTool('highlighter')}
          title="Highlighter (2)"
        >
          <Highlighter size={18} />
        </button>
        <button
          type="button"
          className={`tool-btn ${activeTool === 'eraser' ? 'active' : ''}`}
          onClick={() => setActiveTool('eraser')}
          title="Stroke Eraser (3)"
        >
          <Eraser size={18} />
        </button>
        <button
          type="button"
          className={`tool-btn ${activeTool === 'pan' ? 'active' : ''}`}
          onClick={() => setActiveTool('pan')}
          title="Pan (4 / Space)"
        >
          <Hand size={18} />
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

        <div className="widths">
          {WIDTH_PRESETS.map((w) => (
            <button
              key={w}
              type="button"
              className={`width-btn ${size === w ? 'active' : ''}`}
              onClick={() => setSize(w)}
              title={`Size ${w}`}
            >
              <span
                className="width-dot"
                style={{ width: Math.min(18, w + 4), height: Math.min(18, w + 4) }}
              />
            </button>
          ))}
        </div>

        <div className="divider" />

        <button
          type="button"
          className="tool-btn"
          onClick={handleUndo}
          disabled={!canUndo}
          title="Undo (Ctrl+Z)"
        >
          <Undo2 size={18} />
        </button>
        <button
          type="button"
          className="tool-btn"
          onClick={handleRedo}
          disabled={!canRedo}
          title="Redo (Ctrl+Shift+Z)"
        >
          <Redo2 size={18} />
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

      {showPairing && (
        <PairingModal
          livePairing={pairingInfo}
          onRegenerate={(ip) => clientRef.current?.regeneratePairing(ip)}
          onClose={() => setShowPairing(false)}
        />
      )}
    </div>
  );
}
