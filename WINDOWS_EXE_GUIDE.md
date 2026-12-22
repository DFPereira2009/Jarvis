# Jarvis — Windows Desktop Executable & Distribution Guide

Jarvis is a local-first personal AI companion and knowledge graph memory application designed specifically for **Windows 10 / 11 (64-bit)**.

This guide provides end users and developers with everything needed to download, install, verify, upgrade, or locally build Jarvis desktop binaries.

---

## 1. Zero-Prerequisite End User Installation

You do **not** need Node.js, Git, npm, Python, Docker, or any command line tools to run Jarvis.

### Supported Installation Modes

| Mode | Artifact Name (v1.0.0 Example) | Best For | Storage Location |
| --- | --- | --- | --- |
| **Standard Setup** *(Recommended)* | `Jarvis-Setup-1.0.0-x64.exe` | Everyday Windows users | `%APPDATA%\Jarvis\data` |
| **Portable Edition** | `Jarvis-Portable-1.0.0-x64.exe` | USB flash drives, no-install folders, zero admin rights | `<Folder>\Jarvis-Data` next to the executable |

### Download Official Releases

Download the latest versioned installer or portable build from the [Jarvis GitHub Releases page](https://github.com/DFPereira2009/Jarvis/releases).

---

## 2. Standard Installation Walkthrough (`Jarvis-Setup-*.exe`)

1. **Download** `Jarvis-Setup-<version>-x64.exe` (e.g. `Jarvis-Setup-1.0.0-x64.exe`) and `SHA256SUMS.txt`.
2. *(Recommended)* **Verify Checksum** before running (see [Integrity Verification](#4-integrity-verification) below).
3. **Run the Installer:** Double-click the downloaded executable.
   - **SmartScreen Notice:** Because community open-source releases are distributed without an enterprise Authenticode certificate, Windows Defender SmartScreen may display *"Windows protected your PC"*.
   - Click **More info**, confirm the publisher, and click **Run anyway**.
4. **Setup Wizard Options:**
   - Default installation is **per-user** (does not prompt for UAC admin rights).
   - You can customize the target directory (default: `%LOCALAPPDATA%\Programs\Jarvis`).
   - Automatically installs **Start Menu** and optional **Desktop** shortcuts.
5. **Launch Jarvis:** Jarvis launches automatically and starts the local backend on `127.0.0.1`.
6. **First-Launch Hardware Detection:**
   - Read-only inspection of your CPU, RAM, GPU (CUDA / DirectML / CPU fallback), disk space, and OS TTS engine.
   - Complete the wizard to configure your preferred language, units, and privacy boundaries.

---

## 3. Portable Mode Walkthrough (`Jarvis-Portable-*.exe`)

1. **Download** `Jarvis-Portable-<version>-x64.exe`.
2. **Place in a Writable Directory:** Move the `.exe` to a dedicated directory where you have write permissions (e.g., `D:\Tools\Jarvis\` or a USB flash drive).
   - *Note:* Do not place the portable `.exe` inside `C:\Program Files\` or root `C:\` as Windows restricts writing data next to the executable.
3. **Run:** Double-click `Jarvis-Portable-<version>-x64.exe`.
4. **Data Isolation:** Jarvis automatically detects portable execution and creates a **`Jarvis-Data`** folder directly adjacent to the `.exe`. All configuration, SQLite memory, logs, device profiles, and window state reside inside `Jarvis-Data`.
5. **Safe Fallback:** If the execution directory is mounted read-only (such as a locked CD-ROM or write-protected USB), Jarvis safely falls back to `%APPDATA%\Jarvis\data` without crashing.

---

## 4. Integrity Verification (`SHA256SUMS.txt`)

Every release publishes cryptographic SHA-256 checksums in `SHA256SUMS.txt`.

Open Windows PowerShell and run:

```powershell
Get-FileHash .\Jarvis-Setup-1.0.0-x64.exe -Algorithm SHA256
```

Compare the output hash against the corresponding line in `SHA256SUMS.txt` published alongside the release (example format shown below—do **not** compare against these placeholder hashes):

```text
<64-hex-sha256-from-release-SHA256SUMS.txt>  Jarvis-Setup-1.0.0-x64.exe
<64-hex-sha256-from-release-SHA256SUMS.txt>  Jarvis-Portable-1.0.0-x64.exe
```

If the hashes match, the binary has not been altered or corrupted in transit.

---

## 5. Upgrades, Backups & Uninstallation

- **Upgrading (Installed NSIS Edition):** Use **Settings → Updates** inside Jarvis to check GitHub Releases, verify checksums, download, and explicitly authorize installation & restart—or manually run the newer setup executable. All user configuration, encrypted secrets, and SQLite memory in `%APPDATA%\Jarvis` are preserved. *(End-to-end auto-updating awaits validation with two real packaged Windows releases.)*
- **Upgrading (Portable Edition):** Portable builds detect portable mode and link directly to GitHub Releases for manual replacement; they never overwrite a running executable.
- **Backing Up:** Navigate to **Settings → Storage & Backup → Create Local Backup**, or make a copy of `%APPDATA%\Jarvis\data` (installed) or `Jarvis-Data` (portable).
- **Uninstalling:** Go to Windows **Settings → Apps → Installed apps → Jarvis → Uninstall** (or run `Uninstall Jarvis.exe` in the application folder).
  - The uninstaller cleanly removes all application binaries, shortcuts, and registry entries.
  - In accordance with native Windows standards, `%APPDATA%\Jarvis` is **preserved** so you do not lose your personal knowledge graph data. You can delete that folder manually if you desire a 100% complete wipe.

---

## 6. Building Windows Binaries From Source (Developers)

### Requirements

- **Windows 10 / 11 (64-bit)**
- **Node.js 22 LTS** or newer (built-in `node:sqlite` support)
- **Git**
- **npm** (clean `package-lock.json` included, zero `--legacy-peer-deps` needed)

### Build Commands

```bash
# Clone repository
git clone https://github.com/DFPereira2009/Jarvis.git
cd Jarvis

# Install dependencies (reproducible clean install)
npm ci
npm --prefix electron ci

# Build both NSIS Setup and Portable executables
npm run build:win
```

Or double-click **`build-windows.bat`** in File Explorer.

Outputs are generated in `electron/dist-installer/`:
- `Jarvis-Setup-<version>-x64.exe`
- `Jarvis-Portable-<version>-x64.exe`
- `SHA256SUMS.txt`

### Automated Staging Validation (Cross-Platform)

To test the bundle integrity without compiling Windows binaries (works on Linux/macOS/Windows):

```bash
npm run build:electron:prepare
```

This compiles Vite, bundles the Express backend via esbuild, verifies that zero Vite imports leaked into production, and stages `electron/server-runtime/node_modules/` via `npm ci --omit=dev`.

---

## 7. CI/CD Release Automation & Channels

Jarvis uses GitHub Actions workflows for deterministic builds:

- **`.github/workflows/ci.yml`**: Runs on every pull request and push to `main` across Node 22 (lint, build, unit/electron tests).
- **`.github/workflows/build-windows.yml`**: Triggers on version tag pushes (e.g. `v1.0.0` or `v1.0.0-beta.1`) and manual dispatch.
  - Enforces strict SemVer version parity between `package.json`, `electron/package.json`, and the git tag.
  - Builds on `windows-latest`.
  - Runs automated PowerShell release smoke tests (`scripts/test-windows-release.ps1`).
  - Publishes to GitHub Releases with release notes extracted from `CHANGELOG.md` via `scripts/prepare-release-notes.mjs`.

### Release Channels

- **🌟 Stable Release** (e.g. `v1.0.0`): Marked as latest release on GitHub.
- **🧪 Pre-release** (e.g. `v1.0.0-beta.1`, `v1.0.0-rc.1`): Flagged as prerelease (`prerelease: true`, `make_latest: false`), allowing community testing without overwriting the stable download badge.

---

## 8. Technical Reference & Further Reading

For deep architectural documentation on Electron sandbox security, IPC channels, SQLite persistence, and 3D printer adapters, refer to:
- [Windows Desktop Architecture & Release Guide](docs/windows-desktop.md)
- [System Architecture](docs/architecture.md)
- [Knowledge Graph Memory & Research](docs/memory-and-research.md)
- [3D Printer Integration Architecture](docs/printer-integration.md)
- [3D Print Studio Architecture](docs/3d-print-studio.md)
