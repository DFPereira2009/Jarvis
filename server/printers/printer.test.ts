import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import type { PrinterProfile } from '../../src/shared/types';
import { LocalStore } from '../store';
import {
  createEmptyTelemetry,
  normalizeCrealityTelemetry,
  parseCrealityInfo,
} from './adapter';
import { CrealityStockAdapter } from './crealityAdapter';
import { PrinterManager } from './manager';
import { MoonrakerAdapter } from './moonrakerAdapter';
import { OctoPrintAdapter } from './octoprintAdapter';
import {
  createPrinterAdapter,
  getProtocolMetadata,
  PRINTER_PROTOCOLS,
  UnsupportedProtocolAdapter,
} from './protocol-registry';
import {
  authorizePrinterCommand,
  isPrivateIPv4,
  validateCameraUrl,
  validateGcodeFilename,
  validatePrinterHost,
  validatePrinterPort,
} from './security';

function makeTestProfile(
  httpPort: number,
  wsPort: number,
  provider: PrinterProfile['provider'] = 'creality-stock'
): PrinterProfile {
  return {
    id: 'prt-test',
    name: `Mock ${provider}`,
    provider,
    host: '127.0.0.1',
    httpPort,
    wsPort,
    cameraEnabled: false,
    addedAt: new Date().toISOString(),
  };
}

test('LAN host validation allows RFC 1918 IPv4 and blocks public, metadata, loopback, and hostnames', () => {
  assert.equal(isPrivateIPv4('192.168.1.42'), true);
  assert.equal(isPrivateIPv4('10.0.4.12'), true);
  assert.equal(isPrivateIPv4('172.16.0.5'), true);
  assert.equal(isPrivateIPv4('172.31.255.254'), true);

  assert.equal(validatePrinterHost('8.8.8.8').ok, false);
  assert.equal(validatePrinterHost('172.32.0.1').ok, false);
  assert.equal(validatePrinterHost('169.254.169.254').ok, false);
  assert.equal(validatePrinterHost('127.0.0.1').ok, false);
  assert.equal(validatePrinterHost('127.0.0.1', { allowLoopback: true }).ok, true);
  assert.equal(validatePrinterHost('printer.local').ok, false);
  assert.equal(validatePrinterHost('http://192.168.1.42').ok, false);
  assert.equal(validatePrinterHost('::1').ok, false);
});

test('Port and camera URL validation block SSRF host pivots and unsafe ports', () => {
  assert.equal(validatePrinterPort(80, 80).ok, true);
  assert.equal(validatePrinterPort(9999, 9999).ok, true);
  assert.equal(validatePrinterPort(8080, 8080).ok, true);
  assert.equal(validatePrinterPort(22, 80).ok, false);
  assert.equal(validatePrinterPort(445, 80).ok, false);
  assert.equal(validatePrinterPort(6379, 80).ok, false);

  assert.equal(
    validateCameraUrl('http://192.168.1.120:8080/?action=stream', '192.168.1.120').ok,
    true
  );
  assert.equal(
    validateCameraUrl('http://192.168.1.121:8080/?action=stream', '192.168.1.120').ok,
    false
  );
  assert.equal(
    validateCameraUrl('http://user:pass@192.168.1.120:8080/?action=stream', '192.168.1.120').ok,
    false
  );
  assert.equal(
    validateCameraUrl('file:///etc/passwd', '192.168.1.120').ok,
    false
  );
});

test('G-code filename validator blocks traversal and non-gcode files', () => {
  assert.equal(validateGcodeFilename('3DBenchy_PLA.gcode').ok, true);
  assert.equal(validateGcodeFilename('bracket.gco').ok, true);
  assert.equal(validateGcodeFilename('../secret.gcode').ok, false);
  assert.equal(validateGcodeFilename('dir/part.gcode').ok, false);
  assert.equal(validateGcodeFilename('dir\\part.gcode').ok, false);
  assert.equal(validateGcodeFilename('payload.exe').ok, false);
  assert.equal(validateGcodeFilename('bad\0name.gcode').ok, false);
});

test('Command authorization enforces Phase 1 read-only, L2 confirmation, and blocks arbitrary G-code', () => {
  const phase1 = authorizePrinterCommand({ type: 'start_print', filename: 'benchy.gcode' }, {
    readOnlyPhase: true,
    confirmed: true,
  });
  assert.equal(phase1.allowed, false);
  assert.equal(phase1.code, 'READ_ONLY_PHASE');

  const rawGcode = authorizePrinterCommand({ type: 'start_print', gcode: 'G28\nM104 S250' }, {
    readOnlyPhase: false,
    confirmed: true,
  });
  assert.equal(rawGcode.allowed, false);
  assert.equal(rawGcode.code, 'ARBITRARY_GCODE_BLOCKED');

  const eStop = authorizePrinterCommand({ type: 'pause_print' }, {
    readOnlyPhase: false,
    confirmed: true,
    emergencyStop: true,
  });
  assert.equal(eStop.allowed, false);
  assert.equal(eStop.code, 'EMERGENCY_STOP');

  const unconfirmed = authorizePrinterCommand({ type: 'cancel_print' }, {
    readOnlyPhase: false,
    confirmed: false,
  });
  assert.equal(unconfirmed.allowed, false);
  assert.equal(unconfirmed.code, 'CONFIRMATION_REQUIRED');

  const confirmed = authorizePrinterCommand({ type: 'start_print', filename: 'benchy.gcode' }, {
    readOnlyPhase: false,
    confirmed: true,
  });
  assert.equal(confirmed.allowed, true);
  assert.equal(confirmed.code, 'ALLOWED');
});

test('Telemetry normalization preserves honest nulls and parses Creality payloads', () => {
  const empty = createEmptyTelemetry();
  assert.equal(empty.nozzleTempC, null);
  assert.equal(empty.bedTempC, null);
  assert.equal(empty.progressPct, null);
  assert.equal(empty.samples.length, 0);

  const info = parseCrealityInfo({ model: 'Generic Creality Printer', modelVersion: '1.1.0.15' });
  assert.equal(info.model, 'Generic Creality Printer');
  assert.equal(info.firmwareVersion, '1.1.0.15');

  const partial = normalizeCrealityTelemetry({ nozzleTemp: 204.6 }, empty, '2026-12-19T10:00:00.000Z');
  assert.equal(partial.changed, true);
  assert.equal(partial.telemetry.nozzleTempC, 204.6);
  assert.equal(partial.telemetry.bedTempC, null);
  assert.equal(partial.telemetry.fileName, null);
  assert.equal(partial.telemetry.samples.length, 1);

  const full = normalizeCrealityTelemetry(
    {
      params: {
        nozzleTemp: 205.1,
        targetNozzleTemp: 205,
        bedTemp0: 59.8,
        targetBedTemp0: 60,
        printProgress: 42.4,
        printJobTime: 900,
        printLeftTime: 1234,
        layer: 18,
        TotalLayer: 120,
        printFileName: '/usr/data/printer_data/gcodes/calibration_cube.gcode',
        state: 1,
        fanPct: 80,
      },
    },
    partial.telemetry,
    '2026-12-19T10:00:05.000Z'
  );
  assert.equal(full.telemetry.jobState, 'printing');
  assert.equal(full.telemetry.progressPct, 42);
  assert.equal(full.telemetry.bedTempC, 59.8);
  assert.equal(full.telemetry.currentLayer, 18);
  assert.equal(full.telemetry.totalLayers, 120);
  assert.equal(full.telemetry.fileName, 'calibration_cube.gcode');
  assert.equal(full.telemetry.fanSpeedPct, 80);
  assert.equal(full.telemetry.samples.length, 2);

  const ignored = normalizeCrealityTelemetry({ unknownField: 123 }, full.telemetry);
  assert.equal(ignored.changed, false);
});

test('CrealityStockAdapter connects to mock HTTP+WS printer, responds to heartbeat, and ignores bad JSON', async () => {
  const httpServer = http.createServer((req, res) => {
    if (req.url === '/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ model: 'Stock Creality Test', modelVersion: '1.1.0.15' }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const wsServer = new WebSocketServer({ port: 0, host: '127.0.0.1' });

  await Promise.all([
    new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve)),
    new Promise<void>((resolve) => wsServer.once('listening', () => resolve())),
  ]);

  const httpPort = (httpServer.address() as { port: number }).port;
  const wsPort = (wsServer.address() as { port: number }).port;

  let receivedHeartbeatAck = false;
  wsServer.on('connection', (socket) => {
    socket.send('not-json{{{');
    socket.send('heart_beat');
    socket.send(
      JSON.stringify({
        nozzleTemp: 210.5,
        targetNozzleTemp: 210,
        bedTemp0: 60.2,
        targetBedTemp0: 60,
        printProgress: 65,
        printLeftTime: 480,
        printFileName: 'test_bracket.gcode',
        state: 1,
      })
    );
    socket.on('message', (data) => {
      if (String(data) === 'ok') receivedHeartbeatAck = true;
    });
  });

  const adapter = new CrealityStockAdapter(makeTestProfile(httpPort, wsPort), {
    allowLoopback: true,
    allowEphemeralPorts: true,
    autoReconnect: false,
    heartbeatIntervalMs: 5000,
    readOnlyPhase: true,
  });

  try {
    await adapter.connect();
    await new Promise((r) => setTimeout(r, 150));

    const snap = adapter.getSnapshot();
    assert.equal(snap.telemetry.connectionState, 'connected');
    assert.equal(snap.telemetry.model, 'Stock Creality Test');
    assert.equal(snap.telemetry.firmwareVersion, '1.1.0.15');
    assert.equal(snap.telemetry.nozzleTempC, 210.5);
    assert.equal(snap.telemetry.bedTempC, 60.2);
    assert.equal(snap.telemetry.progressPct, 65);
    assert.equal(snap.telemetry.fileName, 'test_bracket.gcode');
    assert.equal(snap.telemetry.jobState, 'printing');
    assert.equal(snap.telemetry.samples.length, 1);
    assert.equal(receivedHeartbeatAck, true);

    const blocked = await adapter.executeCommand(
      { type: 'start_print', filename: 'test_bracket.gcode' },
      { confirmed: true }
    );
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.code, 'READ_ONLY_PHASE');

    adapter.disconnect();
    assert.equal(adapter.getSnapshot().telemetry.connectionState, 'disconnected');
  } finally {
    adapter.dispose();
    wsServer.close();
    httpServer.close();
  }
});

test('CrealityStockAdapter reports error cleanly when printer port is unreachable', async () => {
  const probe = http.createServer();
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const deadPort = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));

  const adapter = new CrealityStockAdapter(makeTestProfile(deadPort, deadPort), {
    allowLoopback: true,
    allowEphemeralPorts: true,
    autoReconnect: false,
    httpTimeoutMs: 500,
  });

  try {
    await adapter.connect();
    const snap = adapter.getSnapshot();
    assert.ok(
      snap.telemetry.connectionState === 'error' ||
        snap.telemetry.connectionState === 'disconnected'
    );
    assert.equal(snap.telemetry.nozzleTempC, null);
    assert.equal(snap.telemetry.samples.length, 0);
  } finally {
    adapter.dispose();
  }
});

test('CrealityStockAdapter disposes safely while WebSocket is still connecting', async () => {
  const adapter = new CrealityStockAdapter(makeTestProfile(9, 9), {
    allowLoopback: true,
    allowEphemeralPorts: true,
    autoReconnect: false,
    httpTimeoutMs: 1000,
  });
  const pending = adapter.connect();
  await new Promise((r) => setTimeout(r, 20));
  adapter.dispose();
  await pending;
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(true, true);
});

test('MoonrakerAdapter handles telemetry, file listing, 401 auth errors, and confirmation-gated write commands', async () => {
  let requireAuthKey = false;
  const receivedCommands: Array<{ url: string; body: string }> = [];

  const server = http.createServer((req, res) => {
    if (requireAuthKey && req.headers['x-api-key'] !== 'moon-secret') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized' }));
      return;
    }

    const url = req.url || '/';
    if (url === '/printer/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          result: { hostname: 'voron-24', software_version: 'v0.12.0-100' },
        })
      );
      return;
    }
    if (url.startsWith('/printer/objects/query')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          result: {
            status: {
              extruder: { temperature: 215.4, target: 215 },
              heater_bed: { temperature: 60.1, target: 60 },
              print_stats: {
                state: 'printing',
                filename: 'functional_bracket.gcode',
                print_duration: 600,
                info: { current_layer: 12, total_layer: 90 },
              },
              virtual_sdcard: { progress: 0.37 },
              fan: { speed: 0.75 },
            },
          },
        })
      );
      return;
    }
    if (url.startsWith('/server/files/list')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          result: [{ path: 'functional_bracket.gcode', size: 123456, modified: 1700000000 }],
        })
      );
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        receivedCommands.push({ url, body });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ result: 'ok' }));
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const roAdapter = new MoonrakerAdapter(makeTestProfile(port, port, 'moonraker'), {
    allowLoopback: true,
    allowEphemeralPorts: true,
    pollIntervalMs: 10000,
    readOnlyPhase: true,
  });

  const rwAdapter = new MoonrakerAdapter(makeTestProfile(port, port, 'moonraker'), {
    allowLoopback: true,
    allowEphemeralPorts: true,
    pollIntervalMs: 10000,
    readOnlyPhase: false,
    getApiKey: () => 'moon-secret',
  });

  try {
    const testRes = await roAdapter.testConnection();
    assert.equal(testRes.ok, true);
    assert.equal(testRes.info?.firmwareVersion, 'v0.12.0-100');

    await roAdapter.connect();
    const snap = roAdapter.getSnapshot();
    assert.equal(snap.telemetry.connectionState, 'connected');
    assert.equal(snap.telemetry.nozzleTempC, 215.4);
    assert.equal(snap.telemetry.progressPct, 37);
    assert.equal(snap.telemetry.fanSpeedPct, 75);
    assert.equal(snap.telemetry.files?.length, 1);

    const blockedReadOnly = await roAdapter.executeCommand(
      { type: 'pause_print' },
      { confirmed: true }
    );
    assert.equal(blockedReadOnly.allowed, false);
    assert.equal(blockedReadOnly.code, 'READ_ONLY_PHASE');

    const unconfirmedWrite = await rwAdapter.executeCommand(
      { type: 'pause_print' },
      { confirmed: false }
    );
    assert.equal(unconfirmedWrite.allowed, false);
    assert.equal(unconfirmedWrite.code, 'CONFIRMATION_REQUIRED');

    requireAuthKey = true;
    const paused = await rwAdapter.executeCommand(
      { type: 'pause_print' },
      { confirmed: true }
    );
    assert.equal(paused.allowed, true);
    assert.equal(paused.executed, true);

    const heated = await rwAdapter.executeCommand(
      { type: 'set_heaters', nozzleTargetC: 210, bedTargetC: 60 },
      { confirmed: true }
    );
    assert.equal(heated.executed, true);
    assert.ok(receivedCommands.some((c) => c.url === '/printer/print/pause'));
    assert.ok(receivedCommands.some((c) => c.url === '/printer/gcode/script'));

    const unauthorized = new MoonrakerAdapter(makeTestProfile(port, port, 'moonraker'), {
      allowLoopback: true,
      allowEphemeralPorts: true,
      pollIntervalMs: 10000,
    });
    const authFail = await unauthorized.testConnection();
    assert.equal(authFail.ok, false);
    assert.match(authFail.error || '', /401/);
    unauthorized.dispose();
  } finally {
    roAdapter.dispose();
    rwAdapter.dispose();
    server.close();
  }
});

test('OctoPrintAdapter handles telemetry, 409 offline serial state, 401 auth failure, and confirmed job cancel', async () => {
  let serialOffline = false;
  let cancelCalled = false;

  const server = http.createServer((req, res) => {
    if (req.headers['x-api-key'] !== 'octo-key') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid API key' }));
      return;
    }

    const url = req.url || '/';
    if (url === '/api/version') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ server: '1.10.2', text: 'OctoPrint 1.10.2' }));
      return;
    }
    if (url === '/api/printer') {
      if (serialOffline) {
        res.writeHead(409, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Printer is not operational' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          state: { text: 'Printing', flags: { printing: true } },
          temperature: {
            tool0: { actual: 205.2, target: 205 },
            bed: { actual: 59.9, target: 60 },
          },
        })
      );
      return;
    }
    if (url === '/api/job') {
      if (req.method === 'POST') {
        cancelCalled = true;
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          job: { file: { name: 'calibration_cube.gcode' } },
          progress: { completion: 54.6, printTime: 400, printTimeLeft: 320 },
          state: 'Printing',
        })
      );
      return;
    }
    if (url === '/api/files/local') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          files: [{ name: 'calibration_cube.gcode', path: 'calibration_cube.gcode', size: 42000 }],
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;

  const adapter = new OctoPrintAdapter(makeTestProfile(port, port, 'octoprint'), {
    allowLoopback: true,
    allowEphemeralPorts: true,
    pollIntervalMs: 10000,
    readOnlyPhase: false,
    getApiKey: () => 'octo-key',
  });

  try {
    await adapter.connect();
    const snap = adapter.getSnapshot();
    assert.equal(snap.telemetry.connectionState, 'connected');
    assert.equal(snap.telemetry.firmwareVersion, 'OctoPrint 1.10.2');
    assert.equal(snap.telemetry.nozzleTempC, 205.2);
    assert.equal(snap.telemetry.progressPct, 55);
    assert.equal(snap.telemetry.jobState, 'printing');
    assert.equal(snap.telemetry.files?.length, 1);

    const cancelled = await adapter.executeCommand({ type: 'cancel_print' }, { confirmed: true });
    assert.equal(cancelled.executed, true);
    assert.equal(cancelCalled, true);

    serialOffline = true;
    const offlineAdapter = new OctoPrintAdapter(makeTestProfile(port, port, 'octoprint'), {
      allowLoopback: true,
      allowEphemeralPorts: true,
      pollIntervalMs: 10000,
      getApiKey: () => 'octo-key',
    });
    await offlineAdapter.connect();
    assert.equal(offlineAdapter.getSnapshot().telemetry.connectionState, 'connected');
    assert.equal(offlineAdapter.getSnapshot().telemetry.jobState, 'idle');
    offlineAdapter.dispose();
  } finally {
    adapter.dispose();
    server.close();
  }
});

test('ProtocolRegistry marks unsupported protocols honestly and PrinterManager enforces LAN scan authorization', async () => {
  assert.equal(getProtocolMetadata('creality-stock')?.supportStatus, 'implemented');
  assert.equal(getProtocolMetadata('moonraker')?.supportStatus, 'implemented');
  assert.equal(getProtocolMetadata('octoprint')?.supportStatus, 'implemented');
  assert.equal(getProtocolMetadata('bambu-lan')?.supportStatus, 'unsupported');
  assert.equal(getProtocolMetadata('prusalink')?.supportStatus, 'unsupported');
  assert.equal(getProtocolMetadata('duet')?.supportStatus, 'unsupported');
  assert.ok(PRINTER_PROTOCOLS.length >= 6);

  const unsupported = createPrinterAdapter(makeTestProfile(8883, 8883, 'bambu-lan'));
  assert.ok(unsupported instanceof UnsupportedProtocolAdapter);
  const blocked = await unsupported.executeCommand({ type: 'pause_print' }, { confirmed: true });
  assert.equal(blocked.allowed, false);
  assert.match(blocked.reason, /not implemented/i);
  unsupported.dispose();

  const mockState = createEmptyStateForTest();
  const fakeStore = {
    getState: () => mockState,
    update: (fn: (draft: typeof mockState) => void) => fn(mockState),
    addAudit: () => undefined,
  } as unknown as LocalStore;
  const manager = new PrinterManager(fakeStore, () => {});
  try {
    await assert.rejects(
      () => manager.discover({ authorized: false }),
      /requires explicit user authorization/i
    );

    const badAdd = await manager.addPrinter({ provider: 'bambu-lan', host: '192.168.1.90' });
    assert.equal(badAdd.ok, false);

    const okAdd = await manager.addPrinter({ provider: 'moonraker', host: '192.168.1.91' });
    assert.equal(okAdd.ok, true);
    if (okAdd.ok) {
      assert.equal(okAdd.snapshot.profile.name, '3D Printer (192.168.1.91)');
      assert.equal(okAdd.snapshot.profile.provider, 'moonraker');
    }
  } finally {
    manager.shutdown();
  }
});

function createEmptyStateForTest() {
  return {
    emergencyStop: false,
    printers: [] as PrinterProfile[],
  };
}
