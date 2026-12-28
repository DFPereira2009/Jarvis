import type { DesktopAutomationStatus } from '../../src/shared/browserAgentTypes';

/**
 * Phase 4.4 — Server-side mirror of the safely isolated Desktop Computer Use status.
 * Disabled and fail-closed in Jarvis 1.4.0 until a signed Win32 UIPI helper is tested on real Windows 10/11.
 */
export function getDesktopAutomationStatus(): DesktopAutomationStatus {
  return {
    enabled: false,
    platform: process.platform,
    status: 'isolated_disabled',
    reason:
      'Desktop/OS Computer Use outside the integrated browser is intentionally isolated and disabled in Jarvis 1.4.0. Safe native control requires a signed Win32 UIPI-aware helper validated on real Windows 10/11 x64 hardware.',
    allowlist: [],
    uacProtection: 'Never interacts with elevated (Admin/UAC) windows or Secure Desktop (Win+L / Ctrl+Alt+Del).',
    uipiProtection: 'Runs as asInvoker; Windows UIPI prevents cross-integrity input injection.',
    globalEmergencyStopReady: true,
    requiresSignedWindowsHelper: true,
  };
}
