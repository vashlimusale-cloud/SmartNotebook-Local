import { z } from 'zod';

export const PROTOCOL_VERSION = 1 as const;
export const MAX_APPEND_BATCH_SIZE = 128;
export const DEFAULT_WORLD_FRAME = { width: 1280, height: 720 } as const;

export const ToolSchema = z.enum(['pen', 'highlighter']);
export type DrawingTool = z.infer<typeof ToolSchema>;

export const ActiveToolSchema = z.enum(['pen', 'highlighter', 'eraser', 'pan']);
export type ActiveTool = z.infer<typeof ActiveToolSchema>;

export const InkStyleSchema = z.enum(['crisp', 'smooth']);
export type InkStyle = z.infer<typeof InkStyleSchema>;

export const BackgroundSchema = z.enum(['plain', 'ruled', 'graph']);
export type CanvasBackground = z.infer<typeof BackgroundSchema>;

export const ClientRoleSchema = z.enum(['desktop', 'phone']);
export type ClientRole = z.infer<typeof ClientRoleSchema>;

/**
 * World-space ink point.
 * x, y: world coordinates (floats)
 * p: normalized pressure [0..1]
 * t: timestamp offset or epoch ms (finite number)
 */
export const InkPointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  p: z.number().finite().min(0).max(1).default(0.5),
  t: z.number().finite().optional(),
});
export type InkPoint = z.infer<typeof InkPointSchema>;

export const CompactPointSchema = z.union([
  z.tuple([z.number().finite(), z.number().finite(), z.number().finite().min(0).max(1)]),
  z.tuple([
    z.number().finite(),
    z.number().finite(),
    z.number().finite().min(0).max(1),
    z.number().finite(),
  ]),
]);

export const StrokeSchema = z.object({
  id: z.string().uuid(),
  tool: ToolSchema,
  style: InkStyleSchema.optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/),
  size: z.number().finite().positive().max(120),
  opacity: z.number().finite().min(0.05).max(1),
  points: z.array(InkPointSchema).min(1),
  authorRole: ClientRoleSchema,
  authorSessionId: z.string().min(1),
  createdAtMs: z.number().finite(),
  committed: z.boolean(),
});
export type StrokeRecord = z.infer<typeof StrokeSchema>;

export const ViewportSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  zoom: z.number().finite().min(0.25).max(5),
});
export type ViewportState = z.infer<typeof ViewportSchema>;

export const PhoneFrameSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive(),
  height: z.number().finite().positive(),
  sessionId: z.string().min(1),
  deviceLabel: z.string().min(1),
});
export type PhoneFrame = z.infer<typeof PhoneFrameSchema>;

export const DocumentSnapshotSchema = z.object({
  revision: z.number().int().nonnegative(),
  background: BackgroundSchema,
  strokes: z.array(StrokeSchema),
  canUndo: z.boolean(),
  canRedo: z.boolean(),
});
export type DocumentSnapshot = z.infer<typeof DocumentSnapshotSchema>;

const OperationEnvelope = {
  operationId: z.string().uuid(),
  sequence: z.number().int().nonnegative(),
  sentAtMs: z.number().finite(),
  clockOffsetMs: z.number().finite().optional(),
};

export const SessionHelloSchema = z.object({
  type: z.literal('session:hello'),
  protocolVersion: z.literal(PROTOCOL_VERSION),
  role: ClientRoleSchema,
  deviceLabel: z.string().trim().min(1).max(64),
  pairingToken: z.string().min(8).max(128).optional(),
  sessionToken: z.string().min(8).max(128).optional(),
  clientTimeMs: z.number().finite(),
});

export const StrokeStartSchema = z.object({
  type: z.literal('stroke:start'),
  ...OperationEnvelope,
  strokeId: z.string().uuid(),
  tool: ToolSchema,
  style: InkStyleSchema.optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/),
  size: z.number().finite().positive().max(120),
  opacity: z.number().finite().min(0.05).max(1),
  point: InkPointSchema,
});

export const StrokeAppendSchema = z.object({
  type: z.literal('stroke:append'),
  ...OperationEnvelope,
  strokeId: z.string().uuid(),
  points: z.array(InkPointSchema).min(1).max(MAX_APPEND_BATCH_SIZE).optional(),
  pts: z.array(CompactPointSchema).min(1).max(MAX_APPEND_BATCH_SIZE).optional(),
});

export const StrokeCommitSchema = z.object({
  type: z.literal('stroke:commit'),
  ...OperationEnvelope,
  strokeId: z.string().uuid(),
  points: z.array(InkPointSchema).max(MAX_APPEND_BATCH_SIZE).optional(),
  pts: z.array(CompactPointSchema).max(MAX_APPEND_BATCH_SIZE).optional(),
});

export const ObjectEraseSchema = z.object({
  type: z.literal('object:erase'),
  ...OperationEnvelope,
  strokeIds: z.array(z.string().uuid()).min(1).max(500),
});

export const HistoryUndoSchema = z.object({
  type: z.literal('history:undo'),
  ...OperationEnvelope,
});

export const HistoryRedoSchema = z.object({
  type: z.literal('history:redo'),
  ...OperationEnvelope,
});

export const CanvasBackgroundSchema = z.object({
  type: z.literal('canvas:background'),
  ...OperationEnvelope,
  background: BackgroundSchema,
});

export const ViewportUpdateSchema = z.object({
  type: z.literal('viewport:update'),
  frame: z.object({
    x: z.number().finite(),
    y: z.number().finite(),
    width: z.number().finite().positive(),
    height: z.number().finite().positive(),
  }),
});

export const PingSchema = z.object({
  type: z.literal('ping'),
  pingId: z.string().min(1).max(64),
  clientTimeMs: z.number().finite(),
});

export const PongSchema = z.object({
  type: z.literal('pong'),
  pingId: z.string().min(1).max(64),
  clientTimeMs: z.number().finite(),
  serverTimeMs: z.number().finite(),
});

export const PairingRegenerateSchema = z.object({
  type: z.literal('pairing:regenerate'),
  selectedIp: z.string().min(7).max(45).optional(),
});

export const ClientMessageSchema = z.discriminatedUnion('type', [
  SessionHelloSchema,
  StrokeStartSchema,
  StrokeAppendSchema,
  StrokeCommitSchema,
  ObjectEraseSchema,
  HistoryUndoSchema,
  HistoryRedoSchema,
  CanvasBackgroundSchema,
  ViewportUpdateSchema,
  PingSchema,
  PongSchema,
  PairingRegenerateSchema,
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

export const AckStatusSchema = z.enum(['applied', 'duplicate', 'rejected']);
export type AckStatus = z.infer<typeof AckStatusSchema>;

export const AckMessageSchema = z.object({
  type: z.literal('ack'),
  operationId: z.string().uuid(),
  sequence: z.number().int().nonnegative(),
  status: AckStatusSchema,
  revision: z.number().int().nonnegative(),
  serverTimeMs: z.number().finite(),
  reason: z.string().optional(),
});
export type AckMessage = z.infer<typeof AckMessageSchema>;

export const PairingInfoSchema = z.object({
  token: z.string().min(8),
  expiresAtMs: z.number().finite(),
  selectedIp: z.string().min(7),
  candidateIps: z.array(
    z.object({
      interfaceName: z.string(),
      address: z.string(),
      preferred: z.boolean(),
    }),
  ),
  port: z.number().int().positive(),
  phoneUrl: z.string().url(),
  connectedPhones: z.array(
    z.object({
      sessionId: z.string(),
      deviceLabel: z.string(),
      connectedAtMs: z.number().finite(),
      rttMs: z.number().finite().nullable(),
    }),
  ),
});
export type PairingInfo = z.infer<typeof PairingInfoSchema>;

export const SessionWelcomeSchema = z.object({
  type: z.literal('session:welcome'),
  protocolVersion: z.literal(PROTOCOL_VERSION),
  sessionId: z.string().min(1),
  sessionToken: z.string().min(8),
  role: ClientRoleSchema,
  serverTimeMs: z.number().finite(),
  nextSequence: z.number().int().nonnegative(),
  snapshot: DocumentSnapshotSchema,
  pairing: PairingInfoSchema.optional(),
});

export const PairingStatusSchema = z.object({
  type: z.literal('pairing:status'),
  pairing: PairingInfoSchema,
});

const ServerMeta = {
  authorSessionId: z.string().min(1),
  authorRole: ClientRoleSchema,
  revision: z.number().int().nonnegative(),
  serverReceivedAtMs: z.number().finite(),
  serverSentAtMs: z.number().finite(),
};

export const ServerStrokeStartSchema = StrokeStartSchema.extend(ServerMeta);
export const ServerStrokeAppendSchema = StrokeAppendSchema.extend(ServerMeta);
export const ServerStrokeCommitSchema = StrokeCommitSchema.extend(ServerMeta);
export const ServerObjectEraseSchema = ObjectEraseSchema.extend(ServerMeta);
export const ServerHistoryUndoSchema = HistoryUndoSchema.extend(ServerMeta);
export const ServerHistoryRedoSchema = HistoryRedoSchema.extend(ServerMeta);
export const ServerCanvasBackgroundSchema = CanvasBackgroundSchema.extend(ServerMeta);

export const HistorySyncSchema = z.object({
  type: z.literal('history:sync'),
  snapshot: DocumentSnapshotSchema,
  serverTimeMs: z.number().finite(),
});

export const ServerViewportUpdateSchema = z.object({
  type: z.literal('viewport:update'),
  frame: PhoneFrameSchema,
});

export const ServerErrorSchema = z.object({
  type: z.literal('error'),
  code: z.enum([
    'INVALID_MESSAGE',
    'UNAUTHORIZED',
    'TOKEN_EXPIRED',
    'TOKEN_INVALID',
    'FORBIDDEN',
    'STROKE_NOT_FOUND',
    'INTERNAL_ERROR',
  ]),
  message: z.string(),
  operationId: z.string().uuid().optional(),
});

export const ServerMessageSchema = z.discriminatedUnion('type', [
  SessionWelcomeSchema,
  PairingStatusSchema,
  ServerStrokeStartSchema,
  ServerStrokeAppendSchema,
  ServerStrokeCommitSchema,
  ServerObjectEraseSchema,
  ServerHistoryUndoSchema,
  ServerHistoryRedoSchema,
  ServerCanvasBackgroundSchema,
  HistorySyncSchema,
  ServerViewportUpdateSchema,
  AckMessageSchema,
  PongSchema,
  ServerErrorSchema,
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;

export function parseClientMessage(raw: unknown): ClientMessage | null {
  const result = ClientMessageSchema.safeParse(raw);
  if (!result.success) return null;
  const msg = result.data;
  if (
    msg.type === 'stroke:append' &&
    (msg.points?.length ?? 0) === 0 &&
    (msg.pts?.length ?? 0) === 0
  ) {
    return null;
  }
  return msg;
}

export function parseServerMessage(raw: unknown): ServerMessage | null {
  const result = ServerMessageSchema.safeParse(raw);
  if (!result.success) return null;
  const msg = result.data;
  if (
    msg.type === 'stroke:append' &&
    (msg.points?.length ?? 0) === 0 &&
    (msg.pts?.length ?? 0) === 0
  ) {
    return null;
  }
  return msg;
}

/**
 * Generates an RFC 4122 v4 UUID safely in both secure contexts (HTTPS/localhost)
 * and non-secure plain-HTTP LAN origins on Android Chrome where crypto.randomUUID is undefined.
 */
export function createOperationId(): string {
  const g = globalThis as typeof globalThis & {
    crypto?: {
      randomUUID?: () => string;
      getRandomValues?: (arr: Uint8Array) => Uint8Array;
    };
  };

  if (typeof g.crypto?.randomUUID === 'function') {
    return g.crypto.randomUUID();
  }

  const bytes = new Uint8Array(16);
  if (typeof g.crypto?.getRandomValues === 'function') {
    g.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }

  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'));
  return (
    hex.slice(0, 4).join('') +
    '-' +
    hex.slice(4, 6).join('') +
    '-' +
    hex.slice(6, 8).join('') +
    '-' +
    hex.slice(8, 10).join('') +
    '-' +
    hex.slice(10, 16).join('')
  );
}
