import { z } from 'zod';

export const PROTOCOL_VERSION = 1 as const;
export const DOCUMENT_SCHEMA_VERSION = 5 as const;
export const DEFAULT_LAYER_ID = 'layer-notes' as const;
export const MAX_APPEND_BATCH_SIZE = 128;
export const DEFAULT_WORLD_FRAME = { width: 1280, height: 720 } as const;

export const ToolSchema = z.enum(['pen', 'pencil', 'highlighter']);
export type DrawingTool = z.infer<typeof ToolSchema>;

export const ShapeTypeSchema = z.enum([
  'line',
  'arrow',
  'rectangle',
  'square',
  'triangle',
  'circle',
  'ellipse',
  'polygon',
  'arc',
]);
export type ShapeType = z.infer<typeof ShapeTypeSchema>;

export const ActiveToolSchema = z.enum([
  'pen',
  'pencil',
  'highlighter',
  'eraser',
  'area-eraser',
  'lasso',
  'text',
  'pointer',
  'pan',
  'shape-line',
  'shape-arrow',
  'shape-square',
  'shape-rect',
  'shape-triangle',
  'shape-circle',
  'shape-ellipse',
  'shape-polygon',
]);
export type ActiveTool = z.infer<typeof ActiveToolSchema>;

export const InkStyleSchema = z.enum(['crisp', 'smooth']);
export type InkStyle = z.infer<typeof InkStyleSchema>;

export const BackgroundSchema = z.enum(['plain', 'ruled', 'graph']);
export type CanvasBackground = z.infer<typeof BackgroundSchema>;

export const PageSizePresetSchema = z.enum(['a4', 'a5', 'custom']);
export type PageSizePreset = z.infer<typeof PageSizePresetSchema>;

/** Calibrated at 50 world units = 1 cm (matching Phase 3.5 Ruler). */
export const PAGE_SIZE_PRESETS: Record<
  PageSizePreset,
  { width: number; height: number; label: string }
> = {
  a4: { width: 1050, height: 1485, label: 'A4 (21 × 29.7 cm)' },
  a5: { width: 740, height: 1050, label: 'A5 (14.8 × 21 cm)' },
  custom: { width: 1200, height: 800, label: 'Custom (24 × 16 cm)' },
};

export const FrameObjectSchema = z.object({
  id: z.string().uuid(),
  kind: z.literal('frame'),
  title: z.string().trim().min(1).max(80),
  order: z.number().int().nonnegative(),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive().max(20000),
  height: z.number().finite().positive().max(20000),
  sizePreset: PageSizePresetSchema.default('a4'),
  background: BackgroundSchema.default('plain'),
  createdAtMs: z.number().finite(),
});
export type FrameObject = z.infer<typeof FrameObjectSchema>;

export const ClientRoleSchema = z.enum(['desktop', 'phone']);
export type ClientRole = z.infer<typeof ClientRoleSchema>;

export const SaveStatusSchema = z.enum(['saved', 'saving', 'recovered', 'error']);
export type SaveStatus = z.infer<typeof SaveStatusSchema>;

export const InkPointSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  p: z.number().finite().min(0).max(1).default(0.5),
  t: z.number().finite().optional(),
});
export type InkPoint = z.infer<typeof InkPointSchema>;

export const Point2DSchema = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
});

export const CompactPointSchema = z.union([
  z.tuple([z.number().finite(), z.number().finite(), z.number().finite().min(0).max(1)]),
  z.tuple([
    z.number().finite(),
    z.number().finite(),
    z.number().finite().min(0).max(1),
    z.number().finite(),
  ]),
]);

export const LayerSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(64),
  visible: z.boolean(),
  locked: z.boolean(),
  order: z.number().int().nonnegative(),
});
export type LayerRecord = z.infer<typeof LayerSchema>;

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
  layerId: z.string().min(1).optional(),
});
export type StrokeRecord = z.infer<typeof StrokeSchema>;

export const TextObjectSchema = z.object({
  id: z.string().uuid(),
  kind: z.literal('text'),
  text: z.string().max(4000),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive().max(4000),
  fontSize: z.number().finite().min(8).max(160),
  color: z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/),
  rotation: z.number().finite().default(0),
  layerId: z.string().min(1),
  createdAtMs: z.number().finite(),
});
export type TextObject = z.infer<typeof TextObjectSchema>;

export const ImageObjectSchema = z.object({
  id: z.string().uuid(),
  kind: z.literal('image'),
  assetId: z.string().min(1),
  notebookId: z.string().min(1),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().positive().max(12000),
  height: z.number().finite().positive().max(12000),
  rotation: z.number().finite().default(0),
  layerId: z.string().min(1),
  createdAtMs: z.number().finite(),
});
export type ImageObject = z.infer<typeof ImageObjectSchema>;

export const ShapeObjectSchema = z.object({
  id: z.string().uuid(),
  kind: z.literal('shape'),
  shapeType: ShapeTypeSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().finite().nonnegative().max(12000),
  height: z.number().finite().nonnegative().max(12000),
  vertices: z.array(Point2DSchema).optional(),
  startAngleDeg: z.number().finite().optional(),
  endAngleDeg: z.number().finite().optional(),
  showMeasurements: z.boolean().optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/),
  strokeWidth: z.number().finite().positive().max(120),
  fillColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/)
    .nullable()
    .optional(),
  opacity: z.number().finite().min(0.05).max(1).default(1),
  rotation: z.number().finite().default(0),
  layerId: z.string().min(1),
  createdAtMs: z.number().finite(),
});
export type ShapeObject = z.infer<typeof ShapeObjectSchema>;

export const InstrumentIdSchema = z.enum([
  'ruler',
  'protractor',
  'compass',
  'setSquare45',
  'setSquare3060',
]);
export type InstrumentId = z.infer<typeof InstrumentIdSchema>;

export const InstrumentTransformSchema = z.object({
  visible: z.boolean(),
  x: z.number().finite(),
  y: z.number().finite(),
  size: z.number().finite().positive().max(2400),
  angleDeg: z.number().finite(),
  pinned: z.boolean().optional(),
  mode360: z.boolean().optional(),
});
export type InstrumentTransform = z.infer<typeof InstrumentTransformSchema>;

export const InstrumentsStateSchema = z.object({
  ruler: InstrumentTransformSchema,
  protractor: InstrumentTransformSchema,
  compass: InstrumentTransformSchema,
  setSquare45: InstrumentTransformSchema,
  setSquare3060: InstrumentTransformSchema,
});
export type InstrumentsState = z.infer<typeof InstrumentsStateSchema>;

export const SnappingSettingsSchema = z.object({
  gridSnap: z.boolean(),
  gridStep: z.number().finite().positive().max(256),
  angleSnap: z.boolean(),
  angleStepDeg: z.number().finite().positive().max(90),
  smartShapeSuggest: z.boolean(),
  pinMeasurements: z.boolean().optional(),
});
export type SnappingSettings = z.infer<typeof SnappingSettingsSchema>;

export const AffineTransformSchema = z.object({
  dx: z.number().finite(),
  dy: z.number().finite(),
  scaleX: z.number().finite().positive().max(20),
  scaleY: z.number().finite().positive().max(20),
  rotationDeg: z.number().finite(),
  anchorX: z.number().finite(),
  anchorY: z.number().finite(),
});
export type AffineTransform = z.infer<typeof AffineTransformSchema>;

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

export const RemoteCursorSchema = z.object({
  sessionId: z.string().min(1),
  deviceLabel: z.string().min(1),
  x: z.number().finite(),
  y: z.number().finite(),
  tool: ActiveToolSchema,
  color: z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/),
  size: z.number().finite().positive().max(160),
});
export type RemoteCursor = z.infer<typeof RemoteCursorSchema>;

export const DocumentSnapshotSchema = z.object({
  schemaVersion: z.number().int().positive().optional(),
  revision: z.number().int().nonnegative(),
  background: BackgroundSchema,
  strokes: z.array(StrokeSchema),
  texts: z.array(TextObjectSchema).optional(),
  images: z.array(ImageObjectSchema).optional(),
  shapes: z.array(ShapeObjectSchema).optional(),
  frames: z.array(FrameObjectSchema).optional(),
  activeFrameId: z.string().uuid().nullable().optional(),
  focusMaskEnabled: z.boolean().optional(),
  layers: z.array(LayerSchema).optional(),
  activeLayerId: z.string().min(1).optional(),
  canUndo: z.boolean(),
  canRedo: z.boolean(),
});
export type DocumentSnapshot = z.infer<typeof DocumentSnapshotSchema>;

// Phase 6: Notebook Library, Custom Covers, Folders/Tags, Archive/Trash, Search & Offline PDF Import
export const CoverPresetSchema = z.enum([
  'classic-blue',
  'emerald',
  'amber',
  'rose',
  'slate',
  'indigo',
  'plum',
  'teal',
]);
export type CoverPreset = z.infer<typeof CoverPresetSchema>;

export const CoverPatternSchema = z.enum(['solid', 'gradient', 'grid', 'dots', 'ruled']);
export type CoverPattern = z.infer<typeof CoverPatternSchema>;

export const NotebookCoverStyleSchema = z.object({
  preset: CoverPresetSchema.default('classic-blue'),
  pattern: CoverPatternSchema.default('gradient'),
  icon: z.string().trim().min(1).max(12).default('📘'),
  customCoverAssetUrl: z.string().max(512).nullable().optional(),
});
export type NotebookCoverStyle = z.infer<typeof NotebookCoverStyleSchema>;

export const NotebookFolderSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(64),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#2563eb'),
  icon: z.string().trim().min(1).max(12).default('📁'),
  createdAtMs: z.number().finite(),
});
export type NotebookFolder = z.infer<typeof NotebookFolderSchema>;

export const SearchHitSchema = z.object({
  kind: z.enum(['notebook', 'frame', 'text']),
  notebookId: z.string().min(1),
  notebookTitle: z.string().min(1),
  folderName: z.string().nullable().optional(),
  snippet: z.string(),
  frameId: z.string().nullable().optional(),
  x: z.number().finite().nullable().optional(),
  y: z.number().finite().nullable().optional(),
  updatedAtMs: z.number().finite(),
});
export type SearchHit = z.infer<typeof SearchHitSchema>;

export const PdfImportedPageSchema = z.object({
  assetId: z.string().min(1),
  url: z.string().min(1),
  widthPx: z.number().finite().positive(),
  heightPx: z.number().finite().positive(),
  worldWidth: z.number().finite().positive(),
  worldHeight: z.number().finite().positive(),
  title: z.string().trim().min(1).max(80),
});
export type PdfImportedPage = z.infer<typeof PdfImportedPageSchema>;

export const NotebookSummarySchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(120),
  createdAtMs: z.number().finite(),
  updatedAtMs: z.number().finite(),
  lastOpenedAtMs: z.number().finite(),
  revision: z.number().int().nonnegative(),
  strokeCount: z.number().int().nonnegative(),
  frameCount: z.number().int().nonnegative().optional(),
  isActive: z.boolean(),
  folderId: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  isFavorite: z.boolean().optional(),
  cover: NotebookCoverStyleSchema.optional(),
  archivedAtMs: z.number().finite().nullable().optional(),
  deletedAtMs: z.number().finite().nullable().optional(),
});
export type NotebookSummary = z.infer<typeof NotebookSummarySchema>;

export const NotebookStatusInfoSchema = z.object({
  activeNotebook: NotebookSummarySchema,
  notebooks: z.array(NotebookSummarySchema),
  folders: z.array(NotebookFolderSchema).optional(),
  saveStatus: SaveStatusSchema,
  recoveredFromCrash: z.boolean(),
  lastSavedAtMs: z.number().finite().nullable(),
  lastError: z.string().nullable(),
});
export type NotebookStatusInfo = z.infer<typeof NotebookStatusInfoSchema>;

export const PairingRequestInfoSchema = z.object({
  requestId: z.string().min(1),
  deviceId: z.string().min(1),
  deviceLabel: z.string().min(1),
  remoteIp: z.string(),
  requestedAtMs: z.number().finite(),
});
export type PairingRequestInfo = z.infer<typeof PairingRequestInfoSchema>;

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
  deviceId: z.string().min(4).max(80).optional(),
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
  layerId: z.string().min(1).optional(),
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
  strokeIds: z.array(z.string().uuid()).max(500).default([]),
  shapeIds: z.array(z.string().uuid()).max(500).optional(),
});

export const ObjectEraseAreaSchema = z.object({
  type: z.literal('object:erase-area'),
  ...OperationEnvelope,
  cx: z.number().finite(),
  cy: z.number().finite(),
  radius: z.number().finite().positive().max(200),
});

export const ObjectTransformSchema = z.object({
  type: z.literal('object:transform'),
  ...OperationEnvelope,
  ids: z.array(z.string().uuid()).min(1).max(1000),
  transform: AffineTransformSchema,
});

export const ObjectDeleteSchema = z.object({
  type: z.literal('object:delete'),
  ...OperationEnvelope,
  ids: z.array(z.string().uuid()).min(1).max(1000),
});

export const ObjectDuplicateSchema = z.object({
  type: z.literal('object:duplicate'),
  ...OperationEnvelope,
  ids: z.array(z.string().uuid()).min(1).max(500),
  offsetX: z.number().finite(),
  offsetY: z.number().finite(),
});

export const TextUpsertSchema = z.object({
  type: z.literal('text:upsert'),
  ...OperationEnvelope,
  text: TextObjectSchema,
});

export const ImageAddSchema = z.object({
  type: z.literal('image:add'),
  ...OperationEnvelope,
  image: ImageObjectSchema,
});

export const ShapeUpsertSchema = z.object({
  type: z.literal('shape:upsert'),
  ...OperationEnvelope,
  shape: ShapeObjectSchema,
});

export const ShapeConvertStrokeSchema = z.object({
  type: z.literal('shape:convert-stroke'),
  ...OperationEnvelope,
  strokeId: z.string().uuid(),
  shape: ShapeObjectSchema,
});

export const InstrumentUpdateSchema = z.object({
  type: z.literal('instrument:update'),
  instrumentId: InstrumentIdSchema,
  state: InstrumentTransformSchema,
});

export const SnappingUpdateSchema = z.object({
  type: z.literal('snapping:update'),
  settings: SnappingSettingsSchema,
});

export const FrameUpsertSchema = z.object({
  type: z.literal('frame:upsert'),
  ...OperationEnvelope,
  frame: FrameObjectSchema,
});

export const FrameReorderSchema = z.object({
  type: z.literal('frame:reorder'),
  ...OperationEnvelope,
  orderedIds: z.array(z.string().uuid()).min(1).max(500),
});

export const FrameDuplicateSchema = z.object({
  type: z.literal('frame:duplicate'),
  ...OperationEnvelope,
  frameId: z.string().uuid(),
  offsetX: z.number().finite().optional(),
  offsetY: z.number().finite().optional(),
});

export const FrameDeleteSchema = z.object({
  type: z.literal('frame:delete'),
  ...OperationEnvelope,
  frameId: z.string().uuid(),
});

export const FrameFocusSchema = z.object({
  type: z.literal('frame:focus'),
  frameId: z.string().uuid().nullable(),
  focusMaskEnabled: z.boolean().optional(),
});

export const LayerCreateSchema = z.object({
  type: z.literal('layer:create'),
  ...OperationEnvelope,
  name: z.string().trim().min(1).max(64),
});

export const LayerUpdateSchema = z.object({
  type: z.literal('layer:update'),
  ...OperationEnvelope,
  layerId: z.string().min(1),
  name: z.string().trim().min(1).max(64).optional(),
  visible: z.boolean().optional(),
  locked: z.boolean().optional(),
});

export const LayerReorderSchema = z.object({
  type: z.literal('layer:reorder'),
  ...OperationEnvelope,
  orderedIds: z.array(z.string().min(1)).min(1),
});

export const LayerSetActiveSchema = z.object({
  type: z.literal('layer:set-active'),
  layerId: z.string().min(1),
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

export const CursorMoveSchema = z.object({
  type: z.literal('cursor:move'),
  x: z.number().finite(),
  y: z.number().finite(),
  tool: ActiveToolSchema,
  color: z.string().regex(/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/),
  size: z.number().finite().positive().max(160),
});

export const CursorHideSchema = z.object({
  type: z.literal('cursor:hide'),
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

export const PairingDecisionSchema = z.object({
  type: z.literal('pairing:decision'),
  requestId: z.string().min(1),
  approved: z.boolean(),
  remember: z.boolean(),
});

export const PairingRevokeSchema = z.object({
  type: z.literal('pairing:revoke'),
  deviceId: z.string().min(1),
});

export const NotebookCreateSchema = z.object({
  type: z.literal('notebook:create'),
  title: z.string().trim().min(1).max(120),
});

export const NotebookOpenSchema = z.object({
  type: z.literal('notebook:open'),
  notebookId: z.string().min(1),
});

export const NotebookRenameSchema = z.object({
  type: z.literal('notebook:rename'),
  notebookId: z.string().min(1),
  title: z.string().trim().min(1).max(120),
});


// Phase 5: Immutable Backup Snapshots, Retention, Safe Restore & Optional Google Drive Sync
export const BackupReasonSchema = z.enum([
  'checkpoint',
  'manual',
  'pre-migration',
  'pre-restore',
  'scheduled',
]);
export type BackupReason = z.infer<typeof BackupReasonSchema>;

export const BackupSyncStateSchema = z.enum([
  'idle',
  'pending',
  'syncing',
  'synced',
  'offline',
  'failed',
  'restoring',
]);
export type BackupSyncState = z.infer<typeof BackupSyncStateSchema>;

export const CredentialBackendSchema = z.enum([
  'os-dpapi-aes',
  'encrypted-local-vault',
  'none',
]);
export type CredentialBackend = z.infer<typeof CredentialBackendSchema>;

export const BackupSnapshotMetaSchema = z.object({
  snapshotId: z.string().min(1),
  notebookId: z.string().min(1),
  notebookTitle: z.string().min(1),
  reason: BackupReasonSchema,
  createdAtMs: z.number().finite(),
  revision: z.number().int().nonnegative(),
  schemaVersion: z.number().int().positive(),
  sizeBytes: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative(),
  bundleSha256: z.string().regex(/^[0-9a-f]{64}$/),
  fileChecksums: z.record(z.string(), z.string()),
  driveFileId: z.string().nullable().optional(),
  uploadedAtMs: z.number().finite().nullable().optional(),
});
export type BackupSnapshotMeta = z.infer<typeof BackupSnapshotMetaSchema>;

export const BackupRetentionPolicySchema = z.object({
  maxSnapshotsPerNotebook: z.number().int().min(1).max(200).default(15),
  maxAgeDays: z.number().int().min(1).max(3650).default(30),
  keepPinnedPreRestore: z.boolean().default(true),
});
export type BackupRetentionPolicy = z.infer<typeof BackupRetentionPolicySchema>;

export const DriveBackupConfigSchema = z.object({
  enabled: z.boolean().default(false),
  configured: z.boolean().default(false),
  connected: z.boolean().default(false),
  accountEmail: z.string().nullable().default(null),
  folderName: z.string().trim().min(1).max(120).default('SmartNotebook Backups'),
  delayHours: z.number().min(0).max(720).default(48),
  autoBackupEnabled: z.boolean().default(true),
  credentialBackend: CredentialBackendSchema.default('none'),
});
export type DriveBackupConfig = z.infer<typeof DriveBackupConfigSchema>;

export const BackupQueueItemSchema = z.object({
  queueId: z.string().min(1),
  snapshotId: z.string().min(1),
  notebookId: z.string().min(1),
  status: z.enum(['pending', 'uploading', 'failed', 'completed']),
  eligibleAtMs: z.number().finite(),
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  nextRetryAtMs: z.number().finite().nullable(),
  lastError: z.string().nullable().optional(),
  createdAtMs: z.number().finite(),
});
export type BackupQueueItem = z.infer<typeof BackupQueueItemSchema>;

export const BackupStatusInfoSchema = z.object({
  state: BackupSyncStateSchema,
  lastBackupAtMs: z.number().finite().nullable(),
  lastDriveSyncAtMs: z.number().finite().nullable(),
  pendingCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  restoring: z.boolean(),
  lastError: z.string().nullable(),
  retention: BackupRetentionPolicySchema,
  drive: DriveBackupConfigSchema,
  snapshots: z.array(BackupSnapshotMetaSchema),
  queue: z.array(BackupQueueItemSchema),
});
export type BackupStatusInfo = z.infer<typeof BackupStatusInfoSchema>;

export const BackupStatusRequestSchema = z.object({
  type: z.literal('backup:status'),
});

export const BackupCreateSchema = z.object({
  type: z.literal('backup:create'),
  ...OperationEnvelope,
  notebookId: z.string().min(1).optional(),
  reason: z.enum(['manual', 'checkpoint']).default('manual'),
  uploadImmediately: z.boolean().default(false),
});

export const BackupRestoreSchema = z.object({
  type: z.literal('backup:restore'),
  ...OperationEnvelope,
  snapshotId: z.string().min(1),
  mode: z.enum(['full', 'selective']).default('full'),
  includeAssets: z.boolean().default(true),
});

export const BackupPruneSchema = z.object({
  type: z.literal('backup:prune'),
  ...OperationEnvelope,
  notebookId: z.string().min(1).optional(),
});

export const BackupPolicyUpdateSchema = z.object({
  type: z.literal('backup:policy-update'),
  ...OperationEnvelope,
  retention: BackupRetentionPolicySchema.partial().optional(),
  delayHours: z.number().min(0).max(720).optional(),
  autoBackupEnabled: z.boolean().optional(),
  folderName: z.string().trim().min(1).max(120).optional(),
});

export const BackupDriveSyncNowSchema = z.object({
  type: z.literal('backup:drive-sync-now'),
  ...OperationEnvelope,
  snapshotId: z.string().min(1).optional(),
});

export const BackupDriveDisconnectSchema = z.object({
  type: z.literal('backup:drive-disconnect'),
  ...OperationEnvelope,
});


// Phase 6: Library Metadata, Archive/Trash, Folders & Offline PDF Import Messages
export const NotebookUpdateMetaSchema = z.object({
  type: z.literal('notebook:update-meta'),
  ...OperationEnvelope,
  notebookId: z.string().min(1),
  title: z.string().trim().min(1).max(120).optional(),
  folderId: z.string().nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(32)).max(20).optional(),
  isFavorite: z.boolean().optional(),
  cover: NotebookCoverStyleSchema.optional(),
});

export const NotebookArchiveSchema = z.object({
  type: z.literal('notebook:archive'),
  ...OperationEnvelope,
  notebookId: z.string().min(1),
  archived: z.boolean(),
});

export const NotebookTrashSchema = z.object({
  type: z.literal('notebook:trash'),
  ...OperationEnvelope,
  notebookId: z.string().min(1),
  trashed: z.boolean(),
});

export const NotebookDeletePermanentSchema = z.object({
  type: z.literal('notebook:delete-permanent'),
  ...OperationEnvelope,
  notebookId: z.string().min(1),
});

export const FolderCreateSchema = z.object({
  type: z.literal('folder:create'),
  ...OperationEnvelope,
  name: z.string().trim().min(1).max(64),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default('#2563eb'),
  icon: z.string().trim().min(1).max(12).default('📁'),
});

export const FolderDeleteSchema = z.object({
  type: z.literal('folder:delete'),
  ...OperationEnvelope,
  folderId: z.string().min(1),
});

export const PdfImportPagesSchema = z.object({
  type: z.literal('pdf:import-pages'),
  ...OperationEnvelope,
  pdfName: z.string().trim().min(1).max(120),
  pages: z.array(PdfImportedPageSchema).min(1).max(200),
});

export const ClientMessageSchema = z.discriminatedUnion('type', [
  SessionHelloSchema,
  StrokeStartSchema,
  StrokeAppendSchema,
  StrokeCommitSchema,
  ObjectEraseSchema,
  ObjectEraseAreaSchema,
  ObjectTransformSchema,
  ObjectDeleteSchema,
  ObjectDuplicateSchema,
  TextUpsertSchema,
  ImageAddSchema,
  ShapeUpsertSchema,
  ShapeConvertStrokeSchema,
  InstrumentUpdateSchema,
  SnappingUpdateSchema,
  FrameUpsertSchema,
  FrameReorderSchema,
  FrameDuplicateSchema,
  FrameDeleteSchema,
  FrameFocusSchema,
  LayerCreateSchema,
  LayerUpdateSchema,
  LayerReorderSchema,
  LayerSetActiveSchema,
  HistoryUndoSchema,
  HistoryRedoSchema,
  CanvasBackgroundSchema,
  ViewportUpdateSchema,
  CursorMoveSchema,
  CursorHideSchema,
  PingSchema,
  PongSchema,
  PairingRegenerateSchema,
  PairingDecisionSchema,
  PairingRevokeSchema,
  NotebookCreateSchema,
  NotebookOpenSchema,
  NotebookRenameSchema,
  BackupStatusRequestSchema,
  BackupCreateSchema,
  BackupRestoreSchema,
  BackupPruneSchema,
  BackupPolicyUpdateSchema,
  BackupDriveSyncNowSchema,
  BackupDriveDisconnectSchema,
  NotebookUpdateMetaSchema,
  NotebookArchiveSchema,
  NotebookTrashSchema,
  NotebookDeletePermanentSchema,
  FolderCreateSchema,
  FolderDeleteSchema,
  PdfImportPagesSchema,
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
      deviceId: z.string().optional(),
      deviceLabel: z.string(),
      connectedAtMs: z.number().finite(),
      rttMs: z.number().finite().nullable(),
      remembered: z.boolean().optional(),
    }),
  ),
  trustedDevices: z
    .array(
      z.object({
        deviceId: z.string(),
        deviceLabel: z.string(),
        remembered: z.boolean(),
        lastSeenAtMs: z.number().finite(),
        online: z.boolean(),
      }),
    )
    .optional(),
  pendingRequests: z.array(PairingRequestInfoSchema).optional(),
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
  notebook: NotebookStatusInfoSchema.optional(),
  instruments: InstrumentsStateSchema.optional(),
  snapping: SnappingSettingsSchema.optional(),
});

export const PairingPendingSchema = z.object({
  type: z.literal('pairing:pending'),
  requestId: z.string().min(1),
  message: z.string(),
});

export const PairingRequestSchema = z.object({
  type: z.literal('pairing:request'),
  request: PairingRequestInfoSchema,
});

export const PairingStatusSchema = z.object({
  type: z.literal('pairing:status'),
  pairing: PairingInfoSchema,
});

export const NotebookStatusSchema = z.object({
  type: z.literal('notebook:status'),
  notebook: NotebookStatusInfoSchema,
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
export const ServerObjectEraseAreaAppliedSchema = z.object({
  type: z.literal('object:erase-area-applied'),
  operationId: z.string().uuid(),
  sequence: z.number().int().nonnegative(),
  sentAtMs: z.number().finite(),
  clockOffsetMs: z.number().finite().optional(),
  removedStrokeIds: z.array(z.string().uuid()),
  removedShapeIds: z.array(z.string().uuid()).optional(),
  addedStrokes: z.array(StrokeSchema),
  ...ServerMeta,
});
export const ServerObjectDuplicateAppliedSchema = z.object({
  type: z.literal('object:duplicate-applied'),
  operationId: z.string().uuid(),
  newIds: z.array(z.string().uuid()),
  snapshot: DocumentSnapshotSchema,
  serverTimeMs: z.number().finite(),
});
export const ServerInstrumentsSyncSchema = z.object({
  type: z.literal('instruments:sync'),
  instruments: InstrumentsStateSchema,
});
export const ServerSnappingSyncSchema = z.object({
  type: z.literal('snapping:sync'),
  settings: SnappingSettingsSchema,
});
export const ServerFrameFocusSchema = z.object({
  type: z.literal('frame:focus'),
  frameId: z.string().uuid().nullable(),
  focusMaskEnabled: z.boolean(),
});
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

export const ServerCursorMoveSchema = z.object({
  type: z.literal('cursor:move'),
  cursor: RemoteCursorSchema,
});

export const ServerCursorHideSchema = z.object({
  type: z.literal('cursor:hide'),
  sessionId: z.string().min(1),
});

export const ServerErrorSchema = z.object({
  type: z.literal('error'),
  code: z.enum([
    'INVALID_MESSAGE',
    'UNAUTHORIZED',
    'TOKEN_EXPIRED',
    'TOKEN_INVALID',
    'PAIRING_REJECTED',
    'FORBIDDEN',
    'STROKE_NOT_FOUND',
    'NOTEBOOK_NOT_FOUND',
    'INTERNAL_ERROR',
  ]),
  message: z.string(),
  operationId: z.string().uuid().optional(),
});

export const ServerBackupStatusSchema = z.object({
  type: z.literal('backup:status'),
  status: BackupStatusInfoSchema,
});

export const ServerBackupRestoreResultSchema = z.object({
  type: z.literal('backup:restore-result'),
  ok: z.boolean(),
  snapshotId: z.string().min(1),
  mode: z.enum(['full', 'selective']),
  preRestoreSnapshotId: z.string().nullable().optional(),
  restoredNotebookId: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
});

export const ServerMessageSchema = z.discriminatedUnion('type', [
  SessionWelcomeSchema,
  PairingPendingSchema,
  PairingRequestSchema,
  PairingStatusSchema,
  NotebookStatusSchema,
  ServerStrokeStartSchema,
  ServerStrokeAppendSchema,
  ServerStrokeCommitSchema,
  ServerObjectEraseSchema,
  ServerObjectEraseAreaAppliedSchema,
  ServerObjectDuplicateAppliedSchema,
  ServerInstrumentsSyncSchema,
  ServerSnappingSyncSchema,
  ServerFrameFocusSchema,
  ServerHistoryUndoSchema,
  ServerHistoryRedoSchema,
  ServerCanvasBackgroundSchema,
  HistorySyncSchema,
  ServerViewportUpdateSchema,
  ServerCursorMoveSchema,
  ServerCursorHideSchema,
  AckMessageSchema,
  PongSchema,
  ServerBackupStatusSchema,
  ServerBackupRestoreResultSchema,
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
  if (
    msg.type === 'object:erase' &&
    msg.strokeIds.length === 0 &&
    (msg.shapeIds?.length ?? 0) === 0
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
  if (
    msg.type === 'object:erase' &&
    msg.strokeIds.length === 0 &&
    (msg.shapeIds?.length ?? 0) === 0
  ) {
    return null;
  }
  return msg;
}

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
