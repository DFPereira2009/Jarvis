'use strict';

/**
 * Phase 4.4 — Desktop Computer Use (Safely Isolated & Disabled in Jarvis 1.4.0)
 *
 * Automating arbitrary native Windows applications outside the Electron WebContentsView
 * requires a signed, UIPI-aware Win32 helper verified on real Windows 10/11 hardware.
 * Per the Jarvis 1.4.0 safety rules, this capability is intentionally isolated,
 * disabled by default, and fail-closed so Phases 4.1–4.3 are never compromised.
 */
function getDesktopAutomationStatus() {
  return {
    enabled: false,
    platform: process.platform,
    status: 'isolated_disabled',
    reason:
      'Desktop/OS Computer Use outside the integrated browser is intentionally isolated and disabled in Jarvis 1.4.0. It requires a signed Win32 UIPI-aware helper validated on real Windows 10/11 x64 hardware.',
    allowlist: [],
    uacProtection: 'Never interacts with elevated (Admin/UAC) windows or Secure Desktop (Win+L / Ctrl+Alt+Del).',
    uipiProtection: 'Process runs with requestedExecutionLevel=asInvoker; Windows UIPI blocks cross-integrity input.',
    globalEmergencyStopReady: true,
    requiresSignedWindowsHelper: true,
  };
}

function executeDesktopAction() {
  return {
    ok: false,
    errorCode: 'isolated_disabled',
    error: getDesktopAutomationStatus().reason,
  };
}

module.exports = {
  getDesktopAutomationStatus,
  executeDesktopAction,
};
