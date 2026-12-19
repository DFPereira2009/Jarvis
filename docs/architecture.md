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

---

## Hybrid AI Routing & Autonomy Model

- **Local First**: Queries route to configured local Ollama models whenever available, keeping personal prompts on-device.
- **Consented Cloud Fallback**: Optional server-side Gemini fallback (`GEMINI_API_KEY`) only executes when configured and permitted—sensitive context requires explicit consent when enabled.
- **Permission Levels (`L1`–`L3`) & Emergency Stop**:
  - `L1` (Read/Compute): Runs immediately.
  - `L2` (Controlled Device / External Action): Queues user approval via HUD and native Windows notification when unfocused.
  - `L3` (Critical System Action): Strictly guarded behind explicit confirmation and blocked whenever **Emergency Stop** is active.
