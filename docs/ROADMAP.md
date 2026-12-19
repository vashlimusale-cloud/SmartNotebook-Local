# SmartNotebook — Roadmap (Phase 0 → Phase 7)

Strict phased delivery plan. Features from later phases MUST NOT be added prematurely.

| Phase | Name | Status | Scope & Exit Criteria |
| --- | --- | --- | --- |
| **Phase 0** | From-Scratch Setup & Real LAN Spike | **Complete** (`v0.0-phase0`, `v0.0.1-phase0-perf`) | Independent `pnpm` monorepo, LAN IPv4 auto-detection, QR pairing, Zod + UUID `operationId` + `sequence` + dedup + `ack` + `ping`/`pong`. Phase 0.5 added dedicated HTML5 2D active-ink overlay, `TCP_NODELAY`, `perMessageDeflate: false`, coalesced + `pointerrawupdate` capture, `Crisp`/`Smooth` presets, compact tuple batching, and upgraded HUD. Real-device test passed. |
| **Phase 1** | Core Drawing MVP (Tauri 2 + SQLite) | **Complete** (`v0.1-phase1`) | Tauri 2 Windows shell supervising the LAN host; SQLite WAL metadata (`notebooks`, `paired_devices`, `sessions`); atomic notebook packages (`manifest.json`, `document.json`, `journal.jsonl`, `assets/`, `previews/`) with fsync-before-ack and crash recovery; Create/Open/Rename notebooks (active never auto-deleted); explicit Approve/Reject pairing with "Remember this device"; Live Remote Cursor + Pointer (Aim) mode; Pencil preset + Area Eraser (stroke splitting + semantic Undo/Redo); persistent `localStorage` outbox queue. Real-device test passed. |
| **Phase 2** | Advanced Notebook Editing | **Complete — Ready for Verification** (`v0.2-phase2`) | Schema v2 + lossless v1→v2 migration; **`rbush` R-tree spatial index** for instant Lasso & multi-select; deterministic **Move / Resize / Rotate** (`Konva.Transformer` + `object:transform`); **Copy / Paste / Duplicate / Delete** with Undo/Redo; **Image Import** (file picker + `Ctrl+V` clipboard paste, atomic storage inside `assets/`); editable **Text boxes**; **Layers** (create, rename, visibility, lock, reorder, active); memory-bounded **history compaction**; **True Fullscreen 1-tap mode** (unobtrusive bottom handle pill), brighter crisp paper & grids, and optional **Double-Tap Toggle (`Pen ↔ Pan`, default OFF)**. |
| **Phase 3** | Shapes, Geometry & Precision Instruments | Planned | Ruler, protractor, compass, straight lines, arrows, rectangles, circles, ellipses, triangles, snap-to-angle, and hold-to-snap auto-shape recognition. Planned enhancement: **advanced eraser & brush presets**. |
| **Phase 4** | Frames, Page Formats & Presentation | Planned | Structured frames/slides for organizing lessons or notes. Planned enhancements: **mixed per-page templates**, **A4/A5 page sizing**, and **page-flip navigation**. |
| **Phase 5** | PDF Import & Annotation Layer | Planned | Import local PDF pages onto canvas, annotate non-destructively in world space, export annotated PDFs locally. |
| **Phase 6** | Local Backup, Customization & Optional Drive Sync | Planned | Automated versioned local backups, manual archive import/export, opt-in Google Drive backup (never required for core offline writing). Planned enhancement: **custom notebook covers**. |
| **Phase 6.5** | Offline Handwriting-to-Text Auto-Correct | Planned | Optional on-device/offline handwriting-to-text recognition & auto-correct pipeline without cloud dependency. |
| **Phase 7** | Performance Hardening, Packaging & Release | Planned | Stress-testing (10k+ strokes, long sessions, rapid reconnects), NSIS/MSI installer packaging, diagnostics bundle, accessibility, and v1.0 release checklist. |

## Non-Negotiable Core Principles
1. **Windows laptop** is the authoritative local host and large smartboard canvas.
2. **Android phone** is a dedicated writing pad + full toolbar (Option B) over local Wi-Fi or Windows Mobile Hotspot — no screen mirroring, no remote desktop, no internet required for writing.
3. **Reliability first:** No silent loss of committed strokes; active notebook is persistent locally and must never be auto-deleted.
4. **Stop-and-verify gates:** Each phase concludes with real-device feedback before moving to the next.
