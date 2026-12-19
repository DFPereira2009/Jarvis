# Creality Printer LAN Integration

Jarvis includes a local-network telemetry and safety-gated control adapter for stock **Creality Ender 3 V3 KE** printers—requiring **no root access** and **no custom firmware modifications**.

---

## Transport Endpoints

- **Discovery & Metadata (`HTTP :80`)**: Probes `/info` on RFC 1918 local subnets to detect printer model and firmware metadata.
- **Live Telemetry (`WebSocket :9999`)**: Streams real-time nozzle/bed temperatures, layer progress, elapsed/remaining print duration, and job state with automatic heartbeat handling.
- **Camera Preview (`HTTP :8080`, Optional)**: Connects to local MJPEG streams (`/?action=stream`) when enabled in the printer profile.

---

## Safety & Network Restrictions

- **Strict RFC 1918 LAN Scoping**: Printer hosts and camera URLs accept private local IPv4 addresses (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) only and block public internet IPs, loopback addresses, cloud metadata endpoints, and arbitrary hostnames.
- **Guarded Print Actions**: Supports explicit confirmation levels for print pause/resume/cancel and G-code path-traversal validation while blocking unapproved arbitrary G-code injection.
- **Read-Only Live Diagnostic**: Never run automated write tests against a physical printer. To run an opt-in **read-only** diagnostic probe against a printer on your local LAN:

  ```bash
  CREALITY_LIVE_IP=192.168.1.50 npm run test:printer:live
  ```

---

## Third-Party Attribution

Protocol research referenced the documented behavior of [`Theralley/orca-creality-agents`](https://github.com/Theralley/orca-creality-agents) (licensed under **AGPL-3.0**). No code from that repository is included in Jarvis; the standalone TypeScript adapter in `server/printers/` was implemented independently from scratch.
