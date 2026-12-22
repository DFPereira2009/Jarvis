<div align="center">

<img src="./public/icon.svg" alt="Jarvis Logo" width="84" height="84" />

# Jarvis

**Local-First Personal AI Desktop Application for Windows**

Install and launch Jarvis like any Windows desktop app — **no Node.js, Git, Python, terminal commands, or external database required**.

[![Download Windows Installer](https://img.shields.io/badge/Download-Jarvis--Setup--1.0.0--x64.exe-0ea5e9?style=for-the-badge)](https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Setup-1.0.0-x64.exe)
[![Download Portable](https://img.shields.io/badge/Portable-Jarvis--Portable--1.0.0--x64.exe-10b981?style=for-the-badge)](https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Portable-1.0.0-x64.exe)
[![All Releases](https://img.shields.io/badge/GitHub-Releases-1e293b?style=for-the-badge)](https://github.com/DFPereira2009/Jarvis/releases)

[![License: MIT](https://img.shields.io/badge/License-MIT-38bdf8.svg)](./LICENSE)
[![Platform: Windows 10/11 x64](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0ea5e9.svg)](./WINDOWS_EXE_GUIDE.md)
[![Version](https://img.shields.io/badge/Version-1.0.0-0284c7.svg)](./CHANGELOG.md)
[![CI](https://img.shields.io/badge/CI-Lint%20%2B%20Tests%20%2B%20Build-10b981.svg)](./.github/workflows/ci.yml)

</div>

---

Jarvis combines hardware-adaptive AI routing, a persistent **SQLite + FTS5 knowledge graph memory**, hardened web research, multi-agent approval controls, and optional **LAN 3D printer integration** (Klipper / Moonraker, OctoPrint, Creality Stock LAN) inside a dedicated Windows desktop window.

> [!NOTE]
> Looking for a published build? Visit the [Jarvis Releases page](https://github.com/DFPereira2009/Jarvis/releases) or read the comprehensive [Windows Executable Guide](./WINDOWS_EXE_GUIDE.md). If the repository maintainer has not published a tagged release yet, see [How Maintainers Publish a Release](./docs/windows-desktop.md#publishing-an-official-release) or [Build From Source](#3-build-from-source-developers).

---

## Choose Your Installation Mode

| Mode | Download / Command | Best For | Where Data Is Saved |
| --- | --- | --- | --- |
| **1. Standard Windows Installer** *(Recommended)* | [`Jarvis-Setup-1.0.0-x64.exe`](https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Setup-1.0.0-x64.exe) | Everyday Windows 10 / 11 users | `%APPDATA%\Jarvis\data` *(preserved across updates and uninstalls)* |
| **2. Portable Windows Edition** | [`Jarvis-Portable-1.0.0-x64.exe`](https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Portable-1.0.0-x64.exe) | USB drives, no-install folders, zero admin rights | `Jarvis-Data` folder right next to `Jarvis-Portable-1.0.0-x64.exe` |
| **3. Source Build (Developers)** | `npm run dev:desktop` | Contributors editing React / Node / Electron code | `./data` in workspace (or OS AppData in production preview) |

---

## 1. Install Jarvis on Windows (Recommended for Users)

You do **not** need Node.js, npm, Git, Python, or a command prompt.

1. Download **`Jarvis-Setup-1.0.0-x64.exe`** from [GitHub Releases](https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Setup-1.0.0-x64.exe).
2. Double-click **`Jarvis-Setup-1.0.0-x64.exe`** to start the Windows Setup Wizard.
   - *SmartScreen notice:* Because open-source community releases are currently unsigned, Windows Defender SmartScreen may show *"Windows protected your PC"*. Click **More info → Run anyway** after verifying the file hash against `SHA256SUMS.txt` on the Releases page (`Get-FileHash .\Jarvis-Setup-1.0.0-x64.exe -Algorithm SHA256`).
3. Choose your installation folder (per-user install by default; administrator elevation is optional) and finish installation.
4. Launch **Jarvis** from the **Start Menu** or **Desktop shortcut**.
5. Complete the **First-Launch Setup Wizard**:
   - Inspects your OS, CPU, RAM, GPU, disk space, voice engine, and optional Ollama runtime **read-only**.
   - Lets you pick your preferred language, units, AI privacy policy, and optional LAN permissions.
   - Works out of the box even without Ollama or internet access; you can add optional API keys anytime in **Settings → API Keys & Secrets**.

### Updating, Backing Up, and Uninstalling

- **Updating (Installed NSIS Edition):** Open **Settings → Updates** (or click the compact update indicator in the top bar) to check GitHub Releases (`DFPereira2009/Jarvis`), read release notes, download with integrity verification, cancel before installing, and explicitly authorize installation & restart. Your configuration, encrypted secrets vault, and SQLite memory in `%APPDATA%\Jarvis` are kept intact. *(Note: end-to-end auto-updating requires validation with two real packaged Windows releases.)*
- **Updating (Portable Edition):** Portable builds detect portable execution honestly and open the official GitHub Releases page for manual replacement—they never overwrite a running executable or pretend in-place NSIS updates ran.
- **Backing Up:** Open **Settings → Storage & Backup → Create Local Backup** (or export a sanitized config JSON without secrets). Backups are stored inside your `backups` folder.
- **Uninstalling:** Open Windows **Settings → Apps → Installed apps → Jarvis → Uninstall**. The uninstaller removes application binaries and shortcuts while keeping `%APPDATA%\Jarvis` safe so you never lose your memory database by accident (delete that folder manually only if you want a full wipe).

---

## 2. Portable Mode (No Installation Required)

1. Download **`Jarvis-Portable-1.0.0-x64.exe`** from [GitHub Releases](https://github.com/DFPereira2009/Jarvis/releases/latest/download/Jarvis-Portable-1.0.0-x64.exe).
2. Move **`Jarvis-Portable-1.0.0-x64.exe`** into any writable folder (for example `D:\Apps\Jarvis\` or a USB SSD—avoid read-only folders like `C:\Program Files`).
3. Double-click **`Jarvis-Portable-1.0.0-x64.exe`**.
4. Jarvis automatically creates a **`Jarvis-Data`** folder next to the executable containing your `config`, `database` (SQLite memory), `backups`, `logs`, `devices`, and `window-state.json`. Move the folder to another Windows PC and your workspace moves with it.

---

## System Requirements & Compatibility

| Component | Minimum | Recommended | Notes |
| --- | --- | --- | --- |
| **Operating System** | Windows 10 (64-bit, build 19041+) | Windows 11 (64-bit) | 64-bit (`x64`) architecture required. |
| **Processor** | 4-core x86_64 CPU | 8+ core modern x86_64 CPU | Higher core counts improve local inference and FTS5 indexing. |
| **Memory (RAM)** | 8 GB | 16 GB – 32 GB+ | Required RAM scales with any local AI models you choose to run. |
| **Graphics (GPU)** | Not required (CPU mode supported) | NVIDIA CUDA or AMD/Intel DirectML GPU (8+ GB VRAM) | Optional; detected automatically and used for local model recommendations. |
| **Disk Space** | ~450 MB for Jarvis + user data | 10 GB+ free if storing local LLM models | Core app stays lightweight; Ollama model weights are stored separately by Ollama. |
| **Internet** | Optional | Broadband for cloud AI / web search | Core workspace, memory, optimization, and local Ollama work completely offline. |
| **Ollama** | Optional | Ollama installed locally | Never required at launch and never auto-downloads huge models without permission. |

---

## Troubleshooting (End Users)

- **Windows SmartScreen says "Windows protected your PC"**: Click **More info → Run anyway** (or verify `Get-FileHash .\Jarvis-Setup-x64.exe -Algorithm SHA256` against `SHA256SUMS.txt` on the release page).
- **Windows Firewall prompts on first launch**: Jarvis binds locally to `127.0.0.1` by default. Allow Private network access only if you enable the optional Android LAN Companion or LAN 3D printer discovery.
- **No local AI models detected**: Install [Ollama](https://ollama.com) and pull a model that matches the tier shown in your Setup Wizard, or configure an optional cloud provider (**OpenRouter**, **NVIDIA NIM**, or **Google Gemini**) under **Settings → API Keys & Secrets** and switch models directly from the HUD quick model selector.
- **Portable `.exe` did not create `Jarvis-Data` next to the file**: Make sure the folder containing `Jarvis-Portable-x64.exe` is writable (Windows protects `Program Files` and certain system folders; move it to Desktop, Documents, or another drive).

---

## Key Capabilities

- **Adaptive Multi-User Architecture**: Neutral defaults with a 6-layer configuration engine (`appDefaults → osDefaults → installDefaults → jarvis.config.json → env → runtime`), schema migrations, automatic corruption recovery, and AES-256-GCM encrypted local credentials.
- **Local & Cloud AI Providers**: Hardware-adaptive **Ollama** local inference alongside optional **OpenRouter**, **NVIDIA NIM**, and **Google Gemini** adapters, with a quick model selector directly in the main HUD.
- **SQLite + FTS5 Knowledge Graph**: Temporal entities and relationships, synonym normalization, contradiction detection, BM25 + semantic retrieval, and portable backups.
- **Hardened Internet Research**: Structured search intent gate (keeping offline hardware/local queries local), **SearXNG**, **Wikipedia**, **Brave Search**, **Tavily**, and **LangSearch** (REST API & hosted MCP Streamable HTTP) adapters, source quality grading, safe clickable citations, and private-network/SSRF/redirect protections.
- **3D Print Studio & Printer Control**: Build plate layout editor, model discovery, external slicer integration, and capability-based LAN adapters for **Klipper / Moonraker**, **OctoPrint**, and **Creality Stock LAN** on RFC 1918 networks with explicit confirmation checks.
- **Native Windows Integration**: Persistent multi-monitor window bounds, system tray menu, native toast notifications, Windows Core Audio mixer bridge, GitHub Releases updater (NSIS), single-instance lock, and clean child-process shutdown.

---

## 3. Build From Source (Developers)

### Prerequisites

- **Node.js 22 LTS** or newer (required for built-in `node:sqlite`)
- **Git**

### Setup & Run

```bash
git clone https://github.com/DFPereira2009/Jarvis.git
cd Jarvis
npm ci
npm --prefix electron ci
```

> [!TIP]
> **Windows PowerShell note:** If PowerShell blocks `npm` scripts with *"running scripts is disabled on this system"*, either use **`npm.cmd`** (e.g. `npm.cmd ci`, `npm.cmd run dev:desktop`) or run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

### Common Developer Commands

| Command | Purpose |
| --- | --- |
| `npm run dev:desktop` | Starts backend + Vite HMR, waits for `/api/health`, and opens the native Electron desktop window. |
| `npm run build` | Builds frontend (`dist/`) and bundles production backend (`dist-server/server.mjs`). |
| `npm run start:desktop` | Launches Electron against the compiled production bundle (without Vite). |
| `npm run dev:browser` | Optional browser-only dev server for quick UI inspection. |
| `npm run build:win` | Builds both **`Jarvis-Setup-<version>-x64.exe`** and **`Jarvis-Portable-<version>-x64.exe`** plus **`SHA256SUMS.txt`** on Windows. |
| `npm run build:win:nsis` | Builds only the NSIS installer on Windows. |
| `npm run build:win:portable` | Builds only the Portable executable on Windows. |
| `npm run build:electron:prepare` | Validates bundles, runtime dependencies, and stages `electron/server-runtime/` (cross-platform). |
| `npm run verify` | Runs TypeScript checks (`tsc --noEmit`), production build, all 16 test suites (`npm run test:all`), and Electron staging validation. |

You can also double-click **`build-windows.bat`** on Windows to execute the automated `.exe` build script.

---

## Documentation

- [Windows Executable & Distribution Guide](./WINDOWS_EXE_GUIDE.md)
- [Windows Desktop Architecture & Release Details](./docs/windows-desktop.md)
- [System Architecture](./docs/architecture.md)
- [Memory Graph & Internet Research](./docs/memory-and-research.md)
- [Universal 3D Printer Integration](./docs/printer-integration.md)
- [Contributing Guidelines](./CONTRIBUTING.md)
- [Security Policy](./SECURITY.md)
- [Changelog](./CHANGELOG.md)

---

## License

Released under the [MIT License](./LICENSE).
