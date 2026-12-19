import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { WebSocket, WebSocketServer } from 'ws';
import {
  NotebookDocument,
  OperationDeduplicator,
  parseClientMessage,
  PROTOCOL_VERSION,
  unpackPoints,
  type ClientMessage,
  type ClientRole,
  type PairingInfo,
  type SerializedNotebookState,
  type ServerMessage,
} from '@smartnotebook/shared-protocol';
import { detectLanCandidates, isLoopbackAddress } from './network.js';
import { PairingManager } from './pairing.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Resolve paths relative to apps/desktop/dist-server/
const DESKTOP_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(DESKTOP_ROOT, '..', '..');
const DESKTOP_DIST = path.join(DESKTOP_ROOT, 'dist');
const PHONE_DIST = path.join(REPO_ROOT, 'apps', 'phone', 'dist');
const DATA_DIR = path.join(REPO_ROOT, '.smartnotebook-phase0');
const NOTEBOOK_FILE = path.join(DATA_DIR, 'active-notebook.json');

const PORT = Number(process.env.PORT || 4321);
const cliHostIp = process.argv
  .find((arg) => arg.startsWith('--host-ip='))
  ?.slice('--host-ip='.length);
const ENV_HOST_IP = process.env.SMARTNOTEBOOK_HOST_IP || cliHostIp || undefined;
const PAIRING_TTL_MS = 120_000;

interface ConnectedClient {
  ws: WebSocket;
  sessionId: string;
  sessionToken: string;
  role: ClientRole;
  deviceLabel: string;
  connectedAtMs: number;
  lastRttMs: number | null;
  pendingPings: Map<string, number>;
}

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

const doc = new NotebookDocument();
const dedup = new OperationDeduplicator(20_000);
const pairing = new PairingManager(PAIRING_TTL_MS);
const clients = new Map<string, ConnectedClient>();

let selectedIp = detectLanCandidates(ENV_HOST_IP)[0].address;
let persistTimer: NodeJS.Timeout | null = null;
let lastPrintedToken = '';

function loadNotebookFromDisk(): void {
  try {
    if (!fs.existsSync(NOTEBOOK_FILE)) return;
    const raw = fs.readFileSync(NOTEBOOK_FILE, 'utf8');
    const parsed = JSON.parse(raw) as SerializedNotebookState;
    if (parsed && Array.isArray(parsed.strokes)) {
      doc.hydrate(parsed);
      console.log(
        `[storage] Loaded ${doc.getCommittedStrokes().length} committed strokes (rev ${doc.revision}) from ${NOTEBOOK_FILE}`,
      );
    }
  } catch (err) {
    console.error('[storage] Failed to load notebook file; keeping empty state:', err);
  }
}

function flushNotebookToDisk(): void {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpFile = `${NOTEBOOK_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(doc.serialize()), 'utf8');
    fs.renameSync(tmpFile, NOTEBOOK_FILE);
  } catch (err) {
    console.error('[storage] Atomic save failed:', err);
  }
}

function schedulePersist(immediate = false): void {
  if (immediate) {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    flushNotebookToDisk();
    return;
  }
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushNotebookToDisk();
  }, 250);
}

function buildPairingInfo(): PairingInfo {
  const candidates = detectLanCandidates(ENV_HOST_IP);
  if (!candidates.some((c) => c.address === selectedIp)) {
    selectedIp = candidates.find((c) => c.preferred)?.address ?? candidates[0].address;
  }
  const active = pairing.getActiveToken();
  const phoneUrl = `http://${selectedIp}:${PORT}/phone/?token=${encodeURIComponent(active.token)}`;
  const connectedPhones = Array.from(clients.values())
    .filter((c) => c.role === 'phone')
    .map((c) => ({
      sessionId: c.sessionId,
      deviceLabel: c.deviceLabel,
      connectedAtMs: c.connectedAtMs,
      rttMs: c.lastRttMs,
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

function broadcastPairingStatus(): void {
  const info = buildPairingInfo();
  const msg: ServerMessage = { type: 'pairing:status', pairing: info };
  const payload = JSON.stringify(msg);
  for (const client of clients.values()) {
    if (client.role === 'desktop' && client.ws.readyState === WebSocket.OPEN) {
      client.ws.send(payload);
    }
  }
}

function sendError(
  ws: WebSocket,
  code: Extract<ServerMessage, { type: 'error' }>['code'],
  message: string,
  operationId?: string,
): void {
  sendJson(ws, { type: 'error', code, message, operationId });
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

  if (msg.type === 'session:hello') {
    // Already authenticated; ignore duplicate hello safely.
    return;
  }

  // Operation messages require UUID operationId + monotonic sequence deduplication
  const dedupCheck = dedup.checkAndRecord(client.sessionId, msg.operationId, msg.sequence);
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
      schedulePersist(false);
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

    case 'object:erase': {
      doc.eraseStrokes(msg.strokeIds);
      schedulePersist(false);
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

    case 'history:undo': {
      doc.undo();
      schedulePersist(false);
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
      return;
    }

    case 'history:redo': {
      doc.redo();
      schedulePersist(false);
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
      return;
    }

    case 'canvas:background': {
      doc.setBackground(msg.background);
      schedulePersist(false);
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

    if (pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          protocolVersion: PROTOCOL_VERSION,
          revision: doc.revision,
          committedStrokes: doc.getCommittedStrokes().length,
          connectedClients: clients.size,
          selectedIp,
          port: PORT,
        }),
      );
      return;
    }

    if (pathname === '/api/pairing') {
      // Only allow the local laptop host to query active QR pairing tokens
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

    // Serve Phone PWA under /phone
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

    // Serve Desktop Smartboard under /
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

// Disable Nagle's algorithm immediately on all incoming TCP sockets for minimal hotspot latency
server.on('connection', (socket) => {
  socket.setNoDelay(true);
});

const wss = new WebSocketServer({
  server,
  path: '/ws',
  maxPayload: 1024 * 1024,
  perMessageDeflate: false,
});

wss.on('connection', (ws, req) => {
  // Explicitly ensure TCP_NODELAY on every WebSocket socket
  req.socket.setNoDelay(true);
  const remoteIp = req.socket.remoteAddress;
  let activeClient: ConnectedClient | null = null;

  const authTimer = setTimeout(() => {
    if (!activeClient && ws.readyState === WebSocket.OPEN) {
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

    if (!activeClient) {
      if (msg.type !== 'session:hello') {
        sendError(ws, 'UNAUTHORIZED', 'First message must be session:hello.');
        return;
      }

      let sessionToken: string | null = null;
      let sessionId = `sess-${Math.random().toString(36).slice(2, 10)}`;

      if (msg.role === 'desktop') {
        // Desktop host connects from loopback (or valid prior session token)
        if (!isLoopbackAddress(remoteIp)) {
          sendError(ws, 'FORBIDDEN', 'Desktop role is only allowed from the host laptop.');
          ws.close(4003, 'Forbidden');
          return;
        }
        const existing = pairing.validateSessionToken(msg.sessionToken, 'desktop');
        sessionToken = existing ? existing.sessionToken : pairing.issueSession('desktop', msg.deviceLabel);
      } else {
        // Phone must present either a valid existing sessionToken (reconnect) or a live one-time pairingToken
        const existing = pairing.validateSessionToken(msg.sessionToken, 'phone');
        if (existing) {
          sessionToken = existing.sessionToken;
        } else if (msg.pairingToken) {
          const redeemed = pairing.redeemPairingToken(
            msg.pairingToken,
            'phone',
            msg.deviceLabel,
          );
          if (!redeemed.ok) {
            sendError(ws, redeemed.code, redeemed.message);
            ws.close(4002, redeemed.code);
            return;
          }
          sessionToken = redeemed.sessionToken;
        } else {
          sendError(
            ws,
            'UNAUTHORIZED',
            'Missing pairing token. Scan the QR code shown on the laptop.',
          );
          ws.close(4002, 'Missing token');
          return;
        }
      }

      clearTimeout(authTimer);
      sessionId = `${msg.role}-${sessionToken.slice(0, 8)}`;
      // Replace stale socket if same session reconnected
      const old = clients.get(sessionId);
      if (old && old.ws !== ws) {
        old.ws.close(4000, 'Replaced by reconnect');
      }

      activeClient = {
        ws,
        sessionId,
        sessionToken,
        role: msg.role,
        deviceLabel: msg.deviceLabel,
        connectedAtMs: Date.now(),
        lastRttMs: null,
        pendingPings: new Map(),
      };
      clients.set(sessionId, activeClient);

      sendJson(ws, {
        type: 'session:welcome',
        protocolVersion: PROTOCOL_VERSION,
        sessionId,
        sessionToken,
        role: msg.role,
        serverTimeMs: Date.now(),
        nextSequence: dedup.getNextSequence(sessionId),
        snapshot: doc.getSnapshot(),
        pairing: msg.role === 'desktop' ? buildPairingInfo() : undefined,
      });

      if (msg.role === 'phone') {
        console.log(`[ws] Phone paired: "${msg.deviceLabel}" (${remoteIp})`);
        broadcastPairingStatus();
      } else {
        console.log(`[ws] Desktop connected: "${msg.deviceLabel}"`);
      }
      return;
    }

    handleAuthenticatedMessage(activeClient, msg);
  });

  ws.on('close', () => {
    clearTimeout(authTimer);
    if (activeClient && clients.get(activeClient.sessionId)?.ws === ws) {
      clients.delete(activeClient.sessionId);
      console.log(`[ws] Disconnected: ${activeClient.role} "${activeClient.deviceLabel}"`);
      if (activeClient.role === 'phone') {
        broadcastPairingStatus();
      }
    }
  });
});

// Periodically rotate expired pairing tokens and push updates to desktop UI
setInterval(() => {
  const info = buildPairingInfo();
  if (info.token !== lastPrintedToken) {
    lastPrintedToken = info.token;
    broadcastPairingStatus();
  }
}, 5_000);

// Clean shutdown persistence
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    console.log(`\n[host] Shutting down (${sig}), saving active notebook...`);
    schedulePersist(true);
    process.exit(0);
  });
}

loadNotebookFromDisk();

server.listen(PORT, '0.0.0.0', async () => {
  const info = buildPairingInfo();
  lastPrintedToken = info.token;

  console.log('\n============================================================');
  console.log(' SmartNotebook Local Host (Phase 0)');
  console.log('============================================================');
  console.log(` Laptop Smartboard : http://localhost:${PORT}`);
  console.log(` Active LAN IP     : ${info.selectedIp}`);
  console.log(' All LAN Candidates:');
  for (const c of info.candidateIps) {
    console.log(`   - ${c.address} (${c.interfaceName})${c.preferred ? ' [ACTIVE]' : ''}`);
  }
  console.log(` Phone Pairing URL : ${info.phoneUrl}`);
  console.log(` Storage Journal   : ${NOTEBOOK_FILE}`);
  console.log('------------------------------------------------------------');
  console.log(' Scan this QR code on your Android phone (same Wi-Fi / Hotspot):');
  try {
    const asciiQr = await QRCode.toString(info.phoneUrl, { type: 'terminal', small: true });
    console.log(asciiQr);
  } catch {
    console.log(' (Open the Desktop URL above to display the QR code modal.)');
  }
  console.log(' Windows Firewall (Admin PowerShell if phone cannot connect):');
  console.log(
    `   New-NetFirewallRule -DisplayName "SmartNotebook Local Phase 0 (TCP ${PORT})" -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${PORT} -Profile Private`,
  );
  console.log('============================================================\n');
});
