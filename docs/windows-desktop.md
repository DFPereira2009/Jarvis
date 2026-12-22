# Jarvis — Windows Desktop, Packaging & Release Guide

Jarvis uses **Electron 35 + `electron-builder`** (`scripts/build-electron.mjs`, `electron/electron-builder.yml`, `build-windows.bat`, and `.github/workflows/build-windows.yml`) to package the React frontend, bundled Express + SQLite backend, and minimal production server dependencies into standalone Windows x64 binaries. End users require **zero Node.js, Git, npm, or Python setup**.

---

## Installation & Runtime Modes

### 1. Standard Installed Mode (`Jarvis-Setup-${version}-x64.exe`)

- Per-user NSIS wizard (`perMachine: false`, `requestedExecutionLevel: asInvoker`, optional folder selection, Desktop + Start Menu shortcuts, `runAfterFinish: false`).
- Standard versioned installer name: `Jarvis-Setup-${version}-x64.exe` (e.g., `Jarvis-Setup-1.0.0-x64.exe`).
- Stores persistent application data (config, `secrets.vault.json`, SQLite memory, backups, device profiles, logs, and `window-state.json`) in `%APPDATA%\Jarvis\data\`.
- Upgrade-safe: re-running the installer updates binaries in-place while keeping user data intact.
- Uninstalling cleanly removes binaries and shortcuts while keeping `%APPDATA%\Jarvis` intact (`deleteAppDataOnUninstall: false`).

### 2. Portable Mode (`Jarvis-Portable-${version}-x64.exe`)

- Runs directly from any writable folder without installation or administrator rights.
- Standard versioned portable name: `Jarvis-Portable-${version}-x64.exe` (e.g., `Jarvis-Portable-1.0.0-x64.exe`).
- Detects `PORTABLE_EXECUTABLE_DIR` automatically and stores all application state and `window-state.json` inside **`<ExecutableFolder>\Jarvis-Data`**.
- Falls back safely to `%APPDATA%\Jarvis\data` only if the directory containing the executable is mounted read-only.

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
- **npm** (single package manager; no Bun, Yarn, or `--legacy-peer-deps` needed)

### Commands

```bash
npm ci
npm --prefix electron ci
npm run build:win
```

Or double-click **`build-windows.bat`** in File Explorer, or target a single output:

- `npm run build:win:nsis` → generates `electron/dist-installer/Jarvis-Setup-<version>-x64.exe` + `SHA256SUMS.txt`
- `npm run build:win:portable` → generates `electron/dist-installer/Jarvis-Portable-<version>-x64.exe` + `SHA256SUMS.txt`
- `npm run build:electron:prepare` → validates bundles and stages `electron/server-runtime/` on any OS without creating `.exe` binaries

> [!NOTE]
> If PowerShell blocks `npm` execution policy, use `npm.cmd` instead of `npm`, or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

### Automated Pre-Packaging Checks (`scripts/build-electron.mjs`)

1. Enforces **Node.js 22+**.
2. **Version Parity Check:** Asserts that root `package.json` version matches `electron/package.json` and any provided release tag or environment variable before packaging starts (no silent version overwrites).
3. Builds `dist/index.html` (Vite) and `dist-server/server.mjs` (esbuild).
4. Verifies `dist-server/server.mjs` has **zero static `vite` imports** and that every external npm package imported by the bundled server is present in `RUNTIME_DEPENDENCY_NAMES` (`@google/genai`, `dotenv`, `express`, `qrcode`, `ws`).
5. Validates all Electron main, preload (sandbox-safe), security, IPC, `updater.cjs`, and splash/error files plus `electron/assets/icon.ico`.
6. Stages production-only dependencies into `electron/server-runtime/node_modules` using a committed `package-lock.json` and `npm ci --omit=dev`.
7. Excludes developer workspaces (`data/`, `.env`, `config/`) via strict `files` and `extraResources` allowlists in `electron/electron-builder.yml`.
8. Publishes GitHub Releases updater configuration (`electron-updater`, `latest.yml`, and `*.blockmap` alongside `Jarvis-Setup-<version>-x64.exe`, `Jarvis-Portable-<version>-x64.exe`, and `SHA256SUMS.txt`).
9. Verifies binary sizes and generates `electron/dist-installer/SHA256SUMS.txt` referencing exact versioned artifact filenames.

---

## Automated Windows Smoke Testing

The repository provides an end-to-end Windows PowerShell smoke test suite at `scripts/test-windows-release.ps1` that executes during CI:

- **NSIS Silent Installation:** Verifies `/S /D=<dir>` installs without error or admin prompts.
- **Backend Contract Probe:** Boots the packaged backend and asserts `GET /api/health` returns `ok: true`, `status: 'ready'`, and `memoryEngine: 'sqlite-fts5'` without Ollama or external models.
- **Upgrade Data Preservation:** Creates canary configuration and secret files in `%APPDATA%\Jarvis\data`, runs an in-place upgrade, and verifies all canary data remains untouched.
- **Clean Uninstallation:** Runs the uninstaller `/S` and asserts application binaries are removed while user data in `%APPDATA%\Jarvis` is strictly preserved.
- **Portable Mode Isolation:** Runs the portable storage resolver and confirms data binds to `Jarvis-Data` adjacent to the executable.
- **Integrity Verification:** Computes SHA-256 hashes for all binaries and audits against `SHA256SUMS.txt`.

---

## Native Windows System Audio Mixer

When running in the Windows Electron desktop shell, `electron/audio-mixer.cjs` exposes real OS audio telemetry and controls to the Dashboard via `window.jarvisDesktop`:

- **Endpoints & Master Volume/Mute**: Uses Windows Core Audio (`IMMDeviceEnumerator`, `IAudioEndpointVolume`, `IMMNotificationClient`) to enumerate real `render` (playback) and `capture` (recording) endpoints, track active default devices, read/write master output volume and mute state, and push live hardware/device-change notifications to the UI.
- **Per-Application Sessions**: Enumerates active Windows audio sessions via `IAudioSessionManager2` / `ISimpleAudioVolume` with process display names, volume levels, and per-session mute toggles.
- **Default Device Switching**: Uses the Windows `IPolicyConfig` COM interface when exposed by the host OS build; if unavailable on a specific Windows version, capability flags report `setDefaultPlayback: false` / `setDefaultRecording: false` cleanly rather than failing silently.
- **Automated Verification Scope**: Unit tests in `electron/electron.test.cjs` verify IPC/preload validation, JSON-RPC worker framing, state normalization, change events, and unsupported fallback; live Windows hardware integration must be exercised on a Windows 10/11 desktop host.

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
4. GitHub Actions workflow **`.github/workflows/build-windows.yml`**:
   - Validates that git tag matches `package.json` and `electron/package.json`.
   - Runs `npm run lint`, `npm run build`, and `npm run test:all`.
   - Packages versioned `Jarvis-Setup-${version}-x64.exe` and `Jarvis-Portable-${version}-x64.exe`.
   - Executes `scripts/test-windows-release.ps1` on the `windows-latest` runner.
   - Computes and re-verifies `SHA256SUMS.txt`.
   - Runs `scripts/prepare-release-notes.mjs` to extract release notes from `CHANGELOG.md` with honest code-signing status.
   - Publishes the GitHub Release:
     - **Stable Releases** (e.g. `v1.0.0`): Published as latest (`make_latest: true`, `prerelease: false`).
     - **Pre-releases** (e.g. `v1.0.0-beta.1`): Flagged as prerelease (`make_latest: false`, `prerelease: true`).

Once published, the direct download URLs become:
- **Installer:** `https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Setup-1.0.0-x64.exe`
- **Portable:** `https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Portable-1.0.0-x64.exe`
- **Releases Page:** `https://github.com/DFPereira2009/Jarvis/releases`

You can also run manual test builds anytime without creating a tag via **GitHub → Actions → Build Jarvis Windows EXE → Run workflow**.

