import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';
import {
  createDefaultInstrumentsState,
  DEFAULT_SNAPPING_SETTINGS,
  NotebookDocument,
  OperationDeduplicator,
  parseClientMessage,
  PROTOCOL_VERSION,
  unpackPoints,
  type ClientMessage,
  type ClientRole,
  type InstrumentsState,
  type PairingInfo,
  type ServerMessage,
  type SnappingSettings,
} from '@smartnotebook/shared-protocol';
import { detectLanCandidates, isLoopbackAddress } from './network.js';
import { PairingManager, type PendingApproval } from './pairing.js';
import { BackupEngine } from './backupEngine.js';
import { NotebookStorage, type SupportedImageMime } from './storage.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DESKTOP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '..', '..');
const DESKTOP_DIST = process.env.SMARTNOTEBOOK_DESKTOP_DIST || path.join(DESKTOP_ROOT, 'dist');
const PHONE_DIST =
  process.env.SMARTNOTEBOOK_PHONE_DIST || path.join(REPO_ROOT, 'apps', 'phone', 'dist');
const DATA_DIR = process.env.SMARTNOTEBOOK_DATA_DIR || path.join(REPO_ROOT, '.smartnotebook-data');
const LEGACY_PHASE0_FILE = process.env.SMARTNOTEBOOK_DATA_DIR
  ? undefined
  : path.join(REPO_ROOT, '.smartnotebook-phase0', 'active-notebook.json');

const PORT = process.env.PORT !== undefined && process.env.PORT !== '' ? Number(process.env.PORT) : 4321;
let boundPort = PORT;
const cliHostIp = process.argv
  .find((arg) => arg.startsWith('--host-ip='))
  ?.slice('--host-ip='.length);
const ENV_HOST_IP = process.env.SMARTNOTEBOOK_HOST_IP || cliHostIp || undefined;
const PAIRING_TTL_MS = 120_000;

interface ConnectedClient {
  ws: WebSocket;
  sessionId: string;
  sessionToken: string;
  deviceId: string;
  role: ClientRole;
  deviceLabel: string;
  remembered: boolean;
  connectedAtMs: number;
  lastRttMs: number | null;
  lastSequence: number;
  pendingPings: Map<string, number>;
}

interface PendingSocketEntry {
  ws: WebSocket;
  request: PendingApproval;
}

import fs from 'node:fs';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const storage = new NotebookStorage(DATA_DIR, LEGACY_PHASE0_FILE);
const backupEngine = new BackupEngine(storage, {
  onStatusChange: (status) => {
    broadcastToDesktops({ type: 'backup:status', status });
  },
});
backupEngine.startScheduler(60_000);
const doc = new NotebookDocument();
const dedup = new OperationDeduplicator(20_000);
const pairing = new PairingManager(PAIRING_TTL_MS, Date.now(), storage);
const clients = new Map<string, ConnectedClient>();
const pendingSockets = new Map<string, PendingSocketEntry>();

let selectedIp = detectLanCandidates(ENV_HOST_IP)[0].address;
let lastPrintedToken = '';
const instrumentsState: InstrumentsState = createDefaultInstrumentsState();
let snappingSettings: SnappingSettings = { ...DEFAULT_SNAPPING_SETTINGS };

function initActiveNotebook(): void {
  const activeId = storage.getActiveNotebookId();
  const opened = storage.openNotebook(activeId, doc);
  if (opened) {
    console.log(
      `[storage] Active notebook "${opened.summary.title}" (${opened.summary.id}) — ${opened.summary.strokeCount} strokes, rev ${opened.summary.revision}${opened.recovered ? ' [RECOVERED FROM CRASH JOURNAL]' : ''}`,
    );
  }
}

function buildPairingInfo(): PairingInfo {
  const candidates = detectLanCandidates(ENV_HOST_IP);
  if (!candidates.some((c) => c.address === selectedIp)) {
    selectedIp = candidates.find((c) => c.preferred)?.address ?? candidates[0].address;
  }
  const active = pairing.getActiveToken();
  const phoneUrl = `http://${selectedIp}:${boundPort}/phone/?token=${encodeURIComponent(active.token)}`;
  const connectedPhones = Array.from(clients.values())
    .filter((c) => c.role === 'phone')
    .map((c) => ({
      sessionId: c.sessionId,
      deviceId: c.deviceId,
      deviceLabel: c.deviceLabel,
      connectedAtMs: c.connectedAtMs,
      rttMs: c.lastRttMs,
      remembered: c.remembered,
    }));

  const onlineDeviceIds = new Set(connectedPhones.map((p) => p.deviceId));
  const trustedDevices = pairing.listTrustedDevices('phone').map((d) => ({
    ...d,
    online: onlineDeviceIds.has(d.deviceId),
  }));

  return {
    token: active.token,
    expiresAtMs: active.expiresAtMs,
    selectedIp,
    candidateIps: candidates.map(({ interfaceName, address }) => ({
      interfaceName,
      address,
      preferred: address === selectedIp,
    })),
    port: PORT,
    phoneUrl,
    connectedPhones,
    trustedDevices,
    pendingRequests: pairing.listPendingApprovals(),
  };
}

function sendJson(ws: WebSocket, msg: ServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function broadcast(msg: ServerMessage, excludeSessionId?: string): void {
  const payload = JSON.stringify(msg);
  for (const client of clients.values()) {
    if (excludeSessionId && client.sessionId === excludeSessionId) continue;
    if (client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(payload);
    }
  }
}

function broadcastToDesktops(msg: ServerMessage): void {
  const payload = JSON.stringify(msg);
  for (const client of clients.values()) {
    if (client.role === 'desktop' && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(payload);
    }
  }
}

function broadcastPairingStatus(): void {
  broadcastToDesktops({ type: 'pairing:status', pairing: buildPairingInfo() });
}

function broadcastNotebookStatus(): void {
  broadcast({ type: 'notebook:status', notebook: storage.getStatusInfo() });
}

function sendError(
  ws: WebSocket,
  code: Extract<ServerMessage, { type: 'error' }>['code'],
  message: string,
  operationId?: string,
): void {
  sendJson(ws, { type: 'error', code, message, operationId });
}

function finalizeClientSession(params: {
  ws: WebSocket;
  role: ClientRole;
  sessionToken: string;
  deviceId: string;
  deviceLabel: string;
  remembered: boolean;
  remoteIp: string | undefined;
  attach: (client: ConnectedClient) => void;
}): void {
  const sessionId = `${params.role}-${params.sessionToken.slice(0, 8)}`;
  const old = clients.get(sessionId);
  if (old && old.ws !== params.ws) {
    old.ws.close(4000, 'Replaced by reconnect');
  }

  const now = Date.now();
  const client: ConnectedClient = {
    ws: params.ws,
    sessionId,
    sessionToken: params.sessionToken,
    deviceId: params.deviceId,
    role: params.role,
    deviceLabel: params.deviceLabel,
    remembered: params.remembered,
    connectedAtMs: now,
    lastRttMs: null,
    lastSequence: dedup.getNextSequence(sessionId),
    pendingPings: new Map(),
  };

  clients.set(sessionId, client);
  params.attach(client);

  storage.recordSessionConnect({
    sessionId,
    deviceId: params.deviceId,
    role: params.role,
    connectedAtMs: now,
    ip: params.remoteIp,
  });

  sendJson(params.ws, {
    type: 'session:welcome',
    protocolVersion: PROTOCOL_VERSION,
    sessionId,
    sessionToken: params.sessionToken,
    role: params.role,
    serverTimeMs: now,
    nextSequence: dedup.getNextSequence(sessionId),
    snapshot: doc.getSnapshot(),
    pairing: params.role === 'desktop' ? buildPairingInfo() : undefined,
    notebook: storage.getStatusInfo(),
    instruments: instrumentsState,
    snapping: snappingSettings,
  });

  if (params.role === 'phone') {
    console.log(
      `[ws] Phone connected: "${params.deviceLabel}" (${params.remoteIp})${params.remembered ? ' [remembered]' : ''}`,
    );
    broadcastPairingStatus();
  } else {
    console.log(`[ws] Desktop connected: "${params.deviceLabel}"`);
    sendJson(params.ws, { type: 'backup:status', status: backupEngine.getStatus() });
  }
}

function handleAuthenticatedMessage(client: ConnectedClient, msg: ClientMessage): void {
  const serverReceivedAtMs = Date.now();

  if (msg.type === 'ping') {
    sendJson(client.ws, {
      type: 'pong',
      pingId: msg.pingId,
      clientTimeMs: msg.clientTimeMs,
      serverTimeMs: serverReceivedAtMs,
    });
    return;
  }

  if (msg.type === 'pong') {
    const sent = client.pendingPings.get(msg.pingId);
    if (sent !== undefined) {
      client.pendingPings.delete(msg.pingId);
      client.lastRttMs = Math.max(0, serverReceivedAtMs - sent);
    }
    return;
  }

  // Ephemeral live remote cursor / aim pointer — NEVER persisted, NEVER acked!
  if (msg.type === 'cursor:move') {
    broadcast(
      {
        type: 'cursor:move',
        cursor: {
          sessionId: client.sessionId,
          deviceLabel: client.deviceLabel,
          x: msg.x,
          y: msg.y,
          tool: msg.tool,
          color: msg.color,
          size: msg.size,
        },
      },
      client.sessionId,
    );
    return;
  }

  if (msg.type === 'cursor:hide') {
    broadcast({ type: 'cursor:hide', sessionId: client.sessionId }, client.sessionId);
    return;
  }

  if (msg.type === 'viewport:update') {
    broadcast(
      {
        type: 'viewport:update',
        frame: {
          ...msg.frame,
          sessionId: client.sessionId,
          deviceLabel: client.deviceLabel,
        },
      },
      client.sessionId,
    );
    return;
  }

  if (msg.type === 'pairing:regenerate') {
    if (client.role !== 'desktop') {
      sendError(client.ws, 'FORBIDDEN', 'Only the desktop host can regenerate pairing tokens.');
      return;
    }
    if (msg.selectedIp) {
      const candidates = detectLanCandidates(ENV_HOST_IP);
      if (candidates.some((c) => c.address === msg.selectedIp)) {
        selectedIp = msg.selectedIp;
      }
    }
    pairing.regenerate();
    broadcastPairingStatus();
    return;
  }

  if (msg.type === 'pairing:decision') {
    if (client.role !== 'desktop') {
      sendError(client.ws, 'FORBIDDEN', 'Only the desktop host can approve pairing requests.');
      return;
    }
    const pending = pendingSockets.get(msg.requestId);
    const reqInfo = pairing.resolveApproval(msg.requestId);
    pendingSockets.delete(msg.requestId);
    if (!pending || !reqInfo) {
      broadcastPairingStatus();
      return;
    }
    if (!msg.approved) {
      sendError(
        pending.ws,
        'PAIRING_REJECTED',
        'Pairing request was rejected on the Windows laptop.',
      );
      pending.ws.close(4003, 'PAIRING_REJECTED');
      broadcastPairingStatus();
      return;
    }
    const sessionToken = pairing.issueSession(
      reqInfo.role,
      reqInfo.deviceId,
      reqInfo.deviceLabel,
      msg.remember,
    );
    finalizeClientSession({
      ws: pending.ws,
      role: reqInfo.role,
      sessionToken,
      deviceId: reqInfo.deviceId,
      deviceLabel: reqInfo.deviceLabel,
      remembered: msg.remember,
      remoteIp: reqInfo.remoteIp,
      attach: (attached) => {
        (pending.ws as WebSocket & { __snClient?: ConnectedClient }).__snClient = attached;
      },
    });
    broadcastPairingStatus();
    return;
  }

  if (msg.type === 'pairing:revoke') {
    if (client.role !== 'desktop') {
      sendError(client.ws, 'FORBIDDEN', 'Only the desktop host can revoke trusted devices.');
      return;
    }
    pairing.revokeDevice(msg.deviceId);
    // Disconnect any active phone session belonging to the revoked device immediately
    for (const [sid, c] of clients.entries()) {
      if (c.deviceId === msg.deviceId && c.role === 'phone') {
        sendError(c.ws, 'UNAUTHORIZED', 'This device was revoked on the Windows laptop.');
        c.ws.close(4003, 'DEVICE_REVOKED');
        clients.delete(sid);
        broadcast({ type: 'cursor:hide', sessionId: sid });
      }
    }
    broadcastPairingStatus();
    return;
  }

  // ---------- Notebook Management (Desktop Host Only) ----------
  if (msg.type === 'notebook:create') {
    if (client.role !== 'desktop') {
      sendError(client.ws, 'FORBIDDEN', 'Only the desktop host can create notebooks.');
      return;
    }
    storage.compactNotebook(doc);
    const created = storage.createNotebook(msg.title, undefined, true);
    storage.openNotebook(created.id, doc);
    broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: Date.now() });
    broadcastNotebookStatus();
    return;
  }

  if (msg.type === 'notebook:open') {
    const targetNb = storage.getNotebookSummary(msg.notebookId);
    if (!targetNb) {
      sendError(client.ws, 'NOTEBOOK_NOT_FOUND', 'Notebook could not be found.');
      return;
    }
    if (client.role !== 'desktop' && targetNb.deletedAtMs) {
      sendError(client.ws, 'FORBIDDEN', 'Cannot open a trashed notebook from a paired phone.');
      return;
    }
    storage.compactNotebook(doc);
    const opened = storage.openNotebook(msg.notebookId, doc);
    if (!opened) {
      sendError(client.ws, 'NOTEBOOK_NOT_FOUND', 'Notebook could not be found.');
      return;
    }
    broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: Date.now() });
    broadcastNotebookStatus();
    return;
  }

  if (msg.type === 'notebook:rename') {
    if (client.role !== 'desktop') {
      sendError(client.ws, 'FORBIDDEN', 'Only the desktop host can rename notebooks.');
      return;
    }
    const updated = storage.renameNotebook(msg.notebookId, msg.title);
    if (!updated) {
      sendError(client.ws, 'NOTEBOOK_NOT_FOUND', 'Notebook could not be found.');
      return;
    }
    broadcastNotebookStatus();
    return;
  }

  if (msg.type === 'session:hello') {
    return;
  }

  if (msg.type === 'layer:set-active') {
    doc.setActiveLayer(msg.layerId);
    broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: Date.now() });
    return;
  }

  if (msg.type === 'instrument:update') {
    instrumentsState[msg.instrumentId] = msg.state;
    broadcast({ type: 'instruments:sync', instruments: instrumentsState }, client.sessionId);
    return;
  }

  if (msg.type === 'frame:focus') {
    doc.setFocusState(msg.frameId, msg.focusMaskEnabled);
    broadcast({
      type: 'frame:focus',
      frameId: doc.getActiveFrameId(),
      focusMaskEnabled: doc.isFocusMaskEnabled(),
    });
    return;
  }

    if (msg.type === 'snapping:update') {
    snappingSettings = msg.settings;
    broadcast({ type: 'snapping:sync', settings: snappingSettings }, client.sessionId);
    return;
  }

  if (msg.type === 'backup:status') {
    if (client.role !== 'desktop') {
      sendError(client.ws, 'FORBIDDEN', 'Only desktop host can inspect backups.');
      return;
    }
    sendJson(client.ws, { type: 'backup:status', status: backupEngine.getStatus() });
    return;
  }

  // ---------- Operation Dedup + Sequence Tracking ----------
  const dedupCheck = dedup.checkAndRecord(client.sessionId, msg.operationId, msg.sequence);
  client.lastSequence = Math.max(client.lastSequence, msg.sequence);
  if (dedupCheck.isDuplicate) {
    sendJson(client.ws, {
      type: 'ack',
      operationId: msg.operationId,
      sequence: msg.sequence,
      status: 'duplicate',
      revision: doc.revision,
      serverTimeMs: Date.now(),
    });
    return;
  }

  if (dedupCheck.hasSequenceGap) {
    console.warn(
      `[seq] Gap on ${client.role}:${client.deviceLabel} expected=${dedupCheck.expectedSequence} got=${dedupCheck.receivedSequence}`,
    );
  }

  const baseMeta = {
    authorSessionId: client.sessionId,
    authorRole: client.role,
    serverReceivedAtMs,
  };

  switch (msg.type) {
    case 'stroke:start': {
      doc.startStroke({
        strokeId: msg.strokeId,
        tool: msg.tool,
        style: msg.style,
        color: msg.color,
        size: msg.size,
        opacity: msg.opacity,
        point: msg.point,
        authorRole: client.role,
        authorSessionId: client.sessionId,
        createdAtMs: serverReceivedAtMs,
      });
      const serverSentAtMs = Date.now();
      broadcast(
        {
          ...msg,
          ...baseMeta,
          revision: doc.revision,
          serverSentAtMs,
        },
        client.sessionId,
      );
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: serverSentAtMs,
      });
      return;
    }

    case 'stroke:append': {
      const appendPoints = msg.pts ? unpackPoints(msg.pts) : (msg.points ?? []);
      const updated = doc.appendStroke(msg.strokeId, appendPoints);
      if (!updated) {
        sendJson(client.ws, {
          type: 'ack',
          operationId: msg.operationId,
          sequence: msg.sequence,
          status: 'rejected',
          revision: doc.revision,
          serverTimeMs: Date.now(),
          reason: 'STROKE_NOT_FOUND',
        });
        return;
      }
      const serverSentAtMs = Date.now();
      broadcast(
        {
          ...msg,
          ...baseMeta,
          revision: doc.revision,
          serverSentAtMs,
        },
        client.sessionId,
      );
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: serverSentAtMs,
      });
      return;
    }

    case 'stroke:commit': {
      const finalPoints = msg.pts ? unpackPoints(msg.pts) : msg.points;
      const committed = doc.commitStroke(msg.strokeId, finalPoints);
      if (!committed) {
        sendJson(client.ws, {
          type: 'ack',
          operationId: msg.operationId,
          sequence: msg.sequence,
          status: 'rejected',
          revision: doc.revision,
          serverTimeMs: Date.now(),
          reason: 'STROKE_NOT_FOUND',
        });
        return;
      }
      // DURABILITY GUARANTEE: fsync committed stroke to journal.jsonl BEFORE ack!
      storage.clearRecoveredFlag();
      storage.recordDurableOp(doc, {
        kind: 'commit-stroke',
        revision: doc.revision,
        ts: Date.now(),
        stroke: committed,
      });
      const serverSentAtMs = Date.now();
      broadcast(
        {
          ...msg,
          ...baseMeta,
          revision: doc.revision,
          serverSentAtMs,
        },
        client.sessionId,
      );
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: serverSentAtMs,
      });
      broadcastNotebookStatus();
      return;
    }

    case 'object:erase': {
      doc.eraseObjects(msg.strokeIds, msg.shapeIds ?? []);
      storage.recordDurableOp(doc, {
        kind: 'erase-strokes',
        revision: doc.revision,
        ts: Date.now(),
        strokeIds: msg.strokeIds,
        shapeIds: msg.shapeIds,
      });
      const serverSentAtMs = Date.now();
      broadcast(
        {
          ...msg,
          ...baseMeta,
          revision: doc.revision,
          serverSentAtMs,
        },
        client.sessionId,
      );
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: serverSentAtMs,
      });
      broadcastNotebookStatus();
      return;
    }

    case 'object:erase-area': {
      const result = doc.eraseArea(msg.cx, msg.cy, msg.radius);
      const changed =
        result.removedStrokeIds.length > 0 || result.removedShapeIds.length > 0;
      if (changed) {
        storage.recordDurableOp(doc, {
          kind: 'erase-area',
          revision: doc.revision,
          ts: Date.now(),
          removedStrokeIds: result.removedStrokeIds,
          removedShapeIds: result.removedShapeIds,
          addedStrokes: result.addedStrokes,
        });
      }
      const serverSentAtMs = Date.now();
      if (changed) {
        broadcast({
          type: 'object:erase-area-applied',
          operationId: msg.operationId,
          sequence: msg.sequence,
          sentAtMs: msg.sentAtMs,
          clockOffsetMs: msg.clockOffsetMs,
          removedStrokeIds: result.removedStrokeIds,
          removedShapeIds: result.removedShapeIds,
          addedStrokes: result.addedStrokes,
          ...baseMeta,
          revision: doc.revision,
          serverSentAtMs,
        });
        broadcastNotebookStatus();
      }
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: serverSentAtMs,
      });
      return;
    }

    case 'object:transform': {
      const changed = doc.transformObjects(msg.ids, msg.transform);
      if (changed) {
        storage.recordDurableOp(doc, {
          kind: 'snapshot',
          revision: doc.revision,
          ts: Date.now(),
          state: doc.serialize(),
        });
        broadcast({
          type: 'history:sync',
          snapshot: doc.getSnapshot(),
          serverTimeMs: Date.now(),
        });
        broadcastNotebookStatus();
      }
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      return;
    }

    case 'object:delete': {
      const changed = doc.deleteObjects(msg.ids);
      if (changed) {
        storage.recordDurableOp(doc, {
          kind: 'snapshot',
          revision: doc.revision,
          ts: Date.now(),
          state: doc.serialize(),
        });
        broadcast({
          type: 'history:sync',
          snapshot: doc.getSnapshot(),
          serverTimeMs: Date.now(),
        });
        broadcastNotebookStatus();
      }
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      return;
    }

    case 'object:duplicate': {
      const newIds = doc.duplicateObjects(msg.ids, msg.offsetX, msg.offsetY);
      const now = Date.now();
      if (newIds.length > 0) {
        storage.recordDurableOp(doc, {
          kind: 'snapshot',
          revision: doc.revision,
          ts: now,
          state: doc.serialize(),
        });
        broadcast({
          type: 'object:duplicate-applied',
          operationId: msg.operationId,
          newIds,
          snapshot: doc.getSnapshot(),
          serverTimeMs: now,
        });
        broadcastNotebookStatus();
      }
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: now,
      });
      return;
    }

    case 'text:upsert': {
      doc.upsertText(msg.text);
      const now = Date.now();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: now,
        state: doc.serialize(),
      });
      broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: now,
      });
      broadcastNotebookStatus();
      return;
    }

    case 'image:add': {
      doc.addImage(msg.image);
      const now = Date.now();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: now,
        state: doc.serialize(),
      });
      broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: now,
      });
      broadcastNotebookStatus();
      return;
    }

    case 'shape:upsert': {
      doc.upsertShape(msg.shape);
      const now = Date.now();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: now,
        state: doc.serialize(),
      });
      broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: now,
      });
      broadcastNotebookStatus();
      return;
    }

    case 'shape:convert-stroke': {
      const converted = doc.convertStrokeToShape(msg.strokeId, msg.shape);
      const now = Date.now();
      if (converted) {
        storage.recordDurableOp(doc, {
          kind: 'snapshot',
          revision: doc.revision,
          ts: now,
          state: doc.serialize(),
        });
        broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
        broadcastNotebookStatus();
      }
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: converted ? 'applied' : 'rejected',
        revision: doc.revision,
        serverTimeMs: now,
        reason: converted ? undefined : 'STROKE_NOT_FOUND',
      });
      return;
    }

    case 'frame:upsert': {
      doc.upsertFrame(msg.frame);
      const now = Date.now();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: now,
        state: doc.serialize(),
      });
      broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
      broadcastNotebookStatus();
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: now,
      });
      return;
    }

    case 'frame:reorder': {
      doc.reorderFrames(msg.orderedIds);
      const now = Date.now();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: now,
        state: doc.serialize(),
      });
      broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: now,
      });
      return;
    }

    case 'frame:duplicate': {
      const dup = doc.duplicateFrame(msg.frameId, msg.offsetX, msg.offsetY);
      const now = Date.now();
      if (dup) {
        storage.recordDurableOp(doc, {
          kind: 'snapshot',
          revision: doc.revision,
          ts: now,
          state: doc.serialize(),
        });
        broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
        broadcastNotebookStatus();
      }
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: dup ? 'applied' : 'rejected',
        revision: doc.revision,
        serverTimeMs: now,
      });
      return;
    }

    case 'frame:delete': {
      const removed = doc.deleteFrame(msg.frameId);
      const now = Date.now();
      if (removed) {
        storage.recordDurableOp(doc, {
          kind: 'snapshot',
          revision: doc.revision,
          ts: now,
          state: doc.serialize(),
        });
        broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
        broadcastNotebookStatus();
      }
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: removed ? 'applied' : 'rejected',
        revision: doc.revision,
        serverTimeMs: now,
      });
      return;
    }

        case 'layer:create': {
      doc.createLayer(msg.name);
      const now = Date.now();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: now,
        state: doc.serialize(),
      });
      broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: now,
      });
      return;
    }

    case 'layer:update': {
      doc.updateLayer(msg.layerId, {
        name: msg.name,
        visible: msg.visible,
        locked: msg.locked,
      });
      const now = Date.now();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: now,
        state: doc.serialize(),
      });
      broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: now,
      });
      return;
    }

    case 'layer:reorder': {
      doc.reorderLayers(msg.orderedIds);
      const now = Date.now();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: now,
        state: doc.serialize(),
      });
      broadcast({ type: 'history:sync', snapshot: doc.getSnapshot(), serverTimeMs: now });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: now,
      });
      return;
    }

    case 'history:undo': {
      doc.undo();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: Date.now(),
        state: doc.serialize(),
      });
      const serverSentAtMs = Date.now();
      broadcast({
        type: 'history:sync',
        snapshot: doc.getSnapshot(),
        serverTimeMs: serverSentAtMs,
      });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: serverSentAtMs,
      });
      broadcastNotebookStatus();
      return;
    }

    case 'history:redo': {
      doc.redo();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: Date.now(),
        state: doc.serialize(),
      });
      const serverSentAtMs = Date.now();
      broadcast({
        type: 'history:sync',
        snapshot: doc.getSnapshot(),
        serverTimeMs: serverSentAtMs,
      });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: serverSentAtMs,
      });
      broadcastNotebookStatus();
      return;
    }

    case 'canvas:background': {
      doc.setBackground(msg.background);
      storage.recordDurableOp(doc, {
        kind: 'set-background',
        revision: doc.revision,
        ts: Date.now(),
        background: msg.background,
      });
      const serverSentAtMs = Date.now();
      broadcast(
        {
          ...msg,
          ...baseMeta,
          revision: doc.revision,
          serverSentAtMs,
        },
        client.sessionId,
      );
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: serverSentAtMs,
      });
      broadcastNotebookStatus();
      return;
    }

    case 'backup:create': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can create backups.', msg.operationId);
        return;
      }
      try {
        const snap = backupEngine.createSnapshot({
          notebookId: msg.notebookId,
          activeDoc: doc,
          reason: msg.reason,
          uploadImmediately: msg.uploadImmediately,
        });
        if (msg.uploadImmediately) {
          void backupEngine.processQueueTick({ forceAll: true, snapshotId: snap.snapshotId });
        }
        sendJson(client.ws, {
          type: 'ack',
          operationId: msg.operationId,
          sequence: msg.sequence,
          status: 'applied',
          revision: doc.revision,
          serverTimeMs: Date.now(),
        });
      } catch (err) {
        sendError(
          client.ws,
          'INTERNAL_ERROR',
          err instanceof Error ? err.message : 'Backup snapshot creation failed.',
          msg.operationId,
        );
      }
      return;
    }

    case 'backup:restore': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can restore backups.', msg.operationId);
        return;
      }
      const result = backupEngine.restoreSnapshot({
        snapshotId: msg.snapshotId,
        mode: msg.mode,
        includeAssets: msg.includeAssets,
        activeDoc: doc,
      });
      sendJson(client.ws, {
        type: 'backup:restore-result',
        ok: result.ok,
        snapshotId: result.snapshotId,
        mode: result.mode,
        preRestoreSnapshotId: result.preRestoreSnapshotId,
        restoredNotebookId: result.restoredNotebookId,
        error: result.error,
      });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: result.ok ? 'applied' : 'rejected',
        revision: doc.revision,
        serverTimeMs: Date.now(),
        reason: result.error ?? undefined,
      });
      if (result.ok) {
        broadcastNotebookStatus();
        if (result.mode === 'full' && result.restoredNotebookId === storage.getActiveNotebookId()) {
          broadcast({
            type: 'history:sync',
            snapshot: doc.getSnapshot(),
            serverTimeMs: Date.now(),
          });
        }
      }
      return;
    }

    case 'backup:prune': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can prune backups.', msg.operationId);
        return;
      }
      backupEngine.pruneSnapshots(msg.notebookId);
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      return;
    }

    case 'backup:policy-update': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can update backup policy.', msg.operationId);
        return;
      }
      backupEngine.updatePolicy({
        retention: msg.retention,
        delayHours: msg.delayHours,
        autoBackupEnabled: msg.autoBackupEnabled,
        folderName: msg.folderName,
      });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      return;
    }

    case 'backup:drive-sync-now': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can sync backups.', msg.operationId);
        return;
      }
      void backupEngine.processQueueTick({ forceAll: true, snapshotId: msg.snapshotId });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      return;
    }

    case 'backup:drive-disconnect': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can disconnect Drive.', msg.operationId);
        return;
      }
      backupEngine.disconnectDrive();
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      return;
    }

    case 'notebook:update-meta': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can update notebook metadata.', msg.operationId);
        return;
      }
      const updated = storage.updateNotebookMeta(msg.notebookId, {
        title: msg.title,
        folderId: msg.folderId,
        tags: msg.tags,
        isFavorite: msg.isFavorite,
        cover: msg.cover,
      });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: updated ? 'applied' : 'rejected',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      if (updated) broadcastNotebookStatus();
      return;
    }

    case 'notebook:archive': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can archive notebooks.', msg.operationId);
        return;
      }
      const updated = storage.setNotebookArchived(msg.notebookId, msg.archived);
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: updated ? 'applied' : 'rejected',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      if (updated) broadcastNotebookStatus();
      return;
    }

    case 'notebook:trash': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can trash notebooks.', msg.operationId);
        return;
      }
      const res = storage.setNotebookTrashed(msg.notebookId, msg.trashed, doc);
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: res.summary ? 'applied' : 'rejected',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      if (res.summary) {
        broadcastNotebookStatus();
        if (res.switchedActiveTo) {
          broadcast({
            type: 'history:sync',
            snapshot: doc.getSnapshot(),
            serverTimeMs: Date.now(),
          });
        }
      }
      return;
    }

    case 'notebook:delete-permanent': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can permanently delete notebooks.', msg.operationId);
        return;
      }
      try {
        // Automatic Phase 5 safety snapshot BEFORE permanent deletion
        backupEngine.createSnapshot({
          notebookId: msg.notebookId,
          reason: 'pre-restore',
          enqueueForDrive: false,
        });
      } catch {
        // Continue if package already missing
      }
      const del = storage.permanentlyDeleteNotebook(msg.notebookId);
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: del.deleted ? 'applied' : 'rejected',
        revision: doc.revision,
        serverTimeMs: Date.now(),
        reason: del.error,
      });
      if (del.deleted) broadcastNotebookStatus();
      return;
    }

    case 'folder:create': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can create folders.', msg.operationId);
        return;
      }
      storage.createFolder(msg.name, msg.color, msg.icon);
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      broadcastNotebookStatus();
      return;
    }

    case 'folder:delete': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can delete folders.', msg.operationId);
        return;
      }
      const ok = storage.deleteFolder(msg.folderId);
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: ok ? 'applied' : 'rejected',
        revision: doc.revision,
        serverTimeMs: Date.now(),
      });
      if (ok) broadcastNotebookStatus();
      return;
    }

    case 'pdf:import-pages': {
      if (client.role !== 'desktop') {
        sendError(client.ws, 'FORBIDDEN', 'Only desktop host can import PDF pages.', msg.operationId);
        return;
      }
      const activeNbId = storage.getActiveNotebookId();
      doc.importPdfPages(msg.pdfName, activeNbId, msg.pages);
      const now = Date.now();
      storage.recordDurableOp(doc, {
        kind: 'snapshot',
        revision: doc.revision,
        ts: now,
        state: doc.serialize(),
      });
      storage.reindexNotebookSearch(activeNbId, doc);
      broadcast({
        type: 'history:sync',
        snapshot: doc.getSnapshot(),
        serverTimeMs: now,
      });
      sendJson(client.ws, {
        type: 'ack',
        operationId: msg.operationId,
        sequence: msg.sequence,
        status: 'applied',
        revision: doc.revision,
        serverTimeMs: now,
      });
      broadcastNotebookStatus();
      return;
    }
  }
}

function serveStaticFile(
  res: http.ServerResponse,
  baseDir: string,
  relativePath: string,
  fallbackIndex = true,
): boolean {
  const safePath = path.normalize(relativePath).replace(/^(\.\.(\/|\\|$))+/, '');
  let target = path.join(baseDir, safePath);

  if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
    target = path.join(target, 'index.html');
  }

  if (!target.startsWith(baseDir)) {
    res.writeHead(403);
    res.end('Forbidden');
    return true;
  }

  if (!fs.existsSync(target)) {
    if (fallbackIndex && !path.extname(safePath)) {
      target = path.join(baseDir, 'index.html');
      if (!fs.existsSync(target)) return false;
    } else {
      return false;
    }
  }

  const ext = path.extname(target).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300',
  });
  fs.createReadStream(target).pipe(res);
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
    const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const pathname = reqUrl.pathname;

    if (pathname === '/api/health' || pathname === '/health') {
      const nb = storage.getStatusInfo();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          version: '1.0.0',
          phase: 7,
          schemaVersion: doc.schemaVersion,
          protocolVersion: PROTOCOL_VERSION,
          revision: doc.revision,
          committedStrokes: doc.getCommittedCount(),
          textCount: doc.getTexts().length,
          imageCount: doc.getImages().length,
          shapeCount: doc.getShapes().length,
          frameCount: doc.getFrames().length,
          layerCount: doc.getLayers().length,
          activeNotebookId: nb.activeNotebook.id,
          activeNotebook: nb.activeNotebook.title,
          saveStatus: nb.saveStatus,
          recoveredFromCrash: nb.recoveredFromCrash,
          connectedClients: clients.size,
          dedupTrackedIds: dedup.getTrackedIdCount(),
          uptimeSec: Math.round(process.uptime()),
          selectedIp,
          port: boundPort,
        }),
      );
      return;
    }

    if (pathname === '/api/internal/shutdown' && req.method === 'POST') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Loopback only' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, shuttingDown: true }));
      setImmediate(() => gracefulShutdown('http-internal-shutdown', 0));
      return;
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204, { 'Cache-Control': 'public, max-age=86400' });
      res.end();
      return;
    }

    if (pathname === '/api/assets/upload' && req.method === 'POST') {
      const tokenHeader = req.headers['x-session-token'];
      const authHeader = req.headers.authorization;
      const bearerToken =
        typeof tokenHeader === 'string'
          ? tokenHeader
          : typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
            ? authHeader.slice(7).trim()
            : undefined;
      const authorizedPhone = bearerToken
        ? pairing.validateSessionToken(bearerToken, 'phone')
        : null;
      if (!isLoopbackAddress(req.socket.remoteAddress) && !authorizedPhone) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: 'Asset upload requires the desktop host or a paired phone session token.',
          }),
        );
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      const MAX_BYTES = 15 * 1024 * 1024;
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buf.length;
        if (total > MAX_BYTES) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Image exceeds 15 MB limit.' }));
          return;
        }
        chunks.push(buf);
      }
      let body: { dataUrl?: string; mimeType?: string };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          dataUrl?: string;
          mimeType?: string;
        };
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON body. Expected { dataUrl, mimeType }.' }));
        return;
      }
      if (!body || typeof body !== 'object') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON body. Expected { dataUrl, mimeType }.' }));
        return;
      }
      const mime = body.mimeType as SupportedImageMime | undefined;
      if (
        !body.dataUrl ||
        !mime ||
        (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp')
      ) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Only image/png, image/jpeg, and image/webp are supported.' }));
        return;
      }
      const base64Part = body.dataUrl.includes(',') ? body.dataUrl.split(',')[1] : body.dataUrl;
      const bytes = Buffer.from(base64Part, 'base64');
      const notebookId = storage.getActiveNotebookId();
      const saved = storage.saveImageAsset(notebookId, bytes, mime);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          assetId: saved.assetId,
          notebookId,
          mimeType: saved.mimeType,
          url: `/api/assets/${notebookId}/${saved.assetId}`,
        }),
      );
      return;
    }

    if (pathname.startsWith('/api/assets/') && req.method === 'GET') {
      const parts = pathname.slice('/api/assets/'.length).split('/');
      if (parts.length !== 2) {
        res.writeHead(404);
        res.end('Asset not found');
        return;
      }
      const found = storage.resolveImageAsset(parts[0], parts[1]);
      if (!found) {
        res.writeHead(404);
        res.end('Asset not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': found.mimeType,
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
      fs.createReadStream(found.filePath).pipe(res);
      return;
    }

    if (pathname === '/api/search' && req.method === 'GET') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Search endpoint is restricted to localhost.' }));
        return;
      }
      const q = reqUrl.searchParams.get('q') ?? '';
      const includeArchived = reqUrl.searchParams.get('includeArchived') === '1';
      // Ensure active in-memory notebook frames/texts are fresh in search index
      storage.reindexNotebookSearch(storage.getActiveNotebookId(), doc);
      const hits = storage.searchAll(q, { includeArchived });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, hits }));
      return;
    }

    if (pathname.startsWith('/api/notebooks/') && pathname.endsWith('/cover') && req.method === 'POST') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Cover upload is restricted to localhost.' }));
        return;
      }
      const nbId = pathname.slice('/api/notebooks/'.length, -'/cover'.length);
      const nb = storage.getNotebookSummary(nbId);
      if (!nb) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Notebook not found.' }));
        return;
      }
      const rawMime = (req.headers['content-type'] ?? 'image/png').split(';')[0].trim().toLowerCase();
      if (rawMime !== 'image/png' && rawMime !== 'image/jpeg' && rawMime !== 'image/webp') {
        res.writeHead(415, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unsupported cover image type. Use PNG, JPEG, or WebP.' }));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 8 * 1024 * 1024) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Cover image exceeds 8 MB limit.' }));
          return;
        }
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const saved = storage.saveImageAsset(nbId, Buffer.concat(chunks), rawMime as SupportedImageMime);
      const url = `/api/assets/${nbId}/${saved.assetId}`;
      // Stage asset only — client persists customCoverAssetUrl on Save Changes via notebook:update-meta
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, assetId: saved.assetId, url }));
      return;
    }

    if (pathname === '/api/backup/status' && req.method === 'GET') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Backup endpoint is restricted to localhost.' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(backupEngine.getStatus()));
      return;
    }

    if (pathname === '/api/backup/drive/configure' && req.method === 'POST') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Drive configuration is restricted to localhost.' }));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of req) {
        total += chunk.length;
        if (total > 64 * 1024) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Payload too large.' }));
          return;
        }
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        clientId?: string;
        clientSecret?: string;
        refreshToken?: string;
        accountEmail?: string;
      };
      if (!body.clientId?.trim() || !body.refreshToken?.trim()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'clientId and refreshToken are required.' }));
        return;
      }
      const status = backupEngine.configureDrive({
        clientId: body.clientId.trim(),
        clientSecret: body.clientSecret?.trim() || undefined,
        refreshToken: body.refreshToken.trim(),
        accountEmail: body.accountEmail?.trim() || null,
      });
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, status }));
      return;
    }

    if (pathname === '/api/backup/drive/remote-list' && req.method === 'GET') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Drive backup listing is restricted to localhost.' }));
        return;
      }
      try {
        const items = await backupEngine.listRemoteDriveBackups();
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: true, items }));
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'Drive unavailable' }));
      }
      return;
    }

    if (pathname === '/api/backup/drive/restore' && req.method === 'POST') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Drive restore is restricted to localhost.' }));
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        driveFileId?: string;
        mode?: 'full' | 'selective';
        includeAssets?: boolean;
      };
      if (!body.driveFileId?.trim()) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'driveFileId is required.' }));
        return;
      }
      try {
        const result = await backupEngine.restoreFromDrive({
          driveFileId: body.driveFileId.trim(),
          mode: body.mode === 'selective' ? 'selective' : 'full',
          includeAssets: body.includeAssets ?? true,
          activeDoc: doc,
        });
        if (result.ok) {
          broadcastNotebookStatus();
          if (result.mode === 'full' && result.restoredNotebookId === storage.getActiveNotebookId()) {
            broadcast({
              type: 'history:sync',
              snapshot: doc.getSnapshot(),
              serverTimeMs: Date.now(),
            });
          }
        }
        res.writeHead(result.ok ? 200 : 400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify(result));
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : 'Drive restore failed' }));
      }
      return;
    }

    if (pathname === '/api/pairing') {
      if (!isLoopbackAddress(req.socket.remoteAddress)) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Pairing endpoint is restricted to localhost.' }));
        return;
      }
      const info = buildPairingInfo();
      const qrDataUrl = await QRCode.toDataURL(info.phoneUrl, {
        width: 300,
        margin: 2,
        errorCorrectionLevel: 'M',
      });
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify({ ...info, qrDataUrl }));
      return;
    }

    if (pathname === '/phone') {
      res.writeHead(302, { Location: `/phone/${reqUrl.search}` });
      res.end();
      return;
    }

    if (pathname.startsWith('/phone/')) {
      const subPath = pathname.slice('/phone/'.length) || 'index.html';
      if (serveStaticFile(res, PHONE_DIST, subPath, true)) return;
      res.writeHead(404);
      res.end('Phone app build not found. Run `pnpm build`.');
      return;
    }

    const subPath = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (serveStaticFile(res, DESKTOP_DIST, subPath, true)) return;

    res.writeHead(404);
    res.end('Desktop app build not found. Run `pnpm build`.');
  } catch (err) {
    console.error('[http] Request error:', err);
    res.writeHead(500);
    res.end('Internal server error');
  }
});

// Disable Nagle's algorithm immediately on all incoming TCP sockets
server.on('connection', (socket) => {
  socket.setNoDelay(true);
});

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 2 * 1024 * 1024,
  perMessageDeflate: false,
});

wss.on('connection', (ws, req) => {
  req.socket.setNoDelay(true);
  const remoteIp = req.socket.remoteAddress ?? 'unknown';
  const taggedWs = ws as WebSocket & { __snClient?: ConnectedClient };
  let activePendingReqId: string | null = null;

  const authTimer = setTimeout(() => {
    if (!taggedWs.__snClient && !activePendingReqId && ws.readyState === WebSocket.OPEN) {
      sendError(ws, 'UNAUTHORIZED', 'Authentication timeout.');
      ws.close(4001, 'Auth timeout');
    }
  }, 10_000);

  ws.on('message', (data) => {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(data.toString());
    } catch {
      sendError(ws, 'INVALID_MESSAGE', 'Malformed JSON payload.');
      return;
    }

    const msg = parseClientMessage(parsedJson);
    if (!msg) {
      sendError(ws, 'INVALID_MESSAGE', 'Message failed protocol Zod validation.');
      return;
    }

    const activeClient = taggedWs.__snClient;
    if (!activeClient) {
      if (activePendingReqId) {
        sendError(ws, 'UNAUTHORIZED', 'Waiting for pairing approval on the laptop.');
        return;
      }

      if (msg.type !== 'session:hello') {
        sendError(ws, 'UNAUTHORIZED', 'First message must be session:hello.');
        return;
      }

      const deviceId = msg.deviceId || `dev-${Math.random().toString(36).slice(2, 12)}`;

      if (msg.role === 'desktop') {
        if (!isLoopbackAddress(remoteIp)) {
          sendError(ws, 'FORBIDDEN', 'Desktop role is only allowed from the host laptop.');
          ws.close(4003, 'Forbidden');
          return;
        }
        clearTimeout(authTimer);
        const existing = pairing.validateSessionToken(msg.sessionToken, 'desktop');
        const sessionToken = existing
          ? existing.sessionToken
          : pairing.issueSession('desktop', deviceId, msg.deviceLabel, true);
        finalizeClientSession({
          ws,
          role: 'desktop',
          sessionToken,
          deviceId,
          deviceLabel: msg.deviceLabel,
          remembered: true,
          remoteIp,
          attach: (attached) => {
            taggedWs.__snClient = attached;
          },
        });
        return;
      }

      const auth = pairing.authenticatePhoneHandshake({
        sessionToken: msg.sessionToken,
        deviceId,
        pairingToken: msg.pairingToken,
        deviceLabel: msg.deviceLabel,
        remoteIp,
      });

      if (auth.outcome === 'authenticated') {
        clearTimeout(authTimer);
        finalizeClientSession({
          ws,
          role: 'phone',
          sessionToken: auth.session.sessionToken,
          deviceId: auth.session.deviceId,
          deviceLabel: auth.deviceLabel,
          remembered: auth.session.remembered,
          remoteIp,
          attach: (attached) => {
            taggedWs.__snClient = attached;
          },
        });
        return;
      }

      if (auth.outcome === 'error') {
        sendError(ws, auth.code, auth.message);
        ws.close(4002, auth.code);
        return;
      }

      clearTimeout(authTimer);
      activePendingReqId = auth.request.requestId;
      pendingSockets.set(activePendingReqId, { ws, request: auth.request });

      sendJson(ws, {
        type: 'pairing:pending',
        requestId: auth.request.requestId,
        message: 'Tap Approve on the Windows laptop to finish pairing.',
      });
      broadcastToDesktops({ type: 'pairing:request', request: auth.request });
      broadcastPairingStatus();
      console.log(
        `[pairing] Approval requested by "${msg.deviceLabel}" (${remoteIp}) [${auth.request.requestId}]`,
      );
      return;
    }

    handleAuthenticatedMessage(activeClient, msg);
  });

  ws.on('close', () => {
    clearTimeout(authTimer);
    if (activePendingReqId && pendingSockets.has(activePendingReqId)) {
      pendingSockets.delete(activePendingReqId);
      pairing.resolveApproval(activePendingReqId);
      broadcastPairingStatus();
    }
    const activeClient = taggedWs.__snClient;
    if (activeClient && clients.get(activeClient.sessionId)?.ws === ws) {
      clients.delete(activeClient.sessionId);
      storage.recordSessionDisconnect(activeClient.sessionId, activeClient.lastSequence);
      console.log(`[ws] Disconnected: ${activeClient.role} "${activeClient.deviceLabel}"`);
      broadcast({ type: 'cursor:hide', sessionId: activeClient.sessionId });
      if (activeClient.role === 'phone') {
        broadcastPairingStatus();
      }
    }
  });
});

const pairingPollTimer = setInterval(() => {
  const info = buildPairingInfo();
  if (info.token !== lastPrintedToken) {
    lastPrintedToken = info.token;
    broadcastPairingStatus();
  }
}, 5_000);

let isShuttingDown = false;
function gracefulShutdown(reason: string, exitCode = 0): void {
  if (isShuttingDown) return;
  isShuttingDown = true;
  clearInterval(pairingPollTimer);
  console.log(`\n[host] Shutting down (${reason}), compacting active notebook...`);
  try {
    for (const client of clients.values()) {
      try {
        client.ws.close(1001, 'Host shutting down');
      } catch {
        // ignore socket close error
      }
    }
    clients.clear();
    wss.close();
    server.close();
  } catch {
    // ignore close errors
  }
  try {
    storage.compactNotebook(doc);
    backupEngine.stopScheduler();
    storage.close();
  } catch (err) {
    console.error('[host] Error during shutdown compaction:', err);
  }
  process.exit(exitCode);
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => gracefulShutdown(sig, 0));
}

server.on('error', (err: NodeJS.ErrnoException) => {
  clearInterval(pairingPollTimer);
  if (err.code === 'EADDRINUSE') {
    console.error(
      `[host] Port ${PORT} is already in use. Close the existing SmartNotebook instance or set PORT=<port>.`,
    );
  } else {
    console.error('[host] HTTP server error:', err);
  }
  try {
    backupEngine.stopScheduler();
    storage.close();
  } catch {
    // ignore cleanup error
  }
  process.exit(1);
});

initActiveNotebook();

server.listen(PORT, '0.0.0.0', async () => {
  const addr = server.address();
  if (addr && typeof addr === 'object') {
    boundPort = addr.port;
  }
  const info = buildPairingInfo();
  lastPrintedToken = info.token;
  const nb = storage.getStatusInfo();

  console.log('\n============================================================');
  console.log(' SmartNotebook Local Host (v1.0.0 — Authoritative Local Host)');
  console.log('============================================================');
  console.log(` Active Notebook   : ${nb.activeNotebook.title} (${nb.activeNotebook.id})`);
  console.log(` Data Directory    : ${DATA_DIR}`);
  console.log(` SQLite DB         : ${storage.dbPath}`);
  console.log(` Laptop Smartboard : http://localhost:${boundPort}`);
  console.log(` Phone Pairing URL : ${info.phoneUrl}`);
  console.log('============================================================\n');
  if (process.env.SMARTNOTEBOOK_NO_QR !== '1') {
    try {
      const asciiQr = await QRCode.toString(info.phoneUrl, { type: 'terminal', small: true });
      console.log(asciiQr);
    } catch {
      // ignore terminal QR error
    }
  }
});
