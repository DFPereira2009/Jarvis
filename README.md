<div align="center">

<img src="./public/icon.svg" alt="Jarvis Logo" width="84" height="84" />

# Jarvis

**Local-First Personal AI Desktop Workspace**

Hybrid AI Routing · SQLite + FTS5 Knowledge Graph · Hardened Internet Research · Creality LAN Printer Telemetry · Windows Native Desktop

[![License: MIT](https://img.shields.io/badge/License-MIT-38bdf8.svg)](./LICENSE)
[![Platform: Windows x64](https://img.shields.io/badge/Platform-Windows%20x64-0ea5e9.svg)](./docs/windows-desktop.md)
[![Runtime: Electron + Node 22](https://img.shields.io/badge/Electron-35%20%7C%20Node%2022-1e293b.svg)](./docs/architecture.md)
[![CI](https://img.shields.io/badge/Verify-Lint%20%2B%20Tests%20%2B%20Build-10b981.svg)](./.github/workflows/ci.yml)

</div>

---

Jarvis is a dedicated **Windows desktop application** and local-first personal AI operating system powered by **Electron**, **React + Vite**, and an embedded **Express + Node SQLite (`node:sqlite` / FTS5)** runtime. It combines hybrid local/cloud AI routing, persistent graph memory, security-hardened web research, multi-agent automation approvals, and direct local-network telemetry for 3D printers—all without requiring an external database or separate Node.js installation on the end user's PC.

---

## Key Capabilities

| Area | Highlights |
| --- | --- |
| **Native Windows Desktop** | Standalone Electron 35 shell with custom taskbar icon, splash & recovery screens, persistent multi-monitor window state, native notifications, and clean child-process teardown. |
| **Hybrid AI & Multi-Agent Control** | Intelligent routing across local Ollama models and optional server-side Gemini fallback, paired with specialist agents, permission gates (`L1`–`L3`), and an instant Emergency Stop. |
| **SQLite + FTS5 Knowledge Graph** | Persistent entities, temporal edges, synonym/alias resolution, automatic contradiction detection, hybrid BM25 + semantic retrieval, and portable JSON/SQLite backups. |
| **Verified Internet Research** | Structured decision engine (avoiding unnecessary lookups), pluggable SearXNG / Brave / Tavily adapters, source-quality grading, and strict private-network/redirect protections. |
| **3D Printer LAN Telemetry** | Direct Creality Ender 3 V3 KE integration over local LAN (`HTTP /info`, `WS :9999`, optional MJPEG camera) scoped strictly to private IPv4 ranges with confirmation gates. |
| **Android Companion Sync** | Ephemeral QR pairing over LAN for remote voice/command triage and approvals. |

---

## Architecture Overview

```
┌──────────────────────────────────────────────────────────────────────────┐
│                     Electron Main Process (Desktop)                      │
│   Single-Instance Lock · Window State · Security Guards · Tray & Toasts  │
├─────────────────────────────┬────────────────────────────────────────────┤
│   Preload Bridge (Sandboxed)│         Backend Process Supervisor         │
│   contextBridge (Validated) │   Spawned Production Bundle / Vite HMR Dev │
└──────────────┬──────────────┴─────────────────────┬──────────────────────┘
               │                                    │ HTTP /api/* + WS /ws
               ▼                                    ▼
┌─────────────────────────────┐      ┌─────────────────────────────────────┐
│   React 19 + Tailwind HUD   │◄────►│   Express Server & Runtime Engine   │
│   HUD · Memory · Research   │      │  SQLite/FTS5 · AI Router · Printers │
└─────────────────────────────┘      └─────────────────────────────────────┘
```

For deeper architectural details, see [System Architecture](./docs/architecture.md).

---

## Quick Start

### Prerequisites

- **Node.js 22 LTS** or newer (native `node:sqlite` support)
- **Windows 10 / 11 (x64)** for native `.exe` installer packaging

### 1. Install Dependencies

```bash
npm install
npm --prefix electron install
```

### 2. Run Desktop Development Mode

Starts the backend + Vite HMR server, waits for `/api/health`, and opens Jarvis directly in its dedicated Electron window:

```bash
npm run dev:desktop
```

### 3. Run Local Production Desktop Mode (No Vite)

Builds static frontend assets (`dist/`) and bundles the backend (`dist-server/server.mjs`), then launches Electron against the production bundle:

```bash
npm run build
npm run start:desktop
```

### 4. Build Windows Installer (`.exe`)

On Windows 10/11 (or double-click `build-windows.bat`):

```bash
npm run build:win:nsis
```

Artifacts are written to `electron/dist-installer/` (`Jarvis-Setup-1.0.0-x64.exe` and `SHA256SUMS.txt`). See the [Windows Desktop & Installer Guide](./docs/windows-desktop.md) for portable builds and GitHub Actions cloud packaging.

> [!NOTE]
> An optional browser-only server mode is also available via `npm run dev:browser` for UI debugging outside Electron.

---

## Environment Configuration

Copy `.env.example` to `.env` for optional cloud AI and web search integrations. Core desktop, memory, optimization, and local Ollama features work offline without any API keys.

| Variable | Purpose | Required |
| --- | --- | --- |
| `GEMINI_API_KEY` | Enables server-side Gemini cloud fallback when local models are insufficient | Optional |
| `SEARXNG_URL` | Self-hosted privacy-first SearXNG endpoint for internet research | Optional |
| `BRAVE_SEARCH_API_KEY` | Brave Search API key (kept strictly server-side) | Optional |
| `TAVILY_API_KEY` | Tavily Search API key (kept strictly server-side) | Optional |

---

## Verification & Scripts

Run the full verification pipeline (TypeScript check, production build, all 5 automated test suites, and Electron bundle validation):

```bash
npm run verify
```

| Command | Description |
| --- | --- |
| `npm run lint` | Run TypeScript static type checking (`tsc --noEmit`) |
| `npm run test:all` | Run core, memory, research, printer, and Electron test suites |
| `npm run test:electron` | Test Electron security guards, IPC validation, window state, and production server lifecycle |
| `npm run build` | Build production frontend (`dist/`) and server bundle (`dist-server/server.mjs`) |
| `npm run build:electron:prepare` | Verify Electron assets and stage production server runtime dependencies |

---

## Documentation

- [System Architecture](./docs/architecture.md)
- [Windows Desktop & Installer Guide](./docs/windows-desktop.md)
- [Memory Graph & Internet Research](./docs/memory-and-research.md)
- [Creality Printer Integration](./docs/printer-integration.md)
- [Contributing Guidelines](./CONTRIBUTING.md)
- [Security Policy](./SECURITY.md)
- [Changelog](./CHANGELOG.md)

---

## License

Released under the [MIT License](./LICENSE).
