import net from 'node:net';
import os from 'node:os';
import type { DiscoveredPrinter } from '../../src/shared/types';
import { parseCrealityInfo } from './adapter';
import { isPrivateIPv4 } from './security';

interface DiscoveryOptions {
  httpPort?: number;
  wsPort?: number;
  cameraPort?: number;
  timeoutMs?: number;
  concurrency?: number;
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

async function probeHost(
  host: string,
  httpPort: number,
  wsPort: number,
  cameraPort: number,
  timeoutMs: number
): Promise<DiscoveredPrinter | null> {
  const started = Date.now();
  const wsOpen = await checkTcpPort(host, wsPort, timeoutMs);
  if (!wsOpen) return null;

  let model: string | null = null;
  let firmwareVersion: string | null = null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs + 250);
  try {
    const resp = await fetch(`http://${host}:${httpPort}/info`, {
      method: 'GET',
      redirect: 'error',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (resp.ok) {
      const text = await resp.text();
      if (text.trim()) {
        const info = parseCrealityInfo(JSON.parse(text));
        model = info.model;
        firmwareVersion = info.firmwareVersion;
      }
    }
  } catch {
    // Host has Creality WS port open even if /info didn't answer JSON
  } finally {
    clearTimeout(timer);
  }

  const cameraLikelyAvailable = await checkTcpPort(host, cameraPort, Math.min(450, timeoutMs));

  return {
    host,
    httpPort,
    wsPort,
    provider: 'creality-stock',
    model,
    firmwareVersion,
    cameraLikelyAvailable,
    responseMs: Date.now() - started,
  };
}

/**
 * Scans private IPv4 /24 LAN subnets for printers exposing Creality stock WS port 9999.
 * Never scans public networks and never returns simulated devices.
 */
export async function discoverLanPrinters(
  options: DiscoveryOptions = {}
): Promise<{ subnetsScanned: string[]; printers: DiscoveredPrinter[] }> {
  const httpPort = options.httpPort ?? 80;
  const wsPort = options.wsPort ?? 9999;
  const cameraPort = options.cameraPort ?? 8080;
  const timeoutMs = options.timeoutMs ?? 450;
  const concurrency = Math.max(4, Math.min(40, options.concurrency ?? 24));

  const subnets = getLocalPrivateSubnets();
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
    const results = await Promise.all(
      batch.map((host) => probeHost(host, httpPort, wsPort, cameraPort, timeoutMs))
    );
    for (const item of results) {
      if (item) found.push(item);
    }
  }

  return { subnetsScanned: subnets, printers: found };
}
