import {
  createOperationId,
  parseServerMessage,
  PROTOCOL_VERSION,
  type ClientMessage,
  type PairingInfo,
  type ServerMessage,
} from '@smartnotebook/shared-protocol';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

export interface HostClientCallbacks {
  onConnectionChange: (state: ConnectionState) => void;
  onMessage: (msg: ServerMessage) => void;
  onClockSample: (rttMs: number, clockOffsetMs: number) => void;
}

const SESSION_KEY = 'smartnotebook.desktop.sessionToken';

function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function getHostHttpOrigin(): string {
  if (isTauriRuntime()) {
    return 'http://127.0.0.1:4321';
  }
  return window.location.origin;
}

export function getHostWsUrl(): string {
  if (isTauriRuntime()) {
    return 'ws://127.0.0.1:4321/ws';
  }
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws`;
}

export class DesktopHostClient {
  private ws: WebSocket | null = null;
  private closedByUser = false;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private sequence = 0;
  private sessionToken: string | undefined;
  private bestRttMs = Infinity;
  private clockOffsetMs = 0;
  private pendingPings = new Map<string, number>();

  constructor(private readonly callbacks: HostClientCallbacks) {
    try {
      this.sessionToken = sessionStorage.getItem(SESSION_KEY) ?? undefined;
    } catch {
      this.sessionToken = undefined;
    }
  }

  connect(): void {
    this.closedByUser = false;
    this.callbacks.onConnectionChange('connecting');

    const wsUrl = getHostWsUrl();
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener('open', () => {
      this.sendRaw({
        type: 'session:hello',
        protocolVersion: PROTOCOL_VERSION,
        role: 'desktop',
        deviceId: 'windows-laptop-host',
        deviceLabel: 'Windows Laptop Smartboard',
        sessionToken: this.sessionToken,
        clientTimeMs: Date.now(),
      });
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

      if (msg.type === 'session:welcome') {
        this.sessionToken = msg.sessionToken;
        this.sequence = msg.nextSequence;
        try {
          sessionStorage.setItem(SESSION_KEY, msg.sessionToken);
        } catch {
          // ignore
        }
        this.callbacks.onConnectionChange('connected');
        this.startPingLoop();
      } else if (msg.type === 'pong') {
        const sentAt = this.pendingPings.get(msg.pingId);
        if (sentAt !== undefined) {
          this.pendingPings.delete(msg.pingId);
          const now = Date.now();
          const rttMs = Math.max(0, now - sentAt);
          const sampleOffset = msg.serverTimeMs - (sentAt + now) / 2;
          if (rttMs <= this.bestRttMs * 1.15 || !Number.isFinite(this.bestRttMs)) {
            this.bestRttMs = Math.min(this.bestRttMs, rttMs);
            this.clockOffsetMs = sampleOffset;
          } else {
            this.clockOffsetMs = this.clockOffsetMs * 0.9 + sampleOffset * 0.1;
          }
          this.callbacks.onClockSample(rttMs, this.clockOffsetMs);
        }
        return;
      }

      this.callbacks.onMessage(msg);
    });

    ws.addEventListener('close', () => {
      this.stopPingLoop();
      this.callbacks.onConnectionChange('disconnected');
      if (!this.closedByUser) {
        this.reconnectTimer = window.setTimeout(() => this.connect(), 1500);
      }
    });

    ws.addEventListener('error', () => {
      ws.close();
    });
  }

  disconnect(): void {
    this.closedByUser = true;
    this.stopPingLoop();
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
  }

  getClockOffsetMs(): number {
    return this.clockOffsetMs;
  }

  nextOp(): { operationId: string; sequence: number; sentAtMs: number; clockOffsetMs: number } {
    const sequence = this.sequence;
    this.sequence += 1;
    return {
      operationId: createOperationId(),
      sequence,
      sentAtMs: Date.now(),
      clockOffsetMs: this.clockOffsetMs,
    };
  }

  sendRaw(msg: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  sendQueued(
    build: (env: {
      operationId: string;
      sequence: number;
      sentAtMs: number;
      clockOffsetMs: number;
    }) => ClientMessage,
  ): boolean {
    return this.sendRaw(build(this.nextOp()));
  }

  regeneratePairing(selectedIp?: string): void {
    this.sendRaw({ type: 'pairing:regenerate', selectedIp });
  }

  sendPairingDecision(requestId: string, approved: boolean, remember: boolean): void {
    this.sendRaw({ type: 'pairing:decision', requestId, approved, remember });
  }

  revokeDevice(deviceId: string): void {
    this.sendRaw({ type: 'pairing:revoke', deviceId });
  }

  createNotebook(title: string): void {
    this.sendRaw({ type: 'notebook:create', title });
  }

  openNotebook(notebookId: string): void {
    this.sendRaw({ type: 'notebook:open', notebookId });
  }

  renameNotebook(notebookId: string, title: string): void {
    this.sendRaw({ type: 'notebook:rename', notebookId, title });
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    const sendPing = () => {
      const pingId = Math.random().toString(36).slice(2, 10);
      this.pendingPings.set(pingId, Date.now());
      this.sendRaw({
        type: 'ping',
        pingId,
        clientTimeMs: Date.now(),
      });
    };
    sendPing();
    this.pingTimer = window.setInterval(sendPing, 2000);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      window.clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    this.pendingPings.clear();
  }
}

export interface PairingApiResponse extends PairingInfo {
  qrDataUrl: string;
}

export async function fetchPairingQr(): Promise<PairingApiResponse> {
  const res = await fetch(`${getHostHttpOrigin()}/api/pairing`, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`Failed to fetch pairing QR (${res.status})`);
  }
  return (await res.json()) as PairingApiResponse;
}

export interface UploadedAssetResponse {
  assetId: string;
  notebookId: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  url: string;
}

export async function uploadImageAsset(
  dataUrl: string,
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp',
): Promise<UploadedAssetResponse> {
  const res = await fetch(`${getHostHttpOrigin()}/api/assets/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dataUrl, mimeType }),
  });
  if (!res.ok) {
    throw new Error(`Image upload failed (${res.status})`);
  }
  return (await res.json()) as UploadedAssetResponse;
}
