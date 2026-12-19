# SmartNotebook — Roadmap (Phase 0 → Phase 7)

Strict phased delivery plan. Features from later phases MUST NOT be added prematurely.

| Phase | Name | Status | Scope & Exit Criteria |
| --- | --- | --- | --- |
| **Phase 0** | From-Scratch Setup & Real LAN Spike | **Complete** (`v0.0-phase0`, `v0.0.1-phase0-perf`) | Independent `pnpm` monorepo (`apps/desktop`, `apps/phone`, `packages/shared-protocol`, `docs/`). Node/WebSocket host with LAN IPv4 auto-detection, QR pairing, Zod + UUID `operationId` + `sequence` + dedup + `ack` + `ping`/`pong`. Phase 0.5 added dedicated HTML5 2D active-ink overlay, `TCP_NODELAY`, `perMessageDeflate: false`, coalesced + `pointerrawupdate` capture, `Crisp`/`Smooth` presets, compact tuple batching, and upgraded HUD. Real-device test passed on Android phone + Windows laptop over mobile hotspot. |
| **Phase 1** | Core Drawing MVP (Tauri 2 + SQLite) | **Complete — Ready for Verification** (`v0.1-phase1`) | Tauri 2 Windows desktop shell (`apps/desktop/src-tauri`) supervising the low-latency LAN host; SQLite WAL (`node:sqlite`) for notebook metadata, paired devices, and session records; versioned atomic notebook packages (`manifest.json`, `document.json`, `journal.jsonl`, `assets/`, `previews/`) with fsync-before-ack and crash recovery; Create/Open/Rename notebooks (active notebook never auto-deleted); explicit laptop Approve/Reject pairing prompt with "Remember this device"; **Live Remote Cursor + Pointer (Aim) mode**; **Pencil preset** + **Area Eraser** (stroke splitting + semantic Undo/Redo); persistent `localStorage` outbox queue for Wi-Fi toggle / browser refresh replay. Strictly excludes Phase 2+ features. |
| **Phase 2** | Selection, Layers, Text & Media | Planned | Lasso/box selection, transform, layers, text boxes, and image import. |
| **Phase 3** | Shapes, Geometry & Auto-Shape Tools | Planned | Straight lines, arrows, rectangles, circles, ellipses, triangles, axes/grids, snap-to-angle, hold-to-snap auto-shapes. |
| **Phase 4** | Frames & Structured Presentation | Planned | Structured frames/slides for organizing lessons or notes. |
| **Phase 5** | PDF Import & Annotation Layer | Planned | Import local PDF pages onto canvas, annotate non-destructively in world space, export annotated PDFs locally. |
| **Phase 6** | Local Backup, Snapshots & Optional Drive Sync | Planned | Automated versioned local backups, manual archive import/export, opt-in Google Drive backup (never required for core offline writing). |
| **Phase 7** | Performance Hardening, Packaging & Release | Planned | Stress-testing (10k+ strokes, long sessions, rapid reconnects), NSIS/MSI installer packaging, diagnostics bundle, accessibility, and v1.0 release checklist. |

## Non-Negotiable Core Principles
1. **Windows laptop** is the authoritative local host and large smartboard canvas.
2. **Android phone** is a dedicated writing pad + full toolbar (Option B) over local Wi-Fi or Windows Mobile Hotspot — no screen mirroring, no remote desktop, no internet required for writing.
3. **Reliability first:** No silent loss of committed strokes; active notebook is persistent locally and must never be auto-deleted.
4. **Stop-and-verify gates:** Each phase concludes with real-device feedback before moving to the next.
