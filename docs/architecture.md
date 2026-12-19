# Jarvis System Architecture

Jarvis follows a **local-first desktop architecture** combining a hardened Electron 35 shell with an embedded Node.js + Express + SQLite runtime.

---

## Process Model & Startup Lifecycle

```
1. Launch Electron Main Process (Single-Instance Lock + AppUserModelID)
        │
        ├──► Restore saved window geometry (clamped to active displays)
        │
        ├──► Load native splash screen (`loading.html`) immediately
        │
2. BackendManager starts local Express server
        ├── Development: `tsx server.ts` with Vite middleware HMR
        └── Production:  Electron binary (`ELECTRON_RUN_AS_NODE=1`) -> `app-server/server.mjs`
        │
3. Health probe polls `GET /api/health`
        ├── Success (`{ ok: true, status: "ready" }`) ──► Load `http://127.0.0.1:<port>`
        └── Failure / Runtime crash ─────────────────────► Load `error.html` (Logs + Retry)
```

---

## Security Boundaries

- **Renderer Isolation**: Every `BrowserWindow` runs with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`.
- **Preload Bridge (`electron/preload.cjs`)**: Only safe, explicitly validated channels are exposed via `contextBridge` under `window.jarvisDesktop` (`getAppInfo`, `getStartupStatus`, `retryStartup`, `restartBackend`, `openDataFolder`, `notify`, `windowControl`, `getWindowState`, `quitApp`).
- **IPC Sender Enforcement (`electron/ipc-handlers.cjs`)**: Every handler inspects `senderFrame.url` and rejects requests outside the exact active local origin or bundled splash/error HTML pages.
- **Navigation & Session Scoping (`electron/security.cjs`)**:
  - Denies all uncontrolled `window.open` popups (`setWindowOpenHandler`) and `<webview>` attachments (`will-attach-webview`).
  - Allows only exact-origin navigation (`http://127.0.0.1:<port>`) or bundled status pages inside Electron; approved `https:`/`http:`/`mailto:` links open in the OS default browser.
  - Restricts session permissions strictly to `media`, `notifications`, and `audioCapture` on the active local origin.
- **Orphan-Free Shutdown**: Closing Jarvis stops WebSocket/HTTP connections, shuts down printer polling and SQLite handles gracefully, and terminates the backend process tree cleanly.
- **Secret Storage (`server/config/secret-store.ts`)**: API keys and printer credentials are encrypted at rest with AES-256-GCM inside `config/secrets.vault.json` and never returned in raw form to the frontend or config exports.

---

## Universal Configuration & Hardware Adaptation

- **Configuration Hierarchy (`server/config/`)**:
  1. `appDefaults` (clean cross-platform defaults, no user- or hardware-specific assumptions)
  2. `osDefaults` (Windows / macOS / Linux platform paths & voice defaults)
  3. `installConfig` (optional installation-scoped overrides)
  4. `userPreferences` (`config/jarvis.config.json`, schema-versioned with migrations and corrupt-JSON backup recovery)
  5. `deviceConfig` (isolated per-printer and per-companion settings)
  6. `runtimeState` (ephemeral session overrides)
- **Separated Storage Directories (`server/system/environment.ts`)**:
  Data is organized under the OS user-data directory (`%APPDATA%\Jarvis` on Windows, `~/Library/Application Support/Jarvis` on macOS, `~/.local/share/Jarvis` on Linux, or `JARVIS_DATA_DIR`): `config/`, `database/`, `memory/`, `backups/`, `logs/`, `cache/`, `models/`, and `devices/`.
- **Hardware & Runtime Detection (`server/system/`)**:
  Detects OS, CPU cores/architecture, RAM, GPU & VRAM (NVIDIA `nvidia-smi`, Windows CIM, macOS `system_profiler`, Linux DRM), disk space, local Ollama endpoint/models, and OS speech engines to drive the first-launch Setup Wizard and adaptive AI routing.

---

## Hybrid AI Routing & Autonomy Model

- **Local First**: Queries route to detected local Ollama models whenever available and within detected hardware budgets, keeping personal prompts on-device.
- **Consented Cloud Fallback**: Optional server-side Gemini fallback (`GEMINI_API_KEY` env var or encrypted `SecretStore`) only executes when configured and permitted—sensitive context requires explicit consent when enabled.
- **Permission Levels (`L0`–`L3`) & Emergency Stop**:
  - `L0`–`L1` (Read/Reversible Local): Runs automatically when permitted.
  - `L2` (Controlled Device / External Action): Queues explicit confirmation (e.g., printer control, email, installs).
  - `L3` (Critical System Action): Strictly guarded behind explicit confirmation and blocked whenever **Emergency Stop** is active.

