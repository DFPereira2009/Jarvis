# Changelog

All notable changes to **Jarvis** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
