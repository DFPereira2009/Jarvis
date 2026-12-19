# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `1.0.x` | Yes |

## Security Architecture Highlights

Jarvis is designed around local-first execution and defense in depth:

- **Sandboxed Desktop Renderer**: Electron runs with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, strict origin validation on navigation and IPC senders, and blocked `<webview>` attachment.
- **Server-Side Secrets Only**: External API keys remain exclusively in backend server processes (`process.env`) and are never injected into frontend bundles.
- **Outbound Network Guards**: Internet research fetches enforce HTTPS/HTTP protocol limits, DNS/IP validation blocking loopback/link-local/private networks, safe redirect checks, and streamed byte caps.
- **LAN Device Scoping**: 3D printer discovery and telemetry connections are restricted to private RFC 1918 IPv4 addresses and enforce explicit user confirmation before any write command.
- **Sensitive Memory Filtering**: Automatic memory extraction filters secrets and credentials before persistence.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report potential issues privately via one of the following channels:

1. **GitHub Private Vulnerability Reporting** (Security tab -> Report a vulnerability), or
2. **Email**: [davidfernandespereira2009@gmail.com](mailto:davidfernandespereira2009@gmail.com)

Please include:
- A clear description of the vulnerability and affected component
- Steps to reproduce or a minimal proof of concept
- Any suggested mitigation if known

We aim to acknowledge reports within **72 hours** and coordinate a fix before public disclosure.
