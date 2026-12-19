# Jarvis — Windows Desktop, Packaging & Release Guide

Jarvis uses **Electron 35 + `electron-builder`** (`scripts/build-electron.mjs`, `electron/electron-builder.yml`, `build-windows.bat`, and `.github/workflows/build-windows.yml`) to package the React frontend, bundled Express + SQLite backend, and minimal production server dependencies into standalone Windows x64 binaries. End users require **zero Node.js, Git, npm, or Python setup**.

---

## Installation & Runtime Modes

### 1. Standard Installed Mode (`Jarvis-Setup-x64.exe`)

- Per-user NSIS wizard (`perMachine: false`, `requestedExecutionLevel: asInvoker`, optional folder selection, Desktop + Start Menu shortcuts, `runAfterFinish: true`).
- Stores persistent application data (config, `secrets.vault.json`, SQLite memory, backups, device profiles, logs, and `window-state.json`) in `%APPDATA%\Jarvis\data\`.
- Uninstalling removes binaries and shortcuts while keeping `%APPDATA%\Jarvis` intact (`deleteAppDataOnUninstall: false`).

### 2. Portable Mode (`Jarvis-Portable-x64.exe`)

- Runs directly from any writable folder without installation or administrator rights.
- Detects `PORTABLE_EXECUTABLE_DIR` automatically and stores all application state and `window-state.json` inside **`<ExecutableFolder>\Jarvis-Data`**.
- Falls back safely to `%APPDATA%\Jarvis\data` only if the directory containing `Jarvis-Portable-x64.exe` is read-only.

### 3. Developer Modes

- **Desktop HMR mode:** `npm run dev:desktop` (or `npm.cmd run dev:desktop` in restricted PowerShell).
- **Local production preview:** `npm run build` followed by `npm run start:desktop`.
- **Optional browser-only server:** `npm run dev:browser`.

---

## Building Windows `.exe` Installers Locally

### Prerequisites (Developers Only)

- **Windows 10 / 11 (x64)**
- **Node.js 22 LTS** or newer (native `node:sqlite` support)
- **Git**

### Commands

```bash
npm install --legacy-peer-deps
npm --prefix electron install
npm run build:win
```

Or double-click **`build-windows.bat`** in File Explorer, or target a single output:

- `npm run build:win:nsis` → generates `electron/dist-installer/Jarvis-Setup-x64.exe` + `SHA256SUMS.txt`
- `npm run build:win:portable` → generates `electron/dist-installer/Jarvis-Portable-x64.exe` + `SHA256SUMS.txt`
- `npm run build:electron:prepare` → validates bundles and stages `electron/server-runtime/` on any OS without creating `.exe` binaries

> [!NOTE]
> If PowerShell blocks `npm` execution policy, use `npm.cmd` instead of `npm`, or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

### Automated Pre-Packaging Checks (`scripts/build-electron.mjs`)

1. Enforces **Node.js 22+**.
2. Builds `dist/index.html` (Vite) and `dist-server/server.mjs` (esbuild).
3. Verifies `dist-server/server.mjs` has **zero static `vite` imports** and that every external npm package imported by the bundled server is present in `RUNTIME_DEPENDENCY_NAMES` (`@google/genai`, `dotenv`, `express`, `qrcode`, `ws`).
4. Validates all Electron main, preload (sandbox-safe), security, IPC, and splash/error files plus `electron/assets/icon.ico`.
5. Syncs `electron/package.json` version with root `package.json` and stages production-only dependencies into `electron/server-runtime/node_modules`.
6. Excludes developer workspaces (`data/`, `.env`, `config/`) via strict `files` and `extraResources` allowlists in `electron/electron-builder.yml`.
7. Verifies binary sizes and generates `electron/dist-installer/SHA256SUMS.txt`.

---

## Publishing an Official Release (Maintainers) {#publishing-an-official-release}

GitHub Actions automatically builds, verifies, checksums, and publishes Windows installers on Windows runners (`windows-latest`):

1. Update the version in `package.json` and `electron/package.json` (for example `1.0.0`) and add matching notes under `## [1.0.0]` in `CHANGELOG.md`.
2. Run local verification and dry-run release notes generation:
   ```bash
   npm run verify
   node scripts/prepare-release-notes.mjs --skip-artifacts --tag v1.0.0
   ```
3. Commit your changes and push a version tag matching `package.json`:
   ```bash
   git tag v1.0.0
   git push origin main v1.0.0
   ```
4. GitHub Actions workflow **`.github/workflows/build-windows.yml`** runs on `windows-latest`:
   - Installs dependencies, runs `npm run lint`, `npm run build`, and `npm run test:all`
   - Packages `Jarvis-Setup-x64.exe` and `Jarvis-Portable-x64.exe`
   - Verifies binary SHA-256 hashes and generates `release-notes.md` from `CHANGELOG.md`
   - Publishes the GitHub Release with `Jarvis-Setup-x64.exe`, `Jarvis-Portable-x64.exe`, and `SHA256SUMS.txt`

Once published, the direct download URLs become:
- **Installer:** `https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Setup-x64.exe`
- **Portable:** `https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Portable-x64.exe`
- **Releases Page:** `https://github.com/DFPereira2009/Jarvis/releases`

You can also run manual test builds anytime without creating a tag via **GitHub → Actions → Build Jarvis Windows EXE → Run workflow**.
