import { useState } from 'react';
import { Check, ShieldAlert, X } from 'lucide-react';
import type { PairingRequestInfo } from '@smartnotebook/shared-protocol';

interface PairingApprovalToastProps {
  requests: PairingRequestInfo[];
  onDecision: (requestId: string, approved: boolean, remember: boolean) => void;
}

export function PairingApprovalToast({ requests, onDecision }: PairingApprovalToastProps) {
  const [rememberMap, setRememberMap] = useState<Record<string, boolean>>({});
  if (requests.length === 0) return null;

  return (
    <div className="approval-stack" role="alertdialog" aria-label="Device pairing approval">
      {requests.map((req) => {
        const remember = rememberMap[req.requestId] ?? true;
        return (
          <div key={req.requestId} className="approval-card">
            <div className="approval-title">
              <ShieldAlert size={16} className="approval-icon" />
              <strong>Approve phone connection?</strong>
            </div>
            <p className="approval-detail">
              <strong>{req.deviceLabel}</strong> ({req.remoteIp}) scanned the QR code.
            </p>
            <label className="approval-remember">
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) =>
                  setRememberMap((prev) => ({ ...prev, [req.requestId]: e.target.checked }))
                }
              />
              Remember this device
            </label>
            <div className="approval-actions">
              <button
                type="button"
                className="btn-reject"
                onClick={() => onDecision(req.requestId, false, false)}
              >
                <X size={14} /> Reject
              </button>
              <button
                type="button"
                className="btn-approve"
                onClick={() => onDecision(req.requestId, true, remember)}
              >
                <Check size={14} /> Approve
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
