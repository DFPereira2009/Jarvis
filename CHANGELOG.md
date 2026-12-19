# Changelog

All notable changes to **Jarvis** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.0.0] - 2026-12-19

### Added
- **Dedicated Windows Desktop Application (Electron 35)**:
  - Modular main process with single-instance lock, persistent multi-monitor window state, Windows taskbar icon & AppUserModelID, tray actions, and orphan-free backend shutdown.
  - Hardened preload script (`contextBridge`), strict sender/origin IPC validation, and restricted session/navigation guards (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`).
  - Native startup splash (`loading.html`) and crash/recovery screen (`error.html`) backed by `/api/health` readiness probes.
  - Unified `npm run dev:desktop` launcher (with Vite HMR), `npm run start:desktop` local production runner, and NSIS/Portable Windows x64 `electron-builder` pipeline.
- **SQLite + FTS5 Knowledge Graph Memory**:
  - Persistent temporal entity/edge storage, alias/synonym normalization, automatic contradiction detection and resolution, memory consolidation, and verified SQLite/JSON backups.
- **Hardened Internet Research Pipeline**:
  - Intent-based search decision engine, SearXNG / Brave / Tavily provider adapters, source quality tiers, and strict private-network/redirect/prompt-injection protections.
- **Creality Ender 3 V3 KE LAN Adapter**:
  - Direct local-network telemetry (`HTTP /info`, `WS :9999`, optional MJPEG stream) with RFC 1918 scoping and guarded command execution.
- **Repository Governance & CI**:
  - International English documentation hub (`docs/`), MIT license, contribution and security policies, GitHub issue/PR templates, and automated CI verification workflow.
