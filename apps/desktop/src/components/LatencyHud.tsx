import { Activity, RotateCcw, X } from 'lucide-react';
import type { LatencySnapshot } from '../lib/metrics';

interface LatencyHudProps {
  stats: LatencySnapshot;
  strokeCount: number;
  zoom: number;
  onReset: () => void;
  onClose: () => void;
}

function fmt(val: number | null, digits = 1): string {
  if (val === null) return '—';
  return `${val.toFixed(digits)} ms`;
}

export function LatencyHud({ stats, strokeCount, zoom, onReset, onClose }: LatencyHudProps) {
  return (
    <aside className="latency-hud" aria-label="Latency Telemetry HUD">
      <div className="latency-hud-header">
        <span className="latency-hud-title">
          <Activity size={14} /> Latency HUD
        </span>
        <div className="latency-hud-actions">
          <button type="button" className="hud-icon-btn" onClick={onReset} title="Reset metrics">
            <RotateCcw size={13} />
          </button>
          <button type="button" className="hud-icon-btn" onClick={onClose} title="Hide HUD (L)">
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="hud-grid">
        <div className="hud-stat">
          <span className="hud-label">Host RTT</span>
          <span className="hud-value cyan">{fmt(stats.rttMs)}</span>
        </div>
        <div className="hud-stat">
          <span className="hud-label">Points / sec</span>
          <span className="hud-value cyan">{stats.pointsPerSec}</span>
        </div>
        <div className="hud-stat">
          <span className="hud-label">E2E p50</span>
          <span className="hud-value accent">{fmt(stats.e2eP50)}</span>
        </div>
        <div className="hud-stat">
          <span className="hud-label">E2E p95</span>
          <span className="hud-value warn">{fmt(stats.e2eP95)}</span>
        </div>
        <div className="hud-stat">
          <span className="hud-label">Active Render</span>
          <span className="hud-value">{fmt(stats.activeRenderAvgMs, 2)}</span>
        </div>
        <div className="hud-stat">
          <span className="hud-label">Render p95</span>
          <span className="hud-value">{fmt(stats.activeRenderP95Ms, 2)}</span>
        </div>
        <div className="hud-stat">
          <span className="hud-label">Srv→Disp p50</span>
          <span className="hud-value">{fmt(stats.serverToDisplayP50)}</span>
        </div>
        <div className="hud-stat">
          <span className="hud-label">Canvas FPS</span>
          <span className="hud-value">{stats.fps}</span>
        </div>
      </div>

      <div className="hud-meta">
        <span>Samples: {stats.e2eSamples}</span>
        <span>Events: {stats.remoteEventCount}</span>
        <span className={stats.sequenceGaps > 0 ? 'hud-bad' : ''}>Gaps: {stats.sequenceGaps}</span>
        <span>Strokes: {strokeCount}</span>
        <span>Zoom: {Math.round(zoom * 100)}%</span>
        <span>Offset: {stats.clockOffsetMs.toFixed(0)}ms</span>
      </div>
      <div className="hud-footnote">
        Shortcut: <kbd>L</kbd> to toggle HUD. Active stroke uses dedicated 2D overlay (0 React
        renders/pt).
      </div>
    </aside>
  );
}
