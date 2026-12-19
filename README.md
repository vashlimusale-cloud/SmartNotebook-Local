# SmartNotebook (Local)

Windows authoritative local smartboard + Android LAN writing pad (Option B: dedicated pad + full toolbar). No screen mirroring, no remote desktop, no internet required for writing.

> **Current stage:** Phase 1 — Core Drawing MVP (`v0.1-phase1`). See [docs/ROADMAP.md](docs/ROADMAP.md), [docs/PHASE0_NOTES.md](docs/PHASE0_NOTES.md), and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Monorepo Layout
- `packages/shared-protocol` — Zod-validated event protocol, Pencil/Pen/Highlighter presets, Area Eraser splitting math, live cursor schemas, world/screen transforms, compact tuple batching, deduplication, and unit tests.
- `apps/desktop` — Desktop smartboard (React + Konva.js + dedicated 2D active-ink/cursor overlay) + SQLite/atomic-package Node LAN host (`server/`) + **Tauri 2 Windows shell (`src-tauri/`)**.
- `apps/phone` — Android phone writing-pad PWA (full Option B toolbar: Pen, Pencil, Highlighter, Stroke Eraser, Area Eraser, Pointer/Aim, Pan, width slider, persistent outbox replay queue).
- `docs/` — Roadmap and engineering notes.

## Quick Start (Windows Laptop)

### Option A: Launch Tauri 2 Native Windows App (Recommended for Phase 1)
```powershell
pnpm install
pnpm tauri:run
```
Or check/test the Rust shell independently:
```powershell
pnpm tauri:check
pnpm tauri:test
```

### Option B: Run Host Server + Browser UI
```powershell
pnpm build
pnpm test
pnpm start
```
Then open `http://localhost:4321` on the laptop and scan the live QR code in **Pair Phone** on your Android phone.

## Storage & Crash Recovery
- SQLite metadata database (`notebooks`, `paired_devices`, `sessions`) with `WAL` + `synchronous=FULL` at `.smartnotebook-data/smartnotebook.sqlite` (or Tauri `app_data_dir` when launched via Tauri 2).
- Each notebook is stored as a versioned package (`manifest.json`, `document.json`, `journal.jsonl`, `assets/`, `previews/`) using atomic writes (`tmp -> fsync -> rename`).
- Committed operations are `fsync`'d to `journal.jsonl` before `ack` is returned. On restart after a forced kill, uncompacted entries are automatically replayed and the desktop top bar displays **`Recovered`**.
- The active notebook is **never auto-deleted**.

## Windows Firewall (Single Port `4321`)
Run in **Administrator PowerShell** (switch network profile to **Private** first if possible):
```powershell
New-NetFirewallRule -DisplayName "SmartNotebook Local (TCP 4321)" `
  -Direction Inbound -Action Allow -Protocol TCP -LocalPort 4321 -Profile Private
```
