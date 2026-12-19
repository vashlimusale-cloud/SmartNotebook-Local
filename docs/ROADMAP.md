# SmartNotebook — Roadmap (Phase 0 → Phase 7)

Strict phased delivery plan. Features from later phases MUST NOT be added prematurely.

| Phase | Name | Status | Scope & Exit Criteria |
| --- | --- | --- | --- |
| **Phase 0** | From-Scratch Setup & Real LAN Spike | **In Progress** | Independent `pnpm` monorepo (`apps/desktop`, `apps/phone`, `packages/shared-protocol`, `docs/`). Node/WebSocket host server with LAN IPv4 auto-detection serving desktop canvas + phone writing-pad PWA. QR code pairing with short-lived one-time token (`http://` + `ws://`). Typed Zod protocol (`session:hello`, `stroke:start`, batched `stroke:append`, `stroke:commit`, `object:erase`, `history:undo`, `history:redo`, `ack`, `ping`, `pong`), UUID `operationId`, `sequence`, deduplication. Konva.js + `perfect-freehand`, world-space coordinates, Plain/Ruled/Graph backgrounds, Pen, Highlighter, Stroke Eraser, Undo/Redo, pan/zoom, toggleable latency HUD (p50/p95 + FPS), unit tests, real-device LAN verification (internet off), tag `v0.0-phase0`. |
| **Phase 1** | Tauri 2 + SQLite Authoritative Host | Planned | Wrap desktop app in Tauri 2 (Rust shell) with embedded local server & SQLite WAL persistence for active notebook, pages, stroke operations, and crash recovery. Evaluate/implement local TLS or trusted pairing hardening for Android Chrome PWA installability constraints documented in Phase 0. Zero silent stroke loss across restarts/disconnects. |
| **Phase 2** | Multi-Page Notebooks & Core Canvas Polish | Planned | Notebook library, multi-page navigation, page duplication/reordering, export/snapshot basics, refined stylus/palm rejection, pressure curve tuning, and phone/desktop viewport sync modes. |
| **Phase 3** | Shapes, Geometry & Auto-Shape Tools | Planned | Straight lines, arrows, rectangles, circles, ellipses, triangles, axes/grids, snap-to-angle, and optional hold-to-snap auto-shape recognition. |
| **Phase 4** | Selection, Transform & Frames | Planned | Lasso/box selection, move/scale/rotate/recolor strokes & shapes, copy/paste, grouping, and structured frames/regions for organizing lessons or notes. |
| **Phase 5** | PDF Import & Annotation Layer | Planned | Import local PDF pages onto the smartboard canvas, annotate non-destructively in world space, and export annotated PDFs locally. |
| **Phase 6** | Local Backup, Snapshots & Optional Drive Sync | Planned | Automated versioned local backups, manual archive import/export, and opt-in Google Drive backup (never required for core offline writing). |
| **Phase 7** | Performance Hardening, Packaging & Release | Planned | Stress-testing (10k+ strokes, long sessions, rapid reconnects), installer packaging (NSIS/MSI), diagnostics bundle, accessibility, and v1.0 release checklist. |

## Non-Negotiable Core Principles
1. **Windows laptop** is the authoritative local host and large smartboard canvas.
2. **Android phone** is a dedicated writing pad + full toolbar (Option B) over local Wi-Fi or Windows Mobile Hotspot — no screen mirroring, no remote desktop, no internet required for writing.
3. **Reliability first:** No silent loss of committed strokes; active notebook is persistent locally and must never be auto-deleted.
4. **Stop-and-verify gates:** Each phase concludes with real-device feedback before moving to the next.
