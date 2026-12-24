# Changelog

All notable changes to **Jarvis** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.0] - 2026-12-24

### Added
- **Collapsible Navigation Sidebar (`AppSidebar.tsx`, `src/shared/navigation.ts`)**: Redesigned workspace navigation with a retractable sidebar supporting compact/expanded states and keyboard-accessible route switching.
- **Integrated Electron Browser (`electron/browser-manager.cjs`, `BrowserView.tsx`)**: Embedded `WebContentsView` desktop browser with navigation controls, security/permission restrictions, URL validation, and explicit consent-gated "Ask Jarvis" page extraction (`{ url, title, text }`, capped at 12,000 characters), plus a safe URL-reader fallback outside Electron.
- **Centralized Integrations Center (`server/integrations/catalog.ts`, `IntegrationsView.tsx`)**: Unified catalog displaying live connection status for AI providers (Ollama, NVIDIA NIM, OpenRouter, Google Gemini), Web Research providers (SearXNG, LangSearch, Brave Search, Tavily, Wikipedia), and MCP servers. Third-party apps listed under **Planned** (Discord, Telegram, WhatsApp, Gmail, Google Calendar, Google Drive, GitHub, GitLab, Spotify, YouTube, Home Assistant, and n8n) are shown honestly as planned and are **not yet implemented**.
- **Universal Web Research Orchestration & Status Reporting**:
  - Deterministic backend-managed web research in `/api/chat` and heuristic multi-agent planning (`OrchestratorPlanner.buildHeuristicPlan`) so local Ollama models (such as Qwen 3.5) perform Internet research reliably without requiring native tool calling.
  - Explicit web-search intent detection (`EXPLICIT_WEB_SEARCH_MARKERS`), conversational query cleaning (`extractSearchQuery`), and explicitly requested result-count parsing from 1 to 8 (`extractRequestedResultCount`).
  - Structured `providerErrors` (`provider`, `errorCode`, `message`) and `fallbackUsed` propagation from `SearchProviderRegistry` through `ResearchReport` to `ChatMessage.researchMeta`, including explicit `auth_failed` (401/403), `rate_limit` (429 with cooldown), `timeout`, and `not_configured` (zero providers available) errors.
  - `fallbackEnabled` setting enforcement in `searchWithFallback()` and `ResearchAgentService.runResearch()`.
- **Updated AI Chat & Settings**: Surfacing structured research source/fallback/error metadata in `ChatView.tsx`, browser/research configuration schema validation and migration support, and updated `SettingsView.tsx` controls.
- **Mocked Local-Model Research Integration Tests (`server/research/local-model-research.test.ts`)**: Added mocked end-to-end tests covering plain-text Ollama orchestration without native tool calling, all 7 provider fallback scenarios, `fallbackEnabled: false`, offline local-only guarantees, and deterministic planner tool requests.

### Fixed
- Prevented technology news queries (e.g., `"summarize the latest GPU news"`) from misclassifying as local host hardware telemetry in `isHostHardwareTelemetryQuery()`.
- Improved search freshness inference and ensured verbose prompt instructions are stripped before querying search providers.
- Prevented silent empty-error responses when zero enabled/configured search providers are available.
- Eliminated lossy string re-parsing of provider errors in `/api/chat` `researchMeta`.
- Preserved strict local-only behavior (`allowCloudFallback: false`) so Ollama never silently switches to a cloud AI provider when research fails or Ollama is offline.
- Avoided marking unprobed key-based paid search providers as `healthy` prior to a real connection test or search.

### Compatibility & Security
- Fully backward compatible with existing `1.1.0` configuration, SQLite memory database, conversations, and encrypted `SecretStore` keys.
- Browser page context is never read automatically; explicit user consent is required, and external web/browser text is fenced as untrusted data.

## [1.1.0] - 2026-12-22

### Added
- **LangSearch Web Intelligence Integration**: Official REST API (`POST https://api.langsearch.com/v1/web-search`) and hosted MCP Streamable HTTP (`POST https://mcp.langsearch.com/mcp`, tool `web_search`), freshness/domain filters (`inferSearchFreshness`), full-text extraction reuse, live connection testing, safe clickable citations (`SafeRichText`), encrypted `langsearchApiKey` storage in `SecretStore`, explicit `externalIntegrationsAuthorized` permission toggle, and small-model web-research system grounding (`[CRITICAL WEB RESEARCH GROUNDING]`).
- **Native GitHub Releases Updater & Monotonic Versioning (`1.1.0`)**: `electron/updater.cjs`, `Settings → Updates` UI (`UpdatesPanel.tsx`), compact top-bar update indicator, `electron-updater` GitHub provider config, `latest.yml` + `*.blockmap` + `release-env.json` release workflow enforcement, SHA-256/SHA-512 verification, download cancellation, explicit install confirmation, `scripts/bump-version.mjs`, build ID parity metadata (`build-info.generated.ts`, `electron/build-info.json`), incompatible/missing-metadata/build-comparison detection states, and monotonic version/downgrade guards in `prepare-release-notes.mjs` and `.github/workflows/build-windows.yml`.
- **AI Provider Expansion & Reliability**: OpenRouter and NVIDIA NIM adapters with served model identity reporting, synchronized `validateConfigPatch` / `validateRoutingConfigPatch`, explicit `providerId` preservation (`nvidia`, `openrouter`, `gemini`, `ollama`), adapter reset on secret/endpoint changes, HTTP `402` handling, HUD Quick Model Selector, and offline hardware telemetry routing protection.
- **3D Print Studio & Native Windows Audio Mixer**: Build plate editor, model catalog discovery, external slicer integration, and Windows Core Audio COM mixer bridge.

### Fixed
- Resolved `"Up to date"` false negatives caused by unbumped `1.0.0` manifests alongside changing `buildId`s, missing release compatibility/metadata checks, and `0`-release responses collapsing to `up-to-date`.
- Resolved NVIDIA model selection validation (`"Provider must be ollama, cloud, or null"`) and Qwen3.5:4B web-research tool/grounding propagation.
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
