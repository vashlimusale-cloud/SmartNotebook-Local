# SmartNotebook (Local)

Windows authoritative local smartboard + Android LAN writing pad (Option B: dedicated pad + full toolbar). No screen mirroring, no remote desktop, no internet required for writing.

> **Current stage:** Phase 0 — From-Scratch Setup & Real LAN Spike. See [docs/ROADMAP.md](docs/ROADMAP.md) and [docs/PHASE0_NOTES.md](docs/PHASE0_NOTES.md).

## Monorepo Layout
- `packages/shared-protocol` — Zod-validated event protocol, world/screen coordinate transforms, deduplication + sequence tracker, `perfect-freehand` helpers, authoritative document reducer, and unit tests.
- `apps/desktop` — Desktop smartboard canvas (React + Konva.js + `perfect-freehand`) + toggleable latency HUD + QR pairing modal + Node HTTP/WebSocket host server (`server/`).
- `apps/phone` — Android phone writing-pad PWA (React + Konva.js + `perfect-freehand`) with full Phase 0 toolbar and unacked outbox retry queue.
- `docs/` — Roadmap (`ROADMAP.md`) and Phase 0 engineering/TLS/firewall notes (`PHASE0_NOTES.md`).

## Quick Start (Windows Laptop)
```powershell
pnpm install
pnpm build
pnpm test
pnpm start
```

The host prints:
- Laptop URL: `http://localhost:4321`
- Detected LAN URL(s): `http://<LAN-IP>:4321/phone?token=<one-time-token>`
- ASCII QR code in the terminal (and a live QR modal inside the desktop app).

To override the auto-detected LAN IP (e.g., if switching between Wi-Fi and Windows Mobile Hotspot):
```powershell
$env:SMARTNOTEBOOK_HOST_IP = "192.168.137.1"
pnpm start
```

## Windows Firewall
Allow TCP port `4321` on your **Private** network profile (Administrator PowerShell):
```powershell
New-NetFirewallRule -DisplayName "SmartNotebook Local Phase 0 (TCP 4321)" `
  -Direction Inbound -Action Allow -Protocol TCP -LocalPort 4321 -Profile Private
```
