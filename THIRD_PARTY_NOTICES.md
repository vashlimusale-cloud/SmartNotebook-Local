# Third-Party Notices

SmartNotebook uses only permissive open-source dependencies (MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC).

## JavaScript / TypeScript Dependencies
| Package | License | Purpose |
| --- | --- | --- |
| `react` / `react-dom` | MIT | Desktop & phone UI rendering |
| `konva` / `react-konva` | MIT | Committed world-space 2D canvas engine & `Transformer` |
| `perfect-freehand` | MIT | Smooth pressure/velocity ink outline generator |
| `rbush` / `@types/rbush` | MIT | R-tree spatial index for instant lasso & multi-select |
| `simplify-js` | BSD-2-Clause | Ramer-Douglas-Peucker simplification for offline smart shape recognition |
| `zod` | MIT | Runtime protocol message validation |
| `ws` | MIT | Low-latency WebSocket host server (`perMessageDeflate: false`, `TCP_NODELAY`) |
| `qrcode` | MIT | Local QR code generation (PNG data URL + terminal ASCII) |
| `lucide-react` | ISC | Clean UI iconography |
| `vite` / `@vitejs/plugin-react` | MIT | Fast build toolchain |
| `typescript` | Apache-2.0 | Static typing |
| `vitest` | MIT | Unit & integration testing |
| `node:sqlite` (Node.js 24 built-in) | MIT | Local SQLite WAL persistence for notebooks, devices, and sessions |

## Rust / Tauri 2 Dependencies (`apps/desktop/src-tauri`)
| Crate | License | Purpose |
| --- | --- | --- |
| `tauri` (v2) | MIT OR Apache-2.0 | Native Windows desktop host shell |
| `tauri-build` (v2) | MIT OR Apache-2.0 | Tauri build script & resource/context codegen |
| `serde` / `serde_json` | MIT OR Apache-2.0 | Typed serialization for Tauri IPC commands |
