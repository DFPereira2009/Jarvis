# Changelog

All notable changes to **Jarvis** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **LangSearch Web Intelligence Integration**: Official REST API (`POST https://api.langsearch.com/v1/web-search`) and hosted MCP Streamable HTTP (`POST https://mcp.langsearch.com/mcp`, tool `web_search`), freshness/domain filters, full-text extraction reuse, live connection testing, safe clickable citations (`SafeRichText`), and encrypted `langsearchApiKey` storage in `SecretStore`.
- **Native GitHub Releases Updater**: `electron/updater.cjs`, `Settings → Updates` UI, compact top-bar update indicator, `electron-updater` GitHub provider config, `latest.yml` + `*.blockmap` release workflow enforcement, SHA-256/SHA-512 verification, download cancellation, explicit install confirmation, downgrade guard in `prepare-release-notes.mjs`, and honest portable/dev mode handling. *(Pending end-to-end validation with two real packaged Windows releases.)*
- **AI Provider Expansion & Reliability**: OpenRouter and NVIDIA NIM adapters with served model identity reporting, HTTP `402` insufficient-credits handling, abort listener cleanup, HUD Quick Model Selector, and offline hardware telemetry routing protection.
- **3D Print Studio & Native Windows Audio Mixer**: Build plate editor, model catalog discovery, external slicer integration, and Windows Core Audio COM mixer bridge.

### Fixed
- Synced `electron/package-lock.json` with `electron-updater` so `npm --prefix electron ci` succeeds in CI and Windows release workflows.
- Corrected cloud model metadata (`sizeGb`/`vramRequiredGb` reported as `0`) and unprobed provider summary status.
- Updated public documentation (`README.md`, `WINDOWS_EXE_GUIDE.md`, `docs/windows-desktop.md`, `docs/memory-and-research.md`) to match actual code and release scripts.

## [1.0.0] - 2026-12-19

### Added
- **Dedicated Windows Desktop & Distribution (`Jarvis-Setup-1.0.0-x64.exe` & `Jarvis-Portable-1.0.0-x64.exe`)**:
  - Zero-prerequisite Windows x64 NSIS installer with Start Menu & Desktop shortcuts, optional custom install directory, per-user elevation-free defaults, and non-destructive uninstall preserving `%APPDATA%\Jarvis`.
  - Self-contained Portable mode (`Jarvis-Portable-1.0.0-x64.exe`) storing configuration, SQLite memory, backups, logs, and `window-state.json` inside `<ExecutableFolder>\Jarvis-Data`.
  - Automated GitHub Actions Windows packaging, bundled server import auditing, `SHA256SUMS.txt` verification, and tag-triggered GitHub Releases.
  - Modular Electron 35 main process with single-instance lock, multi-monitor window bounds, tray menu, native toast notifications, hardened `contextBridge` preload, and `/api/health`-gated splash/recovery UI.
- **Universal Multi-User & Hardware-Adaptive Configuration**:
  - Read-only detection for OS, CPU, RAM, GPU/VRAM/acceleration backends (CUDA, DirectML, ROCm, Metal, OpenVINO, CPU fallback), disk space, OS TTS voice engines, and optional Ollama runtimes.
  - First-launch Setup Wizard, 6-layer config hierarchy, schema migration with corrupted-file recovery, AES-256-GCM local `SecretStore`, and sanitized JSON config export/import.
- **SQLite + FTS5 Knowledge Graph Memory & Hardened Research**:
  - Persistent temporal entity/edge storage, alias/synonym normalization, contradiction detection, BM25 + semantic retrieval, and verified SQLite/JSON backups.
  - Intent-based search decision engine, SearXNG / Brave / Tavily adapters, source quality tiers, and private-network/redirect/prompt-injection protections.
- **Capability-Based 3D Printer Architecture**:
  - Modular adapters for **Klipper / Moonraker**, **OctoPrint**, and **Creality Stock LAN** over RFC 1918 networks with connection testing and explicit LAN discovery consent.
- **Repository Governance & CI**:
  - User-first international English documentation hub (`docs/`), MIT license, contribution and security policies, GitHub issue/PR templates, and automated CI verification workflow.
