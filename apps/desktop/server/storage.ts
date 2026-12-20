import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DOCUMENT_SCHEMA_VERSION,
  NotebookDocument,
  type CanvasBackground,
  type ClientRole,
  type NotebookStatusInfo,
  type NotebookCoverStyle,
  type NotebookFolder,
  type NotebookSummary,
  type SearchHit,
  type SaveStatus,
  type SerializedNotebookState,
  type StrokeRecord,
} from '@smartnotebook/shared-protocol';
import { appendJournalLineSync, atomicWriteFileSync } from './atomicFs.js';

export type SupportedImageMime = 'image/png' | 'image/jpeg' | 'image/webp';

const MIME_TO_EXT: Record<SupportedImageMime, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

const EXT_TO_MIME: Record<string, SupportedImageMime> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

export interface NotebookManifest {
  schemaVersion: 1 | 2 | 3 | 4 | 5;
  notebookId: string;
  title: string;
  createdAtMs: number;
  updatedAtMs: number;
  revision: number;
  strokeCount: number;
  textCount?: number;
  imageCount?: number;
  shapeCount?: number;
  frameCount?: number;
  layerCount?: number;
  background: CanvasBackground;
}

export type DurableJournalEntry =
  | {
      kind: 'commit-stroke';
      revision: number;
      ts: number;
      stroke: StrokeRecord;
    }
  | {
      kind: 'erase-strokes';
      revision: number;
      ts: number;
      strokeIds: string[];
      shapeIds?: string[];
    }
  | {
      kind: 'erase-area';
      revision: number;
      ts: number;
      removedStrokeIds: string[];
      removedShapeIds?: string[];
      addedStrokes: StrokeRecord[];
    }
  | {
      kind: 'set-background';
      revision: number;
      ts: number;
      background: CanvasBackground;
    }
  | {
      kind: 'snapshot';
      revision: number;
      ts: number;
      state: SerializedNotebookState;
    };

export interface StoredDeviceRecord {
  sessionToken: string;
  deviceId: string;
  deviceLabel: string;
  role: ClientRole;
  remembered: boolean;
  createdAtMs: number;
  lastSeenAtMs: number;
}

interface NotebookRow {
  id: string;
  title: string;
  created_at_ms: number;
  updated_at_ms: number;
  last_opened_at_ms: number;
  revision: number;
  stroke_count: number;
  is_active: number;
  package_dir: string;
  folder_id?: string | null;
  tags_json?: string | null;
  is_favorite?: number | null;
  cover_json?: string | null;
  archived_at_ms?: number | null;
  deleted_at_ms?: number | null;
  frame_count?: number | null;
}

interface FolderRow {
  id: string;
  name: string;
  color: string;
  icon: string;
  created_at_ms: number;
}

interface DeviceRow {
  session_token: string;
  device_id: string;
  device_label: string;
  role: string;
  remembered: number;
  created_at_ms: number;
  last_seen_at_ms: number;
}

const COMPACT_EVERY_OPS = 25;

/**
 * Authoritative durable storage engine for Phase 1:
 * - SQLite (node:sqlite DatabaseSync, WAL + synchronous=FULL) for notebook metadata,
 *   paired devices, and session records.
 * - Versioned notebook package directories (`manifest.json`, `document.json`,
 *   `journal.jsonl`, `assets/`, `previews/`) with atomic write (tmp -> fsync -> rename).
 * - Automatic crash recovery by replaying durable `journal.jsonl` entries newer than
 *   `document.json`'s revision.
 */
export class NotebookStorage {
  public readonly dataDir: string;
  public readonly notebooksDir: string;
  public readonly dbPath: string;
  private readonly db: DatabaseSync;

  private activeNotebookId: string | null = null;
  private saveStatus: SaveStatus = 'saved';
  private recoveredFromCrash = false;
  private lastSavedAtMs: number | null = null;
  private lastError: string | null = null;
  private journalOpsSinceCompact = 0;
  /** Optional Phase 5 hook invoked before upgrading a notebook from an older schemaVersion. */
  public onBeforeMigration: ((notebookId: string, fromSchemaVersion: number) => void) | null = null;

  constructor(dataDir: string, legacyPhase0File?: string) {
    this.dataDir = dataDir;
    this.notebooksDir = path.join(dataDir, 'notebooks');
    this.dbPath = path.join(dataDir, 'smartnotebook.sqlite');
    fs.mkdirSync(this.notebooksDir, { recursive: true });

    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS notebooks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        last_opened_at_ms INTEGER NOT NULL,
        revision INTEGER NOT NULL DEFAULT 0,
        stroke_count INTEGER NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 0,
        package_dir TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS paired_devices (
        session_token TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        device_label TEXT NOT NULL,
        role TEXT NOT NULL,
        remembered INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        last_seen_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        session_id TEXT PRIMARY KEY,
        device_id TEXT NOT NULL,
        role TEXT NOT NULL,
        connected_at_ms INTEGER NOT NULL,
        disconnected_at_ms INTEGER,
        last_sequence INTEGER NOT NULL DEFAULT 0,
        last_ip TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_paired_devices_device_role
        ON paired_devices(device_id, role);
    `);

    this.ensurePhase6Schema();
    this.ensureDefaultNotebook(legacyPhase0File);
    this.backfillSearchIndexAndFrameCounts();
  }

  close(): void {
    this.db.close();
  }

  getDatabase(): DatabaseSync {
    return this.db;
  }

  getNotebookPackagePaths(notebookId: string) {
    return this.packagePaths(notebookId);
  }

  private ensurePhase6Schema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#2563eb',
        icon TEXT NOT NULL DEFAULT '📁',
        created_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS search_index (
        entry_id TEXT PRIMARY KEY,
        notebook_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        title_or_text TEXT NOT NULL,
        frame_id TEXT,
        x REAL,
        y REAL,
        updated_at_ms INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_search_index_notebook
        ON search_index(notebook_id);
      CREATE INDEX IF NOT EXISTS idx_search_index_kind
        ON search_index(kind);
    `);

    const cols = this.db.prepare('PRAGMA table_info(notebooks)').all() as Array<{ name: string }>;
    const colNames = new Set(cols.map((c) => c.name));
    const addCol = (name: string, ddl: string) => {
      if (!colNames.has(name)) {
        this.db.exec(`ALTER TABLE notebooks ADD COLUMN ${name} ${ddl}`);
      }
    };
    addCol('folder_id', 'TEXT');
    addCol('tags_json', "TEXT NOT NULL DEFAULT '[]'");
    addCol('is_favorite', 'INTEGER NOT NULL DEFAULT 0');
    addCol('cover_json', 'TEXT');
    addCol('archived_at_ms', 'INTEGER');
    addCol('deleted_at_ms', 'INTEGER');
    addCol('frame_count', 'INTEGER NOT NULL DEFAULT 0');
  }

  private parseNotebookRow(row: NotebookRow): NotebookSummary {
    let tags: string[] = [];
    if (row.tags_json) {
      try {
        const parsed = JSON.parse(row.tags_json);
        if (Array.isArray(parsed)) tags = parsed.filter((t): t is string => typeof t === 'string');
      } catch {
        // ignore
      }
    }
    let cover: NotebookCoverStyle | undefined;
    if (row.cover_json) {
      try {
        cover = JSON.parse(row.cover_json) as NotebookCoverStyle;
      } catch {
        // ignore
      }
    }
    return {
      id: row.id,
      title: row.title,
      createdAtMs: row.created_at_ms,
      updatedAtMs: row.updated_at_ms,
      lastOpenedAtMs: row.last_opened_at_ms,
      revision: row.revision,
      strokeCount: row.stroke_count,
      frameCount: row.frame_count ?? 0,
      isActive: row.is_active === 1,
      folderId: row.folder_id ?? null,
      tags,
      isFavorite: row.is_favorite === 1,
      cover,
      archivedAtMs: row.archived_at_ms ?? null,
      deletedAtMs: row.deleted_at_ms ?? null,
    };
  }

  listFolders(): NotebookFolder[] {
    const rows = this.db
      .prepare('SELECT * FROM folders ORDER BY name COLLATE NOCASE ASC')
      .all() as unknown as FolderRow[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      color: r.color,
      icon: r.icon,
      createdAtMs: r.created_at_ms,
    }));
  }

  createFolder(name: string, color = '#2563eb', icon = '📁'): NotebookFolder {
    const clean = name.trim().slice(0, 64) || 'Subject';
    const id = `fld-${crypto.randomUUID().slice(0, 10)}`;
    const now = Date.now();
    this.db
      .prepare('INSERT INTO folders (id, name, color, icon, created_at_ms) VALUES (?, ?, ?, ?, ?)')
      .run(id, clean, color, icon, now);
    return { id, name: clean, color, icon, createdAtMs: now };
  }

  private backfillSearchIndexAndFrameCounts(): void {
    const rows = this.db
      .prepare('SELECT id FROM notebooks')
      .all() as Array<{ id: string }>;
    for (const r of rows) {
      const hasEntry = this.db
        .prepare('SELECT 1 FROM search_index WHERE notebook_id = ? LIMIT 1')
        .get(r.id);
      if (!hasEntry) {
        this.reindexNotebookSearch(r.id);
      }
    }
  }

  deleteFolder(folderId: string): boolean {
    const affected = this.db
      .prepare('SELECT id FROM notebooks WHERE folder_id = ?')
      .all(folderId) as Array<{ id: string }>;
    const res = this.db.prepare('DELETE FROM folders WHERE id = ?').run(folderId);
    if (res.changes > 0) {
      this.db.prepare('UPDATE notebooks SET folder_id = NULL WHERE folder_id = ?').run(folderId);
      for (const row of affected) {
        this.reindexNotebookSearch(row.id);
      }
      return true;
    }
    return false;
  }

  updateNotebookMeta(
    notebookId: string,
    updates: {
      title?: string;
      folderId?: string | null;
      tags?: string[];
      isFavorite?: boolean;
      cover?: NotebookCoverStyle;
    },
  ): NotebookSummary | null {
    const existing = this.getNotebookSummary(notebookId);
    if (!existing) return null;

    const now = Date.now();
    const nextTitle = updates.title !== undefined ? updates.title.trim().slice(0, 120) || existing.title : existing.title;
    const nextFolderId = updates.folderId !== undefined ? updates.folderId : (existing.folderId ?? null);
    const nextTags = updates.tags !== undefined ? updates.tags.map((t) => t.trim()).filter(Boolean).slice(0, 20) : (existing.tags ?? []);
    const nextFav = updates.isFavorite !== undefined ? (updates.isFavorite ? 1 : 0) : (existing.isFavorite ? 1 : 0);
    const nextCover = updates.cover !== undefined ? updates.cover : existing.cover;

    this.db
      .prepare(
        `UPDATE notebooks
         SET title = ?, folder_id = ?, tags_json = ?, is_favorite = ?, cover_json = ?, updated_at_ms = ?
         WHERE id = ?`,
      )
      .run(
        nextTitle,
        nextFolderId,
        JSON.stringify(nextTags),
        nextFav,
        nextCover ? JSON.stringify(nextCover) : null,
        now,
        notebookId,
      );

    const p = this.packagePaths(notebookId);
    if (fs.existsSync(p.manifest)) {
      try {
        const m = JSON.parse(fs.readFileSync(p.manifest, 'utf8')) as NotebookManifest;
        m.title = nextTitle;
        m.updatedAtMs = now;
        atomicWriteFileSync(p.manifest, JSON.stringify(m, null, 2));
      } catch {
        // ignore
      }
    }

    this.reindexNotebookSearch(notebookId);
    return this.getNotebookSummary(notebookId);
  }

  setNotebookArchived(notebookId: string, archived: boolean): NotebookSummary | null {
    const existing = this.getNotebookSummary(notebookId);
    if (!existing) return null;
    const now = Date.now();
    this.db
      .prepare('UPDATE notebooks SET archived_at_ms = ?, updated_at_ms = ? WHERE id = ?')
      .run(archived ? now : null, now, notebookId);
    return this.getNotebookSummary(notebookId);
  }

  setNotebookTrashed(
    notebookId: string,
    trashed: boolean,
    activeDoc?: NotebookDocument | null,
  ): { summary: NotebookSummary | null; switchedActiveTo: string | null } {
    const existing = this.getNotebookSummary(notebookId);
    if (!existing) return { summary: null, switchedActiveTo: null };
    const now = Date.now();
    this.db
      .prepare('UPDATE notebooks SET deleted_at_ms = ?, updated_at_ms = ? WHERE id = ?')
      .run(trashed ? now : null, now, notebookId);

    let switchedActiveTo: string | null = null;
    if (trashed && this.activeNotebookId === notebookId) {
      const candidate = this.db
        .prepare(
          'SELECT id FROM notebooks WHERE deleted_at_ms IS NULL AND id != ? ORDER BY archived_at_ms IS NULL DESC, last_opened_at_ms DESC LIMIT 1',
        )
        .get(notebookId) as { id: string } | undefined;

      if (candidate) {
        this.setActiveRow(candidate.id);
        switchedActiveTo = candidate.id;
      } else {
        const fresh = this.createNotebook('Untitled Notebook', undefined, true);
        switchedActiveTo = fresh.id;
      }
      if (activeDoc && switchedActiveTo) {
        this.openNotebook(switchedActiveTo, activeDoc);
      }
    }

    return {
      summary: this.getNotebookSummary(notebookId),
      switchedActiveTo,
    };
  }

  permanentlyDeleteNotebook(notebookId: string): { deleted: boolean; error?: string } {
    const existing = this.getNotebookSummary(notebookId);
    if (!existing) return { deleted: false, error: 'Notebook not found.' };
    if (!existing.deletedAtMs) {
      return { deleted: false, error: 'Move notebook to Trash before permanent deletion.' };
    }
    if (this.activeNotebookId === notebookId) {
      return { deleted: false, error: 'Cannot permanently delete the active notebook.' };
    }

    const p = this.packagePaths(notebookId);
    this.db.prepare('DELETE FROM search_index WHERE notebook_id = ?').run(notebookId);
    this.db.prepare('DELETE FROM notebooks WHERE id = ?').run(notebookId);
    try {
      if (fs.existsSync(p.dir)) {
        fs.rmSync(p.dir, { recursive: true, force: true });
      }
    } catch {
      // ignore fs cleanup error
    }
    return { deleted: true };
  }

  reindexNotebookSearch(notebookId: string, docOverride?: NotebookDocument | null): void {
    const summary = this.getNotebookSummary(notebookId);
    if (!summary) return;

    let doc = docOverride ?? null;
    if (!doc) {
      const p = this.packagePaths(notebookId);
      if (fs.existsSync(p.document)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(p.document, 'utf8')) as SerializedNotebookState;
          doc = new NotebookDocument();
          doc.hydrate(parsed);
        } catch {
          doc = null;
        }
      }
    }

    const folderName = summary.folderId
      ? ((
          this.db.prepare('SELECT name FROM folders WHERE id = ?').get(summary.folderId) as
            | { name: string }
            | undefined
        )?.name ?? '')
      : '';

    this.db.prepare('DELETE FROM search_index WHERE notebook_id = ?').run(notebookId);
    const insert = this.db.prepare(
      `INSERT INTO search_index (entry_id, notebook_id, kind, title_or_text, frame_id, x, y, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const metaTokens = [summary.title, folderName, ...(summary.tags ?? [])].filter(Boolean).join(' · ');
    insert.run(`nb:${notebookId}`, notebookId, 'notebook', metaTokens, null, null, null, summary.updatedAtMs);

    if (doc) {
      for (const frame of doc.getFrames()) {
        insert.run(
          `frame:${notebookId}:${frame.id}`,
          notebookId,
          'frame',
          frame.title,
          frame.id,
          frame.x,
          frame.y,
          summary.updatedAtMs,
        );
      }
      for (const textObj of doc.getTexts()) {
        if (!textObj.text.trim()) continue;
        insert.run(
          `text:${notebookId}:${textObj.id}`,
          notebookId,
          'text',
          textObj.text.trim().slice(0, 400),
          null,
          textObj.x,
          textObj.y,
          summary.updatedAtMs,
        );
      }
      this.db
        .prepare('UPDATE notebooks SET frame_count = ? WHERE id = ?')
        .run(doc.getFrames().length, notebookId);
    }
  }

  searchAll(query: string, options?: { includeArchived?: boolean; limit?: number }): SearchHit[] {
    const q = query.trim();
    if (!q) return [];
    const includeArchived = options?.includeArchived ?? false;
    const limit = Math.min(100, Math.max(1, options?.limit ?? 40));
    const pattern = `%${q.replace(/[%_]/g, '')}%`;

    const rows = this.db
      .prepare(
        `SELECT s.kind, s.notebook_id, n.title AS notebook_title, f.name AS folder_name,
                s.title_or_text, s.frame_id, s.x, s.y, s.updated_at_ms
         FROM search_index s
         INNER JOIN notebooks n ON n.id = s.notebook_id
         LEFT JOIN folders f ON f.id = n.folder_id
         WHERE n.deleted_at_ms IS NULL
           AND (? = 1 OR n.archived_at_ms IS NULL)
           AND s.title_or_text LIKE ? COLLATE NOCASE
         ORDER BY
           CASE s.kind WHEN 'notebook' THEN 0 WHEN 'frame' THEN 1 ELSE 2 END ASC,
           s.updated_at_ms DESC
         LIMIT ?`,
      )
      .all(includeArchived ? 1 : 0, pattern, limit) as Array<{
      kind: 'notebook' | 'frame' | 'text';
      notebook_id: string;
      notebook_title: string;
      folder_name: string | null;
      title_or_text: string;
      frame_id: string | null;
      x: number | null;
      y: number | null;
      updated_at_ms: number;
    }>;

    return rows.map((r) => ({
      kind: r.kind,
      notebookId: r.notebook_id,
      notebookTitle: r.notebook_title,
      folderName: r.folder_name,
      snippet: r.title_or_text,
      frameId: r.frame_id,
      x: r.x,
      y: r.y,
      updatedAtMs: r.updated_at_ms,
    }));
  }

  /**
   * Atomically replaces a notebook's package contents (or creates a restored copy)
   * from a checksum-verified Phase 5 backup bundle and reloads SQLite/WAL cleanly.
   */
  applyRestoredNotebookBundle(params: {
    targetNotebookId: string;
    title: string;
    manifestJson: string;
    documentJson: string;
    assetsDirSource: string | null;
    includeAssets: boolean;
    createNewNotebookRow: boolean;
    activeDocToReload?: NotebookDocument | null;
  }): NotebookSummary {
    const {
      targetNotebookId,
      title,
      manifestJson,
      documentJson,
      assetsDirSource,
      includeAssets,
      createNewNotebookRow,
      activeDocToReload,
    } = params;

    this.ensurePackageDirs(targetNotebookId);
    const p = this.packagePaths(targetNotebookId);
    const parsedDoc = JSON.parse(documentJson) as SerializedNotebookState;
    const hydrated = new NotebookDocument();
    hydrated.hydrate(parsedDoc);

    const parsedManifest = JSON.parse(manifestJson) as Partial<NotebookManifest>;
    const now = Date.now();
    const updatedManifest: NotebookManifest = {
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      notebookId: targetNotebookId,
      title,
      createdAtMs: parsedManifest.createdAtMs ?? now,
      updatedAtMs: now,
      revision: hydrated.revision,
      strokeCount: hydrated.getCommittedCount(),
      textCount: hydrated.getTexts().length,
      imageCount: hydrated.getImages().length,
      shapeCount: hydrated.getShapes().length,
      frameCount: hydrated.getFrames().length,
      layerCount: hydrated.getLayers().length,
      background: hydrated.background,
    };

    if (includeAssets && assetsDirSource && fs.existsSync(assetsDirSource)) {
      fs.mkdirSync(p.assets, { recursive: true });
      for (const existing of fs.readdirSync(p.assets)) {
        try {
          fs.unlinkSync(path.join(p.assets, existing));
        } catch {
          // ignore
        }
      }
      for (const file of fs.readdirSync(assetsDirSource)) {
        const srcFile = path.join(assetsDirSource, file);
        if (fs.statSync(srcFile).isFile()) {
          fs.copyFileSync(srcFile, path.join(p.assets, file));
        }
      }
    }

    atomicWriteFileSync(p.document, JSON.stringify(hydrated.serialize()));
    atomicWriteFileSync(p.manifest, JSON.stringify(updatedManifest, null, 2));
    // Clear uncompacted journal cleanly so WAL replay starts from this verified restore point
    atomicWriteFileSync(p.journal, '');

    if (createNewNotebookRow) {
      this.db
        .prepare(
          `INSERT INTO notebooks
            (id, title, created_at_ms, updated_at_ms, last_opened_at_ms, revision, stroke_count, is_active, package_dir)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .run(
          targetNotebookId,
          title,
          updatedManifest.createdAtMs,
          now,
          now,
          hydrated.revision,
          hydrated.getCommittedCount(),
          p.dir,
        );
    } else {
      this.db
        .prepare(
          `UPDATE notebooks
           SET title = ?, updated_at_ms = ?, revision = ?, stroke_count = ?
           WHERE id = ?`,
        )
        .run(title, now, hydrated.revision, hydrated.getCommittedCount(), targetNotebookId);
    }

    if (activeDocToReload && this.activeNotebookId === targetNotebookId) {
      activeDocToReload.hydrate(hydrated.serialize());
      this.journalOpsSinceCompact = 0;
      this.lastSavedAtMs = now;
      this.saveStatus = 'saved';
      this.lastError = null;
    }

    this.reindexNotebookSearch(targetNotebookId, hydrated);
    return this.getNotebookSummary(targetNotebookId)!;
  }

  private packagePaths(notebookId: string) {
    const dir = path.join(this.notebooksDir, notebookId);
    return {
      dir,
      manifest: path.join(dir, 'manifest.json'),
      document: path.join(dir, 'document.json'),
      journal: path.join(dir, 'journal.jsonl'),
      assets: path.join(dir, 'assets'),
      previews: path.join(dir, 'previews'),
    };
  }

  private ensurePackageDirs(notebookId: string): void {
    const p = this.packagePaths(notebookId);
    fs.mkdirSync(p.dir, { recursive: true });
    fs.mkdirSync(p.assets, { recursive: true });
    fs.mkdirSync(p.previews, { recursive: true });
  }

  private ensureDefaultNotebook(legacyPhase0File?: string): void {
    const existingActive = this.db
      .prepare('SELECT id FROM notebooks WHERE is_active = 1 LIMIT 1')
      .get() as { id: string } | undefined;

    if (existingActive) {
      this.activeNotebookId = existingActive.id;
      return;
    }

    const firstAny = this.db
      .prepare('SELECT id FROM notebooks ORDER BY last_opened_at_ms DESC LIMIT 1')
      .get() as { id: string } | undefined;

    if (firstAny) {
      this.setActiveRow(firstAny.id);
      return;
    }

    // Create initial notebook (and migrate Phase 0 strokes if present!)
    let initialState: SerializedNotebookState | undefined;
    if (legacyPhase0File && fs.existsSync(legacyPhase0File)) {
      try {
        const raw = JSON.parse(fs.readFileSync(legacyPhase0File, 'utf8')) as SerializedNotebookState;
        if (raw && Array.isArray(raw.strokes)) {
          initialState = raw;
        }
      } catch {
        // leave empty if legacy file unreadable
      }
    }

    this.createNotebook('My First Notebook', initialState, true);
  }

  private setActiveRow(notebookId: string): void {
    const now = Date.now();
    this.db.prepare('UPDATE notebooks SET is_active = 0').run();
    this.db
      .prepare('UPDATE notebooks SET is_active = 1, last_opened_at_ms = ? WHERE id = ?')
      .run(now, notebookId);
    this.activeNotebookId = notebookId;
  }

  createNotebook(
    title: string,
    initialState?: SerializedNotebookState,
    makeActive = true,
  ): NotebookSummary {
    const id = `nb-${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const doc = new NotebookDocument();
    if (initialState) {
      doc.hydrate(initialState);
    }

    this.ensurePackageDirs(id);
    const p = this.packagePaths(id);
    const manifest: NotebookManifest = {
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      notebookId: id,
      title: title.trim() || 'Untitled Notebook',
      createdAtMs: now,
      updatedAtMs: now,
      revision: doc.revision,
      strokeCount: doc.getCommittedCount(),
      textCount: doc.getTexts().length,
      imageCount: doc.getImages().length,
      shapeCount: doc.getShapes().length,
      frameCount: doc.getFrames().length,
      layerCount: doc.getLayers().length,
      background: doc.background,
    };

    atomicWriteFileSync(p.document, JSON.stringify(doc.serialize()));
    atomicWriteFileSync(p.manifest, JSON.stringify(manifest, null, 2));
    if (!fs.existsSync(p.journal)) {
      atomicWriteFileSync(p.journal, '');
    }

    this.db
      .prepare(
        `INSERT INTO notebooks (id, title, created_at_ms, updated_at_ms, last_opened_at_ms, revision, stroke_count, frame_count, is_active, package_dir)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        id,
        manifest.title,
        now,
        now,
        now,
        manifest.revision,
        manifest.strokeCount,
        manifest.frameCount ?? 0,
        p.dir,
      );

    if (makeActive) {
      this.setActiveRow(id);
      this.journalOpsSinceCompact = 0;
      this.recoveredFromCrash = false;
    }

    this.reindexNotebookSearch(id, doc);
    this.saveStatus = 'saved';
    this.lastSavedAtMs = now;
    this.lastError = null;
    return this.getNotebookSummary(id)!;
  }

  renameNotebook(notebookId: string, newTitle: string): NotebookSummary | null {
    const clean = newTitle.trim();
    if (!clean) return null;
    const row = this.db
      .prepare('SELECT * FROM notebooks WHERE id = ?')
      .get(notebookId) as NotebookRow | undefined;
    if (!row) return null;

    const now = Date.now();
    this.db
      .prepare('UPDATE notebooks SET title = ?, updated_at_ms = ? WHERE id = ?')
      .run(clean, now, notebookId);

    const p = this.packagePaths(notebookId);
    if (fs.existsSync(p.manifest)) {
      try {
        const manifest = JSON.parse(fs.readFileSync(p.manifest, 'utf8')) as NotebookManifest;
        manifest.title = clean;
        manifest.updatedAtMs = now;
        atomicWriteFileSync(p.manifest, JSON.stringify(manifest, null, 2));
      } catch {
        // will rewrite on next compact
      }
    }
    this.reindexNotebookSearch(notebookId);
    this.lastSavedAtMs = now;
    this.saveStatus = 'saved';
    return this.getNotebookSummary(notebookId);
  }

  getActiveNotebookId(): string {
    if (!this.activeNotebookId) {
      this.ensureDefaultNotebook();
    }
    return this.activeNotebookId!;
  }

  getNotebookSummary(notebookId: string): NotebookSummary | null {
    const row = this.db
      .prepare('SELECT * FROM notebooks WHERE id = ?')
      .get(notebookId) as NotebookRow | undefined;
    if (!row) return null;
    return this.parseNotebookRow(row);
  }

  listNotebooks(): NotebookSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM notebooks ORDER BY last_opened_at_ms DESC')
      .all() as unknown as NotebookRow[];
    return rows.map((row) => this.parseNotebookRow(row));
  }

  /**
   * Loads the specified notebook (or active notebook), automatically replaying
   * any uncompacted entries from `journal.jsonl` for crash recovery.
   */
  openNotebook(notebookId: string, targetDoc: NotebookDocument): {
    summary: NotebookSummary;
    recovered: boolean;
  } | null {
    const row = this.db
      .prepare('SELECT * FROM notebooks WHERE id = ?')
      .get(notebookId) as NotebookRow | undefined;
    if (!row) return null;

    this.ensurePackageDirs(notebookId);
    const p = this.packagePaths(notebookId);
    const doc = new NotebookDocument();

    if (fs.existsSync(p.document)) {
      const parsed = JSON.parse(fs.readFileSync(p.document, 'utf8')) as SerializedNotebookState;
      const diskVersion = typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1;
      if (diskVersion < DOCUMENT_SCHEMA_VERSION && this.onBeforeMigration) {
        try {
          this.onBeforeMigration(notebookId, diskVersion);
        } catch {
          // Never block opening a notebook if backup hook fails
        }
      }
      doc.hydrate(parsed);
    }

    // Check durable journal for uncompacted operations (crash recovery!)
    let recovered = false;
    if (fs.existsSync(p.journal)) {
      const content = fs.readFileSync(p.journal, 'utf8').trim();
      if (content.length > 0) {
        const lines = content.split(/\r?\n/);
        const existingStrokeIds = new Set(doc.getCommittedStrokes().map((s) => s.id));
        let replayed = 0;
        for (const line of lines) {
          if (!line.trim()) continue;
          let entry: DurableJournalEntry;
          try {
            entry = JSON.parse(line) as DurableJournalEntry;
          } catch {
            // Torn trailing write from hard power loss — safely ignore corrupt partial line
            recovered = true;
            continue;
          }
          if (!entry || typeof entry !== 'object' || typeof entry.kind !== 'string') {
            recovered = true;
            continue;
          }
          if (
            typeof entry.revision === 'number' &&
            entry.revision <= doc.revision &&
            entry.kind !== 'snapshot'
          ) {
            continue;
          }
          try {
            if (entry.kind === 'commit-stroke') {
              if (
                !entry.stroke ||
                typeof entry.stroke.id !== 'string' ||
                !Array.isArray(entry.stroke.points) ||
                entry.stroke.points.length === 0
              ) {
                recovered = true;
                continue;
              }
              if (!existingStrokeIds.has(entry.stroke.id)) {
                doc.startStroke({
                  strokeId: entry.stroke.id,
                  tool: entry.stroke.tool,
                  style: entry.stroke.style,
                  color: entry.stroke.color,
                  size: entry.stroke.size,
                  opacity: entry.stroke.opacity,
                  point: entry.stroke.points[0],
                  authorRole: entry.stroke.authorRole,
                  authorSessionId: entry.stroke.authorSessionId,
                  createdAtMs: entry.stroke.createdAtMs,
                  layerId: entry.stroke.layerId,
                });
                if (entry.stroke.points.length > 1) {
                  doc.appendStroke(entry.stroke.id, entry.stroke.points.slice(1));
                }
                doc.commitStroke(entry.stroke.id);
                existingStrokeIds.add(entry.stroke.id);
                if (typeof entry.revision === 'number') doc.revision = entry.revision;
                replayed += 1;
              }
            } else if (entry.kind === 'erase-strokes') {
              doc.eraseObjects(entry.strokeIds ?? [], entry.shapeIds ?? []);
              for (const sid of entry.strokeIds ?? []) existingStrokeIds.delete(sid);
              if (typeof entry.revision === 'number') doc.revision = entry.revision;
              replayed += 1;
            } else if (entry.kind === 'erase-area') {
              doc.applyAreaEraseDelta(
                entry.removedStrokeIds ?? [],
                entry.addedStrokes ?? [],
                entry.removedShapeIds ?? [],
              );
              for (const sid of entry.removedStrokeIds ?? []) existingStrokeIds.delete(sid);
              for (const s of entry.addedStrokes ?? []) existingStrokeIds.add(s.id);
              if (typeof entry.revision === 'number') doc.revision = entry.revision;
              replayed += 1;
            } else if (entry.kind === 'set-background') {
              doc.setBackground(entry.background);
              if (typeof entry.revision === 'number') doc.revision = entry.revision;
              replayed += 1;
            } else if (entry.kind === 'snapshot') {
              doc.hydrate(entry.state);
              existingStrokeIds.clear();
              for (const s of doc.getCommittedStrokes()) existingStrokeIds.add(s.id);
              replayed += 1;
            }
          } catch {
            // Structurally corrupted journal entry — preserve prior committed state and continue
            recovered = true;
            continue;
          }
        }
        if (replayed > 0) {
          recovered = true;
        }
      }
    }

    targetDoc.hydrate(doc.serialize());
    this.setActiveRow(notebookId);
    this.recoveredFromCrash = recovered;
    this.journalOpsSinceCompact = 0;

    if (recovered) {
      this.compactNotebook(targetDoc);
      this.saveStatus = 'recovered';
    } else {
      this.saveStatus = 'saved';
      this.lastSavedAtMs = row.updated_at_ms;
    }

    return {
      summary: this.getNotebookSummary(notebookId)!,
      recovered,
    };
  }

  /**
   * Durably appends an operation to `journal.jsonl` with fsync BEFORE sending ack.
   */
  recordDurableOp(doc: NotebookDocument, entry: DurableJournalEntry): void {
    const id = this.getActiveNotebookId();
    const p = this.packagePaths(id);
    try {
      this.saveStatus = 'saving';
      appendJournalLineSync(p.journal, entry);
      this.journalOpsSinceCompact += 1;
      const now = Date.now();
      this.lastSavedAtMs = now;
      this.lastError = null;

      this.db
        .prepare(
          'UPDATE notebooks SET revision = ?, stroke_count = ?, updated_at_ms = ? WHERE id = ?',
        )
        .run(doc.revision, doc.getCommittedCount(), now, id);

      if (this.journalOpsSinceCompact >= COMPACT_EVERY_OPS) {
        this.compactNotebook(doc);
      } else {
        this.saveStatus = 'saved';
      }
    } catch (err) {
      this.saveStatus = 'error';
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  /**
   * Atomically snapshots `document.json` + `manifest.json` + SQLite row,
   * then safely truncates `journal.jsonl`.
   */
  compactNotebook(doc: NotebookDocument): void {
    const id = this.getActiveNotebookId();
    const row = this.db
      .prepare('SELECT * FROM notebooks WHERE id = ?')
      .get(id) as NotebookRow | undefined;
    if (!row) return;

    this.ensurePackageDirs(id);
    const p = this.packagePaths(id);
    const now = Date.now();
    const state = doc.serialize();
    doc.compactHistory();
    const manifest: NotebookManifest = {
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      notebookId: id,
      title: row.title,
      createdAtMs: row.created_at_ms,
      updatedAtMs: now,
      revision: state.revision,
      strokeCount: state.strokes.length,
      textCount: state.texts?.length ?? 0,
      imageCount: state.images?.length ?? 0,
      shapeCount: state.shapes?.length ?? 0,
      layerCount: state.layers?.length ?? 1,
      background: state.background,
    };

    try {
      atomicWriteFileSync(p.document, JSON.stringify(state));
      atomicWriteFileSync(p.manifest, JSON.stringify(manifest, null, 2));
      atomicWriteFileSync(p.journal, '');
      this.db
        .prepare(
          'UPDATE notebooks SET revision = ?, stroke_count = ?, updated_at_ms = ? WHERE id = ?',
        )
        .run(manifest.revision, manifest.strokeCount, now, id);
      this.journalOpsSinceCompact = 0;
      this.reindexNotebookSearch(id, doc);
      this.lastSavedAtMs = now;
      this.lastError = null;
      this.saveStatus = 'saved';
    } catch (err) {
      this.saveStatus = 'error';
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }

  getStatusInfo(): NotebookStatusInfo {
    const activeId = this.getActiveNotebookId();
    const activeNotebook = this.getNotebookSummary(activeId)!;
    return {
      activeNotebook,
      notebooks: this.listNotebooks(),
      folders: this.listFolders(),
      saveStatus: this.saveStatus,
      recoveredFromCrash: this.recoveredFromCrash,
      lastSavedAtMs: this.lastSavedAtMs,
      lastError: this.lastError,
    };
  }

  clearRecoveredFlag(): void {
    if (this.recoveredFromCrash) {
      this.recoveredFromCrash = false;
      if (this.saveStatus === 'recovered') this.saveStatus = 'saved';
    }
  }

  // ---------- Image Assets (stored inside <notebook>/assets/) ----------

  saveImageAsset(
    notebookId: string,
    bytes: Buffer,
    mimeType: SupportedImageMime,
  ): { assetId: string; ext: string; mimeType: SupportedImageMime; filePath: string } {
    this.ensurePackageDirs(notebookId);
    const ext = MIME_TO_EXT[mimeType];
    const assetId = `img-${crypto.randomUUID()}`;
    const p = this.packagePaths(notebookId);
    const targetPath = path.join(p.assets, `${assetId}.${ext}`);
    const tmpPath = `${targetPath}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;

    const fd = fs.openSync(tmpPath, 'w');
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmpPath, targetPath);

    return { assetId, ext, mimeType, filePath: targetPath };
  }

  resolveImageAsset(
    notebookId: string,
    assetId: string,
  ): { filePath: string; mimeType: SupportedImageMime } | null {
    // Strictly validate IDs against path traversal
    if (!/^[a-zA-Z0-9_-]+$/.test(notebookId) || !/^[a-zA-Z0-9_-]+$/.test(assetId)) {
      return null;
    }
    const assetsDir = this.packagePaths(notebookId).assets;
    if (!fs.existsSync(assetsDir)) return null;

    for (const [ext, mimeType] of Object.entries(EXT_TO_MIME)) {
      const candidate = path.join(assetsDir, `${assetId}${ext}`);
      if (candidate.startsWith(assetsDir) && fs.existsSync(candidate)) {
        return { filePath: candidate, mimeType };
      }
    }
    return null;
  }

  // ---------- Paired Devices & Session Records (SQLite) ----------

  savePairedDevice(record: StoredDeviceRecord): void {
    this.db
      .prepare(
        `INSERT INTO paired_devices (session_token, device_id, device_label, role, remembered, created_at_ms, last_seen_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_token) DO UPDATE SET
           device_label = excluded.device_label,
           remembered = MAX(paired_devices.remembered, excluded.remembered),
           last_seen_at_ms = excluded.last_seen_at_ms`,
      )
      .run(
        record.sessionToken,
        record.deviceId,
        record.deviceLabel,
        record.role,
        record.remembered ? 1 : 0,
        record.createdAtMs,
        record.lastSeenAtMs,
      );
  }

  findDeviceByToken(sessionToken: string, expectedRole: ClientRole): StoredDeviceRecord | null {
    const row = this.db
      .prepare('SELECT * FROM paired_devices WHERE session_token = ? AND role = ?')
      .get(sessionToken, expectedRole) as DeviceRow | undefined;
    if (!row) return null;
    this.db
      .prepare('UPDATE paired_devices SET last_seen_at_ms = ? WHERE session_token = ?')
      .run(Date.now(), sessionToken);
    return this.rowToDevice(row);
  }

  findRememberedDeviceById(deviceId: string, expectedRole: ClientRole): StoredDeviceRecord | null {
    const row = this.db
      .prepare(
        'SELECT * FROM paired_devices WHERE device_id = ? AND role = ? AND remembered = 1 ORDER BY last_seen_at_ms DESC LIMIT 1',
      )
      .get(deviceId, expectedRole) as DeviceRow | undefined;
    if (!row) return null;
    this.db
      .prepare('UPDATE paired_devices SET last_seen_at_ms = ? WHERE session_token = ?')
      .run(Date.now(), row.session_token);
    return this.rowToDevice(row);
  }

  listTrustedDevices(role: ClientRole = 'phone'): StoredDeviceRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM paired_devices
         WHERE role = ? AND remembered = 1
         ORDER BY last_seen_at_ms DESC`,
      )
      .all(role) as unknown as DeviceRow[];
    // Deduplicate by device_id keeping the most recently seen token
    const seen = new Set<string>();
    const out: StoredDeviceRecord[] = [];
    for (const row of rows) {
      if (seen.has(row.device_id)) continue;
      seen.add(row.device_id);
      out.push(this.rowToDevice(row));
    }
    return out;
  }

  revokeDevice(deviceId: string): number {
    const res = this.db
      .prepare('DELETE FROM paired_devices WHERE device_id = ?')
      .run(deviceId) as { changes?: number };
    return Number(res.changes ?? 0);
  }

  recordSessionConnect(params: {
    sessionId: string;
    deviceId: string;
    role: ClientRole;
    connectedAtMs: number;
    ip: string | undefined;
  }): void {
    this.db
      .prepare(
        `INSERT INTO sessions (session_id, device_id, role, connected_at_ms, last_ip)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           connected_at_ms = excluded.connected_at_ms,
           disconnected_at_ms = NULL,
           last_ip = excluded.last_ip`,
      )
      .run(params.sessionId, params.deviceId, params.role, params.connectedAtMs, params.ip ?? null);
  }

  recordSessionDisconnect(sessionId: string, lastSequence: number): void {
    this.db
      .prepare('UPDATE sessions SET disconnected_at_ms = ?, last_sequence = ? WHERE session_id = ?')
      .run(Date.now(), lastSequence, sessionId);
  }

  private rowToDevice(row: DeviceRow): StoredDeviceRecord {
    return {
      sessionToken: row.session_token,
      deviceId: row.device_id,
      deviceLabel: row.device_label,
      role: row.role as ClientRole,
      remembered: row.remembered === 1,
      createdAtMs: row.created_at_ms,
      lastSeenAtMs: row.last_seen_at_ms,
    };
  }
}
