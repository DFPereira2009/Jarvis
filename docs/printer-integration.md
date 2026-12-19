# Universal 3D Printer Integration

Jarvis uses a **protocol- and capability-based printer adapter architecture** (`server/printers/`) rather than assuming a single printer brand, model, firmware, or fixed IP address.

---

## Protocol Support Matrix

Each protocol exposes an explicit `PrinterCapabilityDescriptor` (`supported`, `unsupported`, `unavailable`, `not_verified`) so the UI only enables verified controls for that printer:

| Protocol ID | Name | Status | Default Ports | Auth Key | Notes |
| --- | --- | --- | --- | --- | --- |
| `creality-stock` | Creality Stock LAN (WS + HTTP) | **Implemented** | HTTP `:80`, WS `:9999` | No | `/info` HTTP probe, WS telemetry + heartbeat, optional MJPEG camera (`:8080`). Read-only telemetry. |
| `moonraker` | Klipper / Moonraker API | **Implemented** | HTTP/WS `:7125` | Optional (`X-Api-Key`) | Telemetry, G-code file list, and L2-confirmed pause/resume/cancel/start/heater/fan/homing controls. |
| `octoprint` | OctoPrint REST API | **Implemented** | HTTP `:5000` | Required (`X-Api-Key`) | Temperatures, job progress, local files, 409 offline handling, and L2-confirmed job/heater/homing controls. |
| `prusalink` | PrusaLink / PrusaConnect | **Unsupported** | `:80` | — | Marked `unsupported` / `not_verified` in this release. |
| `duet` | Duet / RepRapFirmware | **Unsupported** | `:80` | — | Marked `unsupported` / `not_verified` in this release. |
| `bambu-lan` | Bambu Lab LAN Mode | **Unsupported** | `:8883` | — | Marked `unsupported` in this release. |

---

## Discovery, Testing & Security Guardrails

- **Explicit Permission for LAN Discovery**: Scanning private `/24` subnets for printers (`/api/printers/discover`) requires explicit user consent (`authorized: true` or saved `permissions.lanDiscoveryAuthorized`).
- **Connection Test (`POST /api/printers/test`)**: Validates host/port, probes protocol identity and latency, and checks API key authentication before saving a profile.
- **Strict RFC 1918 LAN Scoping**: Printer hosts and camera URLs accept private local IPv4 addresses (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) only and block public internet IPs, loopback addresses, cloud metadata endpoints, and SSRF host pivots.
- **Secret Protection**: Printer API keys are stored encrypted server-side in `SecretStore` and never returned in raw form to the UI or config exports.
- **Guarded Print Actions**: Write commands enforce read-only lock mode checks, Level 2 confirmation, Emergency Stop blocking, path-traversal checks on G-code filenames, and block arbitrary raw G-code strings.
- **Read-Only Live Diagnostic**: Never run automated write tests against a physical printer. To run an opt-in **read-only** diagnostic probe against a Creality stock printer on your local LAN:

  ```bash
  CREALITY_LIVE_IP=192.168.1.50 npm run test:printer:live
  ```

---

## Third-Party Attribution

Creality stock protocol research referenced the documented behavior of [`Theralley/orca-creality-agents`](https://github.com/Theralley/orca-creality-agents) (licensed under **AGPL-3.0**). No code from that repository is included in Jarvis; the standalone TypeScript adapters in `server/printers/` were implemented independently from scratch.
