import net from 'node:net';
import os from 'node:os';
import type { DiscoveredPrinter, PrinterProviderId } from '../../src/shared/types';
import { parseCrealityInfo } from './adapter';
import { isPrivateIPv4 } from './security';

interface DiscoveryOptions {
  timeoutMs?: number;
  concurrency?: number;
  protocols?: PrinterProviderId[];
  subnetsOverride?: string[];
  probeTargetHost?: string;
}

function getLocalPrivateSubnets(): string[] {
  const interfaces = os.networkInterfaces();
  const subnets = new Set<string>();
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (!isPrivateIPv4(entry.address)) continue;
      const parts = entry.address.split('.');
      if (parts.length === 4) {
        subnets.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
      }
    }
  }
  return [...subnets];
}

function checkTcpPort(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
    socket.connect(port, host);
  });
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs: number,
  headers: Record<string, string> = {}
): Promise<{ ok: boolean; status: number; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: 'application/json', ...headers },
    });
    if (!resp.ok) {
      return { ok: false, status: resp.status, data: null };
    }
    const text = await resp.text();
    if (!text.trim()) return { ok: true, status: resp.status, data: {} };
    return { ok: true, status: resp.status, data: JSON.parse(text) };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
  }
}

async function probeHostProtocols(
  host: string,
  timeoutMs: number,
  protocols: Set<PrinterProviderId>
): Promise<DiscoveredPrinter[]> {
  const found: DiscoveredPrinter[] = [];

  // 1. Probe Moonraker / Klipper (:7125)
  if (protocols.has('moonraker') || protocols.has('klipper')) {
    const started = Date.now();
    if (await checkTcpPort(host, 7125, timeoutMs)) {
      const infoRes = await fetchJsonWithTimeout(
        `http://${host}:7125/printer/info`,
        timeoutMs + 300
      );
      if (infoRes.ok || infoRes.status === 401 || infoRes.status === 403) {
        const result = (infoRes.data as { result?: { hostname?: string; software_version?: string } })
          ?.result;
        const camOpen = await checkTcpPort(host, 80, Math.min(350, timeoutMs));
        found.push({
          host,
          httpPort: 7125,
          wsPort: 7125,
          provider: 'moonraker',
          protocolLabel: 'Klipper / Moonraker API',
          model: result?.hostname ?? null,
          firmwareVersion: result?.software_version ?? null,
          cameraLikelyAvailable: camOpen,
          requiresApiKey: infoRes.status === 401 || infoRes.status === 403,
          responseMs: Date.now() - started,
        });
      }
    }
  }

  // 2. Probe OctoPrint (:5000)
  if (protocols.has('octoprint')) {
    const started = Date.now();
    if (await checkTcpPort(host, 5000, timeoutMs)) {
      const verRes = await fetchJsonWithTimeout(
        `http://${host}:5000/api/version`,
        timeoutMs + 300
      );
      if (verRes.ok || verRes.status === 401 || verRes.status === 403) {
        const data = verRes.data as { server?: string; text?: string } | null;
        const camOpen = await checkTcpPort(host, 80, Math.min(350, timeoutMs));
        found.push({
          host,
          httpPort: 5000,
          wsPort: 5000,
          provider: 'octoprint',
          protocolLabel: 'OctoPrint REST API',
          model: null,
          firmwareVersion: data?.text ?? data?.server ?? null,
          cameraLikelyAvailable: camOpen,
          requiresApiKey: verRes.status === 401 || verRes.status === 403,
          responseMs: Date.now() - started,
        });
      }
    }
  }

  // 3. Probe Creality Stock Firmware (WS :9999 + HTTP :80 /info)
  if (protocols.has('creality-stock')) {
    const started = Date.now();
    if (await checkTcpPort(host, 9999, timeoutMs)) {
      let model: string | null = null;
      let firmwareVersion: string | null = null;
      const infoRes = await fetchJsonWithTimeout(`http://${host}:80/info`, timeoutMs + 250);
      if (infoRes.ok && infoRes.data) {
        const parsed = parseCrealityInfo(infoRes.data);
        model = parsed.model;
        firmwareVersion = parsed.firmwareVersion;
      }
      const cameraLikelyAvailable = await checkTcpPort(host, 8080, Math.min(400, timeoutMs));
      found.push({
        host,
        httpPort: 80,
        wsPort: 9999,
        provider: 'creality-stock',
        protocolLabel: 'Creality Stock LAN',
        model,
        firmwareVersion,
        cameraLikelyAvailable,
        requiresApiKey: false,
        responseMs: Date.now() - started,
      });
    }
  }

  return found;
}

/**
 * Scans private IPv4 /24 LAN subnets for printers exposing Creality (:9999),
 * Moonraker (:7125), or OctoPrint (:5000) endpoints.
 * Never scans public networks and never returns simulated devices.
 */
export async function discoverLanPrinters(
  options: DiscoveryOptions = {}
): Promise<{ subnetsScanned: string[]; printers: DiscoveredPrinter[] }> {
  const timeoutMs = options.timeoutMs ?? 400;
  const concurrency = Math.max(4, Math.min(40, options.concurrency ?? 24));
  const protocols = new Set<PrinterProviderId>(
    options.protocols && options.protocols.length > 0
      ? options.protocols
      : ['creality-stock', 'moonraker', 'octoprint']
  );

  if (options.probeTargetHost) {
    const found = await probeHostProtocols(options.probeTargetHost, timeoutMs, protocols);
    return { subnetsScanned: [options.probeTargetHost], printers: found };
  }

  const subnets = options.subnetsOverride ?? getLocalPrivateSubnets();
  if (subnets.length === 0) {
    return { subnetsScanned: [], printers: [] };
  }

  const targets: string[] = [];
  for (const subnet of subnets) {
    for (let octet = 1; octet <= 254; octet++) {
      targets.push(`${subnet}.${octet}`);
    }
  }

  const found: DiscoveredPrinter[] = [];
  for (let i = 0; i < targets.length; i += concurrency) {
    const batch = targets.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map((host) => probeHostProtocols(host, timeoutMs, protocols))
    );
    for (const items of batchResults) {
      for (const item of items) found.push(item);
    }
  }

  return { subnetsScanned: subnets, printers: found };
}
