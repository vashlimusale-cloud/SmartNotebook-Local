import { useEffect, useState } from 'react';
import { Check, Copy, RefreshCw, Smartphone, Trash2, Wifi, X } from 'lucide-react';
import type { PairingInfo } from '@smartnotebook/shared-protocol';
import { fetchPairingQr, type PairingApiResponse } from '../lib/hostClient';

interface PairingModalProps {
  livePairing: PairingInfo | null;
  onRegenerate: (selectedIp?: string) => void;
  onRevokeDevice: (deviceId: string) => void;
  onClose: () => void;
}

export function PairingModal({
  livePairing,
  onRegenerate,
  onRevokeDevice,
  onClose,
}: PairingModalProps) {
  const [data, setData] = useState<PairingApiResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [nowMs, setNowMs] = useState(Date.now());

  const loadQr = () => {
    fetchPairingQr()
      .then((res) => {
        setData(res);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load QR'));
  };

  useEffect(() => {
    loadQr();
  }, [livePairing?.token, livePairing?.selectedIp]);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const expiresInSec = data ? Math.max(0, Math.round((data.expiresAtMs - nowMs) / 1000)) : 0;
  const connectedPhones = livePairing?.connectedPhones ?? data?.connectedPhones ?? [];
  const trustedDevices = livePairing?.trustedDevices ?? data?.trustedDevices ?? [];
  const firewallCmd = data
    ? `New-NetFirewallRule -DisplayName "SmartNotebook Local Phase 0 (TCP ${data.port})" -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${data.port} -Profile Private`
    : '';

  const copyUrl = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Fallback ignored if clipboard blocked
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="pairing-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div>
            <h2>Pair Android Writing Pad</h2>
            <p className="modal-subtitle">
              Scan over local Wi-Fi or Windows Mobile Hotspot — no internet required.
            </p>
          </div>
          <button type="button" className="hud-icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {error && <div className="modal-error">{error}</div>}

        {data && (
          <div className="pairing-body">
            <div className="qr-frame">
              <img src={data.qrDataUrl} alt="SmartNotebook phone pairing QR code" />
              <div className="qr-countdown">
                One-time token expires in <strong>{expiresInSec}s</strong>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => onRegenerate(data.selectedIp)}
              >
                <RefreshCw size={14} /> Refresh QR Token
              </button>
            </div>

            <div className="pairing-details">
              <label className="field-label">
                <Wifi size={14} /> Active LAN Interface
                <select
                  className="field-select"
                  value={data.selectedIp}
                  onChange={(e) => onRegenerate(e.target.value)}
                >
                  {data.candidateIps.map((c) => (
                    <option key={c.address} value={c.address}>
                      {c.address} — {c.interfaceName}
                    </option>
                  ))}
                </select>
              </label>

              <div className="url-box">
                <span className="field-label">Phone Pairing URL</span>
                <div className="url-row">
                  <code className="url-code">{data.phoneUrl}</code>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={() => copyUrl(data.phoneUrl)}
                    title="Copy URL"
                  >
                    {copied ? <Check size={14} /> : <Copy size={14} />}
                  </button>
                </div>
              </div>

              <div className="connected-box">
                <span className="field-label">
                  <Smartphone size={14} /> Connected ({connectedPhones.length}) · Trusted (
                  {trustedDevices.length})
                </span>
                {trustedDevices.length === 0 && connectedPhones.length === 0 ? (
                  <p className="muted-sm">No phone connected yet. Scan the QR with Android Chrome.</p>
                ) : (
                  <ul className="device-list">
                    {trustedDevices.map((d) => (
                      <li key={d.deviceId} className="trusted-item">
                        <span>
                          <span className={`dot-status ${d.online ? 'online' : ''}`} />{' '}
                          {d.deviceLabel}{' '}
                          <span className="muted-sm">{d.online ? '(online)' : '(trusted)'}</span>
                        </span>
                        <button
                          type="button"
                          className="revoke-btn"
                          title="Forget / Revoke device"
                          onClick={() => onRevokeDevice(d.deviceId)}
                        >
                          <Trash2 size={13} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="firewall-tip">
                <span className="field-label">If phone cannot connect (Admin PowerShell):</span>
                <code className="fw-code">{firewallCmd}</code>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
