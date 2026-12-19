// Opt-in read-only probe for a real Creality Ender 3 V3 KE on your local LAN.
// Usage: CREALITY_LIVE_IP=192.168.1.120 npm run test:printer:live
// Strictly read-only: NEVER uploads files or starts/modifies a print job.
import net from 'node:net';
import WebSocket from 'ws';

const ip = (process.env.CREALITY_LIVE_IP || '').trim();
const httpPort = Number(process.env.CREALITY_HTTP_PORT || 80);
const wsPort = Number(process.env.CREALITY_WS_PORT || 9999);

function isPrivateIPv4(addr) {
  if (!net.isIPv4(addr)) return false;
  const [a, b] = addr.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

if (!ip) {
  console.log('Set CREALITY_LIVE_IP to your printer LAN IPv4 address (e.g. CREALITY_LIVE_IP=192.168.1.120 npm run test:printer:live).');
  process.exit(0);
}

if (!isPrivateIPv4(ip)) {
  console.error(`Refusing to probe non-private IPv4 address: ${ip}`);
  process.exit(1);
}

async function run() {
  console.log(`Read-only probe against Creality stock printer at ${ip} (HTTP :${httpPort}, WS :${wsPort})...`);
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const resp = await fetch(`http://${ip}:${httpPort}/info`, {
      redirect: 'error',
      signal: controller.signal,
    });
    clearTimeout(timer);
    console.log(`HTTP /info -> ${resp.status}`);
    if (resp.ok) {
      const body = await resp.text();
      console.log(body.slice(0, 600));
    }
  } catch (err) {
    console.warn(`HTTP /info unavailable: ${err instanceof Error ? err.message : String(err)}`);
  }

  await new Promise((resolve) => {
    const ws = new WebSocket(`ws://${ip}:${wsPort}/`, { handshakeTimeout: 3000 });
    let frames = 0;
    const stopTimer = setTimeout(() => {
      ws.close();
      resolve();
    }, 5000);

    ws.on('open', () => {
      console.log('WS connected (read-only listening for 5s)...');
    });
    ws.on('message', (data) => {
      const text = String(data).trim();
      if (text === 'heart_beat' || text === '"heart_beat"') {
        ws.send('ok');
        return;
      }
      frames += 1;
      console.log(`[frame ${frames}] ${text.slice(0, 400)}`);
      if (frames >= 3) {
        clearTimeout(stopTimer);
        ws.close();
        resolve();
      }
    });
    ws.on('error', (err) => {
      console.error(`WS error: ${err.message}`);
      clearTimeout(stopTimer);
      resolve();
    });
    ws.on('close', () => {
      clearTimeout(stopTimer);
      console.log(`Done. Captured ${frames} telemetry frame(s). No write commands were sent.`);
      resolve();
    });
  });
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
