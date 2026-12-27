# Changelog

All notable changes to **Jarvis** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.4.0] - 2026-12-27

### Added
- **Native Screen Recording & Capture (v1.4.0 Phase 2, Clean-Room MIT)**:
  - Independent native Electron 35 implementation (`electron/screen-recorder.cjs`, zero external dependencies, no FFmpeg/Python/drivers, no Cap code or AGPL-3.0 assets) supporting full-screen capture, specific window selection, multi-monitor metadata/thumbnails via `desktopCapturer`, and static PNG screenshots.
  - Chunked local recording lifecycle (`start`, `appendChunk`, `pause`, `resume`, `stop`, `abort`) with strict state machine, paused-time-accurate elapsed duration, optional microphone mixing and Windows WASAPI loopback system audio (with graceful video-only fallback), quality presets (`720p30`, `1080p30`, `1080p60`, `native`), and safe partial-recording finalization on quit (`dispose({ preservePartial: true })`).
  - Integrated native **Capture** workspace view (`src/components/ScreenRecorderView.tsx`, `src/shared/screenRecorder.ts`) with explicit user-initiated source loading, live preview, inline recording indicator persisting in the sidebar across tab switches, Windows Tray status updates, close-while-recording confirmation guard, local WebM/PNG library with chunked preview playback, inline rename, native export dialog, reveal in folder, and two-step confirmed-only deletion (never auto-deleting user files).
  - Security & privacy hardening: zero silent capture, zero cloud uploads, zero automatic AI transmission, strict `jarvis:recorder-*` trusted-origin IPC checks, explicit `setDisplayMediaRequestHandler` denial for unguarded prompts in `electron/security.cjs`, filename sanitization (including Windows reserved names), PNG/JPEG magic-byte validation, and `path.resolve` + trailing-separator confinement rejecting symlinks and traversal.
  - Automated test suites (`electron/screen-recorder.test.cjs` and `src/shared/screenRecorder.test.ts`) wired into `npm test` and `npm run test:electron`.
- **Native Local AI Model Manager (Ollama, v1.4.0 Phase 1)**:
  - Hardware-aware curated Ollama catalog (`src/shared/localModelCatalog.ts`) with 15 categorized models (`general`, `coding`, `reasoning`, `vision`, `embedding`), tag validation (`validateOllamaModelTag`), and automatic merging of custom user-installed Ollama models (`assessCatalogForHardware`).
  - Explicit user-initiated model download & removal engine (`server/ollama-models.ts`, `OllamaModelManager`) with streaming NDJSON pull progress, active job queue, cancellation (`AbortController`), and deletion via `/api/models/ollama/catalog`, `/api/models/ollama/jobs`, `/api/models/ollama/pull`, `/api/models/ollama/pull/cancel`, and `/api/models/ollama/delete` — never downloading or deleting models automatically.
  - Interactive Local Model Manager UI in `AiControlView.tsx` with search, category/hardware-fit filters, custom tag pull input, live progress bar + cancel, and two-step inline confirmation for deleting local models.
  - Dedicated unit test suite (`server/ollama-model-manager.test.ts`) integrated into `npm run test:ai`.

### Fixed
- **Ollama Memory Exhaustion & Process Cleanup Hardening**:
  - Classified `cudaMalloc failed: out of memory`, `unable to allocate`, `requires more system memory`, `llama runner process has terminated`, and `ggml_assert` as non-retryable `insufficient_memory` errors across streamed NDJSON chunks and HTTP error bodies (`classifyOllamaRuntimeError` in `server/ai.ts`, HTTP 409 mapping in `POST /api/chat`).
  - Enforced pre-flight RAM+VRAM checks in `generateJarvisReply` (`server/ai.ts`) to prevent impossible oversized local models (e.g., `qwen4:latest` on 31.8 GB RAM hosts) from hitting Ollama unless explicitly allowed, and cleared `jarvisState` cleanly inside `finally` in `POST /api/chat`.
  - Populated real free VRAM and available RAM telemetry (`vramFreeGb`, `availableRamGb`, `vramMeasured`) into `routingConfig.hardwareProfile` in `server/store.ts` and `selectModelRoute` (`src/shared/core.ts`).
  - Hardened Electron Windows process termination in `electron/ollama-runtime.cjs` and `electron/backend-manager.cjs` to recover gracefully from `TerminateProcess: Access is denied` / `EPERM` when shutting down `taskkill /T` trees.
- **Web Research Freshness, Tabular Extraction & Grounding**:
  - Prevented Tavily from misrouting weather queries to `topic: 'news'`, added freshness-bucket sorting for time-sensitive queries (`server/research/providers.ts`), preserved compact weather table rows and numeric unit cells (`server/research/extractor.ts`), and tightened stale warnings (>2 days for weather, >30 days for fast-changing queries) with explicit prompt grounding rules (`server/research/agent.ts`, `server/ai.ts`).
  - Improved `SafeRichText.tsx` link parsing for balanced-parenthesis Markdown URLs and bare `http(s)://` links.
- **Electron Fallback Version Sync**: Replaced stale hardcoded fallback versions (`1.0.0`, `1.1.0`, `1.2.0`) in `electron/ipc-handlers.cjs` and `electron/updater.cjs` with `require('./package.json').version`.

## [1.3.0] - 2026-12-26

### Added
- **Integrated Browser Page Context for AI (Phase 5)**:
  - Explicit extraction scopes (`page`, `selection`, `metadata`) and attachment modes (`one_shot`, `linked`) via `electron/browser-manager.cjs`, `electron/ipc-handlers.cjs`, and `electron/preload.cjs` (`jarvis:browser-extract-active-page` / `browserExtractActivePage(options?)`) with full zero-argument backward compatibility.
  - Metadata-first **"Share Active Page with Jarvis"** dialog in `BrowserView.tsx` with scope selector, mode selector, destination banner (local vs. cloud), and honest disabling of `selection` in web preview.
  - Chat browser context bar and **"Usar página aberta"** action in `ChatView.tsx`, displaying tab label, URL, active/stale freshness status, scope/mode controls, local-only `autoRefreshLocal` toggle, manual refresh, unlink, notices, per-message context metadata (`scope`, domain, char count, processing mode, stale/truncation/redaction/injection flags), and inline cloud consent authorization/cancel challenge UI.
  - New Phase 5 browser context settings under `Settings → Browser` (`browser.contextSharingDefault`: `'ask' | 'off' | 'session_local'`, `browser.maxContextChars`: `1000–48000`, `browser.autoRefreshLocal`: default `false`) validated and migrated across `server/config/` and `server/security/validation.ts`.
  - Pure frontend context policy and freshness helper (`src/utils/browserContext.ts`) tracking tab switches, URL changes, `navigationRevision`, and title changes — never auto-refreshing for cloud destinations.
  - Adaptive model context budgeting (`computeBrowserContextCharBudget`) and `[UNTRUSTED BROWSER PAGE CONTEXT]` system instruction grounding in `server/ai.ts` across Ollama, OpenRouter, NVIDIA, and Gemini.
  - Deictic PT/EN browser-context detection (`isDeicticBrowserContextQuery`) in `server/research/decision.ts` to skip redundant web searches when the user asks about the attached page while preserving explicit web search requests.
  - Automated Phase 5 unit and integration test suites (`server/research/phase5-browser-context.test.ts` and `electron/browser-context.test.cjs`) registered under `test:phase5`, `test:electron`, and `test:all`.

### Fixed
- Closed a critical cloud-consent binding gap in `POST /api/chat` by passing fenced `browserContext` inside `consentPayload.extraContext` to `consentManager.evaluateCloudRequest()`, ensuring SHA-256 payload binding and sensitive-data detection cover attached browser page content.
- Eliminated premature extraction in the browser share flow before the user selects a scope and confirms.
- Prevented `selection` scope from falling back to full-page text when no text is selected.
- Skipped JavaScript injection entirely for `metadata` scope and enforced verified `wc.getURL()` over script-reported URLs.
- Prevented full browser page text from being persisted inside chat message history (persisting lightweight `ChatBrowserContext` metadata only).

### Security
- Hardened DOM extraction in `electron/browser-manager.cjs` to run in an isolated world (`executeJavaScriptInIsolatedWorld(9417, ...)`) on Electron 35 and exclude sensitive/hidden/executable elements (`INPUT`, `TEXTAREA`, `SELECT`, `BUTTON`, `SCRIPT`, `STYLE`, `NOSCRIPT`, `TEMPLATE`, `SVG`, `CANVAS`, `IFRAME`, `OBJECT`, `EMBED`, `HEAD`, `[hidden]`, `[aria-hidden="true"]`, `[contenteditable]`, password/autocomplete `cc-*`/`one-time-code` fields, and `display:none`/`visibility:hidden`).
- Expanded PT/EN prompt-injection detection (`INJECTION_PATTERNS`), added boundary-tag breakout escaping (`escapeBoundaryTags`), sensitive secret redaction (`redactSensitivePageText` / `redactSensitiveText`), and `fenceUntrustedBrowserContext()` in `server/research/security.ts`.
- Logged `prompt_injection_flagged` audit events in `POST /api/chat` when untrusted browser context triggers injection heuristics.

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
