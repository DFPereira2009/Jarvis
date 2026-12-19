import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { WebSocketServer } from 'ws';
import type { PrinterProfile } from '../../src/shared/types';
import {
  createEmptyTelemetry,
  normalizeCrealityTelemetry,
  parseCrealityInfo,
} from './adapter';
import { CrealityStockAdapter } from './crealityAdapter';
import {
  authorizePrinterCommand,
  isPrivateIPv4,
  validateCameraUrl,
  validateGcodeFilename,
  validatePrinterHost,
  validatePrinterPort,
} from './security';

function makeTestProfile(httpPort: number, wsPort: number): PrinterProfile {
  return {
    id: 'prt-test',
    name: 'Mock KE',
    provider: 'creality-stock',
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

  const info = parseCrealityInfo({ model: 'Ender-3 V3 KE', modelVersion: '1.1.0.15' });
  assert.equal(info.model, 'Ender-3 V3 KE');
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
      res.end(JSON.stringify({ model: 'Ender-3 V3 KE', modelVersion: '1.1.0.15' }));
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
    assert.equal(snap.telemetry.model, 'Ender-3 V3 KE');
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
  // Reserve and immediately close a port so nothing listens on it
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
