# Contributing to Jarvis

Thank you for helping improve Jarvis. This guide covers how to set up a local development environment, run checks, and submit clean pull requests.

## Prerequisites

- **Node.js 22 LTS** or newer (required for built-in `node:sqlite`)
- **npm** (bundled with Node.js)
- **Git**

## Local Setup

1. Fork and clone the repository.
2. Install both root and Electron dependencies using standard npm:

   ```bash
   npm ci
   npm --prefix electron ci
   ```

3. Start the desktop application in development mode:

   ```bash
   npm run dev:desktop
   ```

## Quality & Security Standards

Before opening a pull request, run the full verification suite:

```bash
# Run unit & module test suites
npm test

# Run Electron desktop security and backend lifecycle tests
npm run test:electron

# Run full cross-platform verification (TypeScript, Vite build, all 6 test suites, and Electron staging)
npm run verify
```

Please keep these architectural invariants intact:

- **Electron Security**: Never disable `contextIsolation`, never enable `nodeIntegration`, never weaken `sandbox: true`, and keep `electron/preload.cjs` restricted to validated `contextBridge` channels.
- **No Secrets in Renderer**: API keys (`GEMINI_API_KEY`, search keys) stay strictly server-side in Express routes and `.env`.
- **Network & LAN Isolation**: Preserve private-network blocks on outbound internet research fetches and strict RFC 1918 LAN scoping on 3D printer adapters.
- **Server Bundle Independence**: Keep Vite dynamically imported inside development branches only so `dist-server/server.mjs` runs standalone in packaged desktop builds.

## Pull Request Process

1. Create a focused branch (`feat/...`, `fix/...`, `docs/...`).
2. Add or update automated tests covering new behavior or bug fixes.
3. Ensure `npm run verify` passes cleanly with zero TypeScript errors.
4. Fill out the pull request template clearly describing what changed and how it was verified.
