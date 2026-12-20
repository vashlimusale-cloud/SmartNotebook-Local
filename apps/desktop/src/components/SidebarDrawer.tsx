import {
  Activity,
  BookOpen,
  Cloud,
  FileUp,
  Search,
  Compass,
  Grid3X3,
  Layers,
  QrCode,
  Ruler,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  BackupStatusInfo,
  CanvasBackground,
  InkStyle,
  InstrumentId,
  InstrumentsState,
  NotebookStatusInfo,
  PairingInfo,
  SnappingSettings,
} from '@smartnotebook/shared-protocol';

interface SidebarDrawerProps {
  open: boolean;
  onClose: () => void;
  notebookStatus: NotebookStatusInfo | null;
  onOpenNotebooks: () => void;
  backupStatus: BackupStatusInfo | null;
  onOpenBackups: () => void;
  onOpenSearch: () => void;
  onOpenPdfImport: () => void;
  background: CanvasBackground;
  onBackgroundChange: (bg: CanvasBackground) => void;
  inkStyle: InkStyle;
  onInkStyleChange: (style: InkStyle) => void;
  layerCount: number;
  showLayers: boolean;
  onToggleLayers: () => void;
  showHud: boolean;
  onToggleHud: () => void;
  instruments: InstrumentsState;
  onToggleInstrument: (id: InstrumentId) => void;
  snapping: SnappingSettings;
  onSnappingChange: (next: SnappingSettings) => void;
  pairingInfo: PairingInfo | null;
  onOpenPairing: () => void;
  onRevokeDevice: (deviceId: string) => void;
}

export function SidebarDrawer({
  open,
  onClose,
  notebookStatus,
  onOpenNotebooks,
  backupStatus,
  onOpenBackups,
  onOpenSearch,
  onOpenPdfImport,
  background,
  onBackgroundChange,
  inkStyle,
  onInkStyleChange,
  layerCount,
  showLayers,
  onToggleLayers,
  showHud,
  onToggleHud,
  instruments,
  onToggleInstrument,
  snapping,
  onSnappingChange,
  pairingInfo,
  onOpenPairing,
  onRevokeDevice,
}: SidebarDrawerProps) {
  if (!open) return null;

  const trusted = pairingInfo?.trustedDevices ?? [];

  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="sidebar-drawer" onClick={(e) => e.stopPropagation()} aria-label="Menu">
        <div className="drawer-header">
          <div>
            <strong>SmartNotebook</strong>
            <span className="drawer-sub">Phase 6</span>
          </div>
          <button type="button" className="hud-icon-btn" onClick={onClose} aria-label="Close menu">
            <X size={18} />
          </button>
        </div>

        {/* Notebooks */}
        <section className="drawer-section">
          <div className="drawer-label">
            <BookOpen size={13} /> Notebook
          </div>
          <button
            type="button"
            className="drawer-action-btn"
            onClick={() => {
              onClose();
              onOpenNotebooks();
            }}
          >
            <span className="drawer-nb-name">
              {notebookStatus?.activeNotebook.cover?.icon ? `${notebookStatus.activeNotebook.cover.icon} ` : ''}
              {notebookStatus?.activeNotebook.title ?? 'Loading…'}
            </span>
            <span className="drawer-pill-tag">Library</span>
          </button>
          <div className="drawer-toggle-list" style={{ marginTop: 6 }}>
            <button
              type="button"
              className="drawer-action-btn"
              onClick={() => {
                onClose();
                onOpenSearch();
              }}
            >
              <span className="drawer-row-icon">
                <Search size={14} /> Global Search
              </span>
              <span className="drawer-pill-tag">Ctrl+K</span>
            </button>
            <button
              type="button"
              className="drawer-action-btn"
              onClick={() => {
                onClose();
                onOpenPdfImport();
              }}
            >
              <span className="drawer-row-icon">
                <FileUp size={14} /> Import PDF
              </span>
              <span className="drawer-pill-tag">Offline</span>
            </button>
          </div>
        </section>
        {/* Phase 5: Safe Backup, Retention & Optional Drive Sync */}
        <section className="drawer-section">
          <div className="drawer-label">
            <Cloud size={13} /> Backup &amp; Drive Sync
          </div>
          <button
            type="button"
            className="drawer-action-btn"
            onClick={() => {
              onClose();
              onOpenBackups();
            }}
          >
            <span className="drawer-nb-name">
              {backupStatus?.snapshots.length
                ? `${backupStatus.snapshots.length} Snapshot(s)`
                : 'Backups & Restore'}
            </span>
            <span className="drawer-pill-tag">
              {backupStatus?.restoring
                ? 'Restoring'
                : backupStatus?.state === 'failed'
                  ? `Failed (${backupStatus.failedCount})`
                  : backupStatus?.pendingCount
                    ? `Queue (${backupStatus.pendingCount})`
                    : backupStatus?.drive.connected
                      ? 'Synced'
                      : 'Local'}
            </span>
          </button>
        </section>


        {/* Paper & Ink */}
        <section className="drawer-section">
          <div className="drawer-label">
            <Grid3X3 size={13} /> Paper Background
          </div>
          <div className="drawer-seg">
            {(['plain', 'ruled', 'graph'] as CanvasBackground[]).map((bg) => (
              <button
                key={bg}
                type="button"
                className={background === bg ? 'active' : ''}
                onClick={() => onBackgroundChange(bg)}
              >
                {bg[0].toUpperCase() + bg.slice(1)}
              </button>
            ))}
          </div>

          <div className="drawer-label" style={{ marginTop: 10 }}>
            Ink Accuracy
          </div>
          <div className="drawer-seg">
            {(['crisp', 'smooth'] as InkStyle[]).map((mode) => (
              <button
                key={mode}
                type="button"
                className={inkStyle === mode ? 'active' : ''}
                onClick={() => onInkStyleChange(mode)}
              >
                {mode === 'crisp' ? 'Crisp' : 'Smooth'}
              </button>
            ))}
          </div>
        </section>

        {/* Phase 3: Precision Instruments & Snapping */}
        <section className="drawer-section">
          <div className="drawer-label">
            <Ruler size={13} /> Geometry Instruments
          </div>
          <div className="drawer-inst-grid">
            {(
              [
                ['ruler', 'Ruler'],
                ['protractor', 'Protractor'],
                ['compass', 'Compass'],
                ['setSquare45', '45° Square'],
                ['setSquare3060', '30-60° Sq'],
              ] as Array<[InstrumentId, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={`drawer-chip-btn ${instruments[id].visible ? 'active' : ''}`}
                onClick={() => onToggleInstrument(id)}
              >
                {id === 'compass' ? <Compass size={12} /> : <Ruler size={12} />} {label}
              </button>
            ))}
          </div>

          <div className="drawer-label" style={{ marginTop: 8 }}>
            <Sparkles size={13} /> Snapping & Smart Shapes
          </div>
          <div className="drawer-toggle-list">
            <button
              type="button"
              className={`drawer-action-btn ${snapping.gridSnap ? 'active' : ''}`}
              onClick={() => onSnappingChange({ ...snapping, gridSnap: !snapping.gridSnap })}
            >
              <span>Grid Snap ({snapping.gridStep}u)</span>
              <span className="drawer-pill-tag">{snapping.gridSnap ? 'ON' : 'OFF'}</span>
            </button>
            <button
              type="button"
              className={`drawer-action-btn ${snapping.angleSnap ? 'active' : ''}`}
              onClick={() => onSnappingChange({ ...snapping, angleSnap: !snapping.angleSnap })}
            >
              <span>Angle Snap ({snapping.angleStepDeg}°)</span>
              <span className="drawer-pill-tag">{snapping.angleSnap ? 'ON' : 'OFF'}</span>
            </button>
            <button
              type="button"
              className={`drawer-action-btn ${snapping.smartShapeSuggest ? 'active' : ''}`}
              onClick={() =>
                onSnappingChange({ ...snapping, smartShapeSuggest: !snapping.smartShapeSuggest })
              }
            >
              <span>Shape Suggestions</span>
              <span className="drawer-pill-tag">{snapping.smartShapeSuggest ? 'ON' : 'OFF'}</span>
            </button>
          </div>
        </section>

        {/* Workspace Panels */}
        <section className="drawer-section">
          <div className="drawer-label">Panels</div>
          <div className="drawer-toggle-list">
            <button
              type="button"
              className={`drawer-action-btn ${showLayers ? 'active' : ''}`}
              onClick={() => {
                onToggleLayers();
                onClose();
              }}
            >
              <span className="drawer-row-icon">
                <Layers size={14} /> Layers ({layerCount})
              </span>
              <span className="drawer-pill-tag">{showLayers ? 'Shown' : 'Hidden'}</span>
            </button>
            <button
              type="button"
              className={`drawer-action-btn ${showHud ? 'active' : ''}`}
              onClick={() => {
                onToggleHud();
                onClose();
              }}
            >
              <span className="drawer-row-icon">
                <Activity size={14} /> Latency HUD
              </span>
              <span className="drawer-pill-tag">{showHud ? 'Shown' : 'Hidden'}</span>
            </button>
          </div>
        </section>

        {/* Pairing & Trusted Devices */}
        <section className="drawer-section">
          <div className="drawer-label">
            <ShieldCheck size={13} /> Pairing & Trusted Devices
          </div>
          <button
            type="button"
            className="pill-btn primary"
            style={{ width: '100%', justifyContent: 'center', marginBottom: 10 }}
            onClick={() => {
              onClose();
              onOpenPairing();
            }}
          >
            <QrCode size={15} /> Pair New Phone (QR)
          </button>

          {trusted.length === 0 ? (
            <p className="muted-sm">No remembered devices yet. Approve a phone with “Remember”.</p>
          ) : (
            <ul className="trusted-list">
              {trusted.map((dev) => (
                <li key={dev.deviceId} className="trusted-item">
                  <div className="trusted-info">
                    <span className={`dot-status ${dev.online ? 'online' : ''}`} />
                    <div>
                      <div className="trusted-name">
                        <Smartphone size={12} /> {dev.deviceLabel}
                      </div>
                      <div className="trusted-meta">
                        {dev.online ? 'Connected now' : 'Offline · trusted'}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="revoke-btn"
                    title="Revoke / Forget device"
                    onClick={() => onRevokeDevice(dev.deviceId)}
                  >
                    <Trash2 size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
}
