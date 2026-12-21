import net from 'node:net';
import type { PermissionLevel, PrinterCapabilities, PrinterWriteCommand } from '../../src/shared/types';

export interface HostValidationOptions {
  allowLoopback?: boolean;
}

export interface PortValidationOptions {
  allowEphemeral?: boolean;
}

export interface CommandAuthOptions {
  readOnlyPhase?: boolean;
  emergencyStop?: boolean;
  confirmed?: boolean;
  capabilities?: PrinterCapabilities;
}

export interface CommandAuthResult {
  allowed: boolean;
  code:
    | 'ALLOWED'
    | 'READ_ONLY_PHASE'
    | 'EMERGENCY_STOP'
    | 'CONFIRMATION_REQUIRED'
    | 'UNSUPPORTED_CAPABILITY'
    | 'UPSTREAM_ERROR'
    | 'INVALID_COMMAND'
    | 'INVALID_FILENAME'
    | 'ARBITRARY_GCODE_BLOCKED';
  requiredLevel: PermissionLevel;
  reason: string;
}

const STANDARD_PRINTER_PORTS = new Set([
  80, 443, 4408, 5000, 7125, 8000, 8080, 8081, 8082, 9999,
]);
const BLOCKED_SENSITIVE_PORTS = new Set([
  21, 22, 23, 25, 53, 110, 135, 137, 138, 139, 143, 445, 993, 995, 1433, 3306, 3389, 5432, 6379,
  9200, 27017,
]);

const ALLOWED_COMMAND_TYPES = new Set([
  'upload_gcode',
  'start_print',
  'pause_print',
  'resume_print',
  'cancel_print',
  'set_heaters',
  'set_fan',
  'home_axes',
  'emergency_stop',
]);

/**
 * Checks whether an IPv4 string belongs to RFC 1918 private LAN space.
 * Loopback (127.0.0.0/8) is rejected by default and enabled only for automated tests.
 */
export function isPrivateIPv4(ip: string, options: HostValidationOptions = {}): boolean {
  if (net.isIPv4(ip) === false) return false;
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (options.allowLoopback && a === 127) return true;
  return false;
}

export function validatePrinterHost(
  rawHost: string,
  options: HostValidationOptions = {}
): { ok: true; host: string } | { ok: false; error: string } {
  const trimmed = String(rawHost ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter a local IPv4 address for the printer.' };
  }
  // Reject schemes, paths, whitespace, or embedded credentials
  if (trimmed.includes('://') || trimmed.includes('/') || trimmed.includes('@') || /\s/.test(trimmed)) {
    return { ok: false, error: 'Enter only the printer IPv4 address (for example 192.168.1.120).' };
  }
  if (!net.isIPv4(trimmed)) {
    return {
      ok: false,
      error: 'Only direct private IPv4 LAN addresses are allowed (hostnames and IPv6 are blocked).',
    };
  }
  if (!isPrivateIPv4(trimmed, options)) {
    return {
      ok: false,
      error:
        'Only private local network addresses (10.x.x.x, 172.16-31.x.x, 192.168.x.x) are allowed. Public and link-local addresses are blocked.',
    };
  }
  return { ok: true, host: trimmed };
}

export function validatePrinterPort(
  rawPort: unknown,
  fallback: number,
  options: PortValidationOptions = {}
): { ok: true; port: number } | { ok: false; error: string } {
  const candidate = rawPort === undefined || rawPort === null || rawPort === '' ? fallback : Number(rawPort);
  if (!Number.isInteger(candidate) || candidate < 1 || candidate > 65535) {
    return { ok: false, error: `Invalid port "${String(rawPort)}". Expected 1–65535.` };
  }
  if (BLOCKED_SENSITIVE_PORTS.has(candidate)) {
    return { ok: false, error: `Port ${candidate} is blocked for security reasons.` };
  }
  if (!STANDARD_PRINTER_PORTS.has(candidate) && !(options.allowEphemeral && candidate >= 1024)) {
    return {
      ok: false,
      error: `Port ${candidate} is not in the standard printer port allowlist (${[...STANDARD_PRINTER_PORTS].sort((a, b) => a - b).join(', ')}).`,
    };
  }
  return { ok: true, port: candidate };
}

export function buildDefaultNebulaCameraUrl(printerHost: string, cameraPort = 8080): string {
  return `http://${printerHost}:${cameraPort}/?action=stream`;
}

export function buildDefaultCameraUrl(
  provider: string,
  printerHost: string,
  httpPort?: number
): string {
  if (provider === 'creality-stock') {
    return buildDefaultNebulaCameraUrl(printerHost, 8080);
  }
  const port = httpPort && httpPort !== 80 ? `:${httpPort}` : '';
  return `http://${printerHost}${port}/webcam/?action=stream`;
}

export function validateCameraUrl(
  rawUrl: string,
  printerHost: string,
  options: HostValidationOptions & PortValidationOptions = {}
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Camera URL is empty.' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: 'Camera URL must be a valid HTTP URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'Camera URL must use http:// or https://.' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: 'Do not include credentials in the camera URL.' };
  }
  if (!isPrivateIPv4(parsed.hostname, options)) {
    return { ok: false, error: 'Camera URL must target a private LAN IPv4 address.' };
  }
  if (parsed.hostname !== printerHost) {
    return {
      ok: false,
      error: `Camera host (${parsed.hostname}) must match the paired printer IP (${printerHost}).`,
    };
  }
  const effectivePort = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  const portCheck = validatePrinterPort(effectivePort, effectivePort, options);
  if (!portCheck.ok) {
    return { ok: false, error: portCheck.error };
  }
  return { ok: true, url: parsed.toString() };
}

export function validateGcodeFilename(
  rawName: string
): { ok: true; filename: string } | { ok: false; error: string } {
  const trimmed = String(rawName ?? '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Filename is required.' };
  }
  if (trimmed.length > 180) {
    return { ok: false, error: 'Filename is too long (max 180 characters).' };
  }
  if (
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0') ||
    /[\x00-\x1f\x7f]/.test(trimmed)
  ) {
    return { ok: false, error: 'Filename contains disallowed path or control characters.' };
  }
  if (!/\.(gcode|gco)$/i.test(trimmed)) {
    return { ok: false, error: 'Only .gcode and .gco filenames are accepted.' };
  }
  if (!/^[A-Za-z0-9._\-() ]+$/.test(trimmed)) {
    return { ok: false, error: 'Filename contains unsupported characters.' };
  }
  return { ok: true, filename: trimmed };
}

export function authorizePrinterCommand(
  rawCommand: unknown,
  options: CommandAuthOptions = {}
): CommandAuthResult {
  const readOnlyPhase = options.readOnlyPhase ?? true;

  if (!rawCommand || typeof rawCommand !== 'object' || Array.isArray(rawCommand)) {
    return {
      allowed: false,
      code: 'INVALID_COMMAND',
      requiredLevel: 2,
      reason: 'Command payload must be an object.',
    };
  }

  const record = rawCommand as Record<string, unknown>;
  // Block arbitrary raw G-code execution regardless of phase
  if (
    'gcode' in record ||
    'rawGcode' in record ||
    'raw' in record ||
    'script' in record ||
    'shell' in record
  ) {
    return {
      allowed: false,
      code: 'ARBITRARY_GCODE_BLOCKED',
      requiredLevel: 3,
      reason: 'Arbitrary G-code or raw command injection is strictly prohibited.',
    };
  }

  const cmdType = String(record.type ?? '');
  if (!ALLOWED_COMMAND_TYPES.has(cmdType)) {
    return {
      allowed: false,
      code: 'INVALID_COMMAND',
      requiredLevel: 2,
      reason: `Unsupported printer command "${cmdType || 'unknown'}".`,
    };
  }

  const cmd = record as unknown as PrinterWriteCommand;
  const isEmergencyStopCmd = cmd.type === 'emergency_stop';

  // Software emergency stop blocks normal print/motion/heater/fan commands,
  // but must NEVER lock out the hardware emergency-stop command itself.
  if (options.emergencyStop && !isEmergencyStopCmd) {
    return {
      allowed: false,
      code: 'EMERGENCY_STOP',
      requiredLevel: 3,
      reason: 'Software emergency stop is active. Release it before issuing normal printer commands.',
    };
  }

  if (cmd.type === 'upload_gcode' || cmd.type === 'start_print') {
    const fileCheck = validateGcodeFilename(cmd.filename);
    if (!fileCheck.ok) {
      return {
        allowed: false,
        code: 'INVALID_FILENAME',
        requiredLevel: 2,
        reason: fileCheck.error,
      };
    }
  }

  if (cmd.type === 'set_heaters') {
    const hasNozzle = cmd.nozzleTargetC !== undefined;
    const hasBed = cmd.bedTargetC !== undefined;
    if (!hasNozzle && !hasBed) {
      return {
        allowed: false,
        code: 'INVALID_COMMAND',
        requiredLevel: 2,
        reason: 'Provide nozzleTargetC and/or bedTargetC.',
      };
    }
    if (
      hasNozzle &&
      (typeof cmd.nozzleTargetC !== 'number' ||
        !Number.isFinite(cmd.nozzleTargetC) ||
        cmd.nozzleTargetC < 0 ||
        cmd.nozzleTargetC > 350)
    ) {
      return {
        allowed: false,
        code: 'INVALID_COMMAND',
        requiredLevel: 2,
        reason: 'nozzleTargetC must be between 0 and 350 °C.',
      };
    }
    if (
      hasBed &&
      (typeof cmd.bedTargetC !== 'number' ||
        !Number.isFinite(cmd.bedTargetC) ||
        cmd.bedTargetC < 0 ||
        cmd.bedTargetC > 150)
    ) {
      return {
        allowed: false,
        code: 'INVALID_COMMAND',
        requiredLevel: 2,
        reason: 'bedTargetC must be between 0 and 150 °C.',
      };
    }
  }

  if (cmd.type === 'set_fan') {
    if (
      typeof cmd.speedPct !== 'number' ||
      !Number.isFinite(cmd.speedPct) ||
      cmd.speedPct < 0 ||
      cmd.speedPct > 100
    ) {
      return {
        allowed: false,
        code: 'INVALID_COMMAND',
        requiredLevel: 2,
        reason: 'Fan speedPct must be between 0 and 100.',
      };
    }
  }

  if (cmd.type === 'home_axes') {
    if (!['X', 'Y', 'Z', 'XYZ'].includes(String(cmd.axes))) {
      return {
        allowed: false,
        code: 'INVALID_COMMAND',
        requiredLevel: 2,
        reason: 'home_axes must target X, Y, Z, or XYZ.',
      };
    }
  }

  if (readOnlyPhase) {
    return {
      allowed: false,
      code: 'READ_ONLY_PHASE',
      requiredLevel: 2,
      reason:
        'Read-only safety lock is active on this printer profile. Disable read-only mode to issue control commands.',
    };
  }

  if (options.capabilities) {
    const caps = options.capabilities;
    const capMap: Record<PrinterWriteCommand['type'], boolean> = {
      upload_gcode: Boolean(caps.uploadGcode),
      start_print: Boolean(caps.printControl),
      pause_print: Boolean(caps.pauseResume),
      resume_print: Boolean(caps.pauseResume),
      cancel_print: Boolean(caps.cancelPrint),
      set_heaters: Boolean(caps.heaterControl),
      set_fan: Boolean(caps.fanControl),
      home_axes: Boolean(caps.motionControl),
      emergency_stop: Boolean(caps.emergencyStop),
    };
    if (!capMap[cmd.type]) {
      return {
        allowed: false,
        code: 'UNSUPPORTED_CAPABILITY',
        requiredLevel: isEmergencyStopCmd ? 3 : 2,
        reason:
          isEmergencyStopCmd && caps.emergencyStopSemantics === 'unsupported'
            ? 'This printer protocol does not provide a native emergency-stop endpoint. Use cancel_print or the physical power switch.'
            : `Command "${cmd.type}" is not supported by this printer adapter's declared capabilities.`,
      };
    }
  }

  // Phase 3 safety gate: hardware emergency_stop is immediate (no confirmation delay)
  // when authorized and supported; all other state-changing commands require confirmation.
  const needsConfirmation =
    cmd.type === 'upload_gcode' ||
    cmd.type === 'start_print' ||
    cmd.type === 'pause_print' ||
    cmd.type === 'resume_print' ||
    cmd.type === 'cancel_print' ||
    cmd.type === 'set_heaters' ||
    cmd.type === 'set_fan' ||
    cmd.type === 'home_axes';

  if (needsConfirmation && !options.confirmed) {
    return {
      allowed: false,
      code: 'CONFIRMATION_REQUIRED',
      requiredLevel: 2,
      reason: `Explicit Level 2 confirmation is required before executing "${cmd.type}".`,
    };
  }

  return {
    allowed: true,
    code: 'ALLOWED',
    requiredLevel: isEmergencyStopCmd ? 3 : 2,
    reason: isEmergencyStopCmd
      ? 'Hardware emergency-stop command authorized. Note: sending a firmware E-Stop command does not guarantee physical safety.'
      : 'Command validated and authorized.',
  };
}
