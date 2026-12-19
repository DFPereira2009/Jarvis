# Jarvis — Windows Desktop & `.exe` Installer Guide

Jarvis ships with an automated **Electron 35 + `electron-builder`** packaging pipeline (`scripts/build-electron.mjs`, `electron/electron-builder.yml`, `build-windows.bat`, and `.github/workflows/build-windows.yml`) that bundles the React frontend, compiled Express backend, and minimal production server dependencies into a standalone Windows x64 application—requiring **no external Node.js installation** on end-user PCs.

---

## Launching Jarvis in Desktop Mode

- **Desktop development mode (Backend + Vite HMR + Electron window):**

  ```bash
  npm run dev:desktop
  ```

- **Local production desktop mode (built `dist/` + `dist-server/server.mjs`, without Vite):**

  ```bash
  npm run build
  npm run start:desktop
  ```

- **Optional browser-only debugging server:**

  ```bash
  npm run dev:browser
  ```

- **Desktop & packaging automated test suite:**

  ```bash
  npm run test:electron
  ```

---

## Option 1 — Build the Windows `.exe` Installer on Windows 10 / 11

1. Clone or copy the repository onto a Windows 10/11 machine.
2. Install **Node.js 22 LTS** from [nodejs.org](https://nodejs.org).
3. Double-click **`build-windows.bat`** or run one of the following scripts in PowerShell / Terminal:
   - `npm run build:win` — generates both the **NSIS installer** and **Portable `.exe`**
   - `npm run build:win:nsis` — generates only the **NSIS installer** (with Desktop & Start Menu shortcuts)
   - `npm run build:win:portable` — generates only the standalone **Portable `.exe`**
   - `npm run build:electron:prepare` — validates the production UI/server bundles and stages `electron/server-runtime/` without packaging

4. Output artifacts appear in **`electron/dist-installer/`**:
   - `Jarvis-Setup-1.0.0-x64.exe` — NSIS installer (Start Menu shortcut, Desktop shortcut, install directory selection, uninstaller)
   - `Jarvis-Portable-1.0.0-x64.exe` — single-file portable executable
   - `SHA256SUMS.txt` — SHA-256 verification checksums

### What the Automated Build Pipeline Verifies

- Compiles the frontend via Vite (`dist/`) and bundles `server.ts` via `esbuild` (`dist-server/server.mjs`).
- Checks that `dist-server/server.mjs` contains **zero static `vite` imports**, ensuring Vite is never required at runtime in production.
- Verifies all modular Electron files (`main.cjs`, `preload.cjs`, `security.cjs`, `ipc-handlers.cjs`, `backend-manager.cjs`, `window-state.cjs`, splash/error pages) and checks that `preload.cjs` stays sandbox-safe.
- Validates the multi-resolution Windows icon at `electron/assets/icon.ico`.
- Stages production-only backend dependencies (`@google/genai`, `dotenv`, `express`, `qrcode`, `ws`) inside `electron/server-runtime/` synced to `package.json`.
- Packages x64 Windows binaries and writes `SHA256SUMS.txt`.

---

## Option 2 — Build in the Cloud via GitHub Actions

1. Push the repository to GitHub.
2. Open **Actions → Build Jarvis Windows EXE → Run workflow** (or push a tag such as `v1.0.0`).
3. Download the **`jarvis-windows-exe`** workflow artifact containing the installer `.exe`, portable `.exe`, and `SHA256SUMS.txt`.

---

## Local Data Directory & Environment Variables

- **User data path**: Persistent application state (SQLite memory graph database, local store JSON, logs, backups, and `window-state.json`) lives under `%APPDATA%\Jarvis\data\` (legacy `OpenJarvis` data directories are detected automatically).
- **Optional Gemini Cloud Fallback**: Configure `GEMINI_API_KEY` in your Windows user environment or local `.env` before launching if you want optional cloud routing when local Ollama models are unavailable.

---

## Related Documentation

- [System Architecture](./architecture.md)
- [Memory Graph & Internet Research](./memory-and-research.md)
- [Creality Printer Integration](./printer-integration.md)
