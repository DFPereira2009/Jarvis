# Jarvis — Windows `.exe` Installer Build Guide

The repository includes an automated **Electron + electron-builder** packaging pipeline (`scripts/build-electron.mjs`, `electron/electron-builder.yml`, `build-windows.bat`, and `.github/workflows/build-windows.yml`) plus **PWA** install support.

## Launching Jarvis as a Desktop Application

- **Desktop development mode (Backend + Vite HMR + dedicated Electron window):**
  - `npm run dev:desktop` (or `npm run desktop`)
- **Desktop production preview (packaged `dist/` + `dist-server/`, no Vite):**
  - `npm run build && npm run start:desktop`
- **Optional browser-only debugging mode:**
  - `npm run dev:browser`
- **Electron & desktop packaging test suite:**
  - `npm run test:electron`

## Option 1 — Build the Windows `.exe` Installer automatically on Windows

1. Transfer or clone the repository onto a Windows 10/11 PC.
2. Install **Node.js LTS** (18+) from <https://nodejs.org>.
3. Double-click **`build-windows.bat`** — or run one of the npm scripts in PowerShell/CMD:
   - `npm run build:win` — generates both the **NSIS installer** and **Portable `.exe`**
   - `npm run build:win:nsis` — generates only the NSIS installer
   - `npm run build:win:portable` — generates only the Portable `.exe`
   - `npm run build:electron:prepare` — validates the server/UI bundle and stages `electron/server-runtime` without packaging
4. Generated files appear in **`electron/dist-installer/`**:
   - `Jarvis-Setup-1.0.0-x64.exe` (NSIS installer with Desktop & Start Menu shortcuts)
   - `Jarvis-Portable-1.0.0-x64.exe` (standalone portable executable)
   - `SHA256SUMS.txt` (SHA-256 verification hashes)

### What the build script automates
- Installs dependencies and runs `npm run build` (`vite build` + `esbuild server.ts`).
- Verifies `dist/index.html`, validates all modular Electron files + sandbox-safe `preload.cjs`, and checks `dist-server/server.mjs` contains **no static `vite` imports**.
- Verifies or generates the Windows multi-size icon at `electron/assets/icon.ico`.
- Stages a minimal production-only `electron/server-runtime/` synced to root `package.json` versions (`@google/genai`, `dotenv`, `express`, `qrcode`, `ws`).
- Packages the x64 Windows binaries using `electron/electron-builder.yml` and computes `SHA256SUMS.txt`.

## Option 2 — Build in the cloud via GitHub Actions (no Windows required)

1. Push this repository to GitHub.
2. Open **Actions → Build Jarvis Windows EXE → Run workflow** (or push a tag like `v1.0.0`).
3. Download the **`jarvis-windows-exe`** artifact containing the `.exe` installer, portable `.exe`, and `SHA256SUMS.txt`.

## Local data & optional Gemini key

- Desktop state (memories, tasks, permissions, printer profiles, audit log, backups) is stored under `%APPDATA%\Jarvis\data\` (existing legacy data folders are detected automatically).
- To enable optional Gemini cloud fallback on desktop, set `GEMINI_API_KEY` in your Windows environment before launching Jarvis.

## Option 3 — Install immediately as a PWA

Open Jarvis in **Chrome** or **Edge** (Windows/Android) and click **Install** in the top bar (or use the browser's *Install App* menu).

## Creality Ender 3 V3 KE — Protocol & Third-Party Attribution

The Creality Ender 3 V3 KE stock-firmware adapter communicates directly over trusted local networks using HTTP port `80` (`/info`), WebSocket port `9999` (JSON telemetry & heartbeat), and optional Nebula camera MJPEG stream port `8080` (`/?action=stream`) — with **no root access** and **no firmware modification**.

Protocol research referenced the documented behavior of [`Theralley/orca-creality-agents`](https://github.com/Theralley/orca-creality-agents) (licensed under **AGPL-3.0**). No code from that repository was copied into Jarvis; our standalone TypeScript adapter is implemented independently from scratch.

### Optional Read-Only Live Printer Test

Never run automated write commands against a physical printer. To run an opt-in **read-only** live diagnostic check on your local LAN:

```bash
CREALITY_LIVE_IP=192.168.1.50 npm run test:printer:live
```
