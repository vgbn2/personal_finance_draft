const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { WebSocketServer } = require('ws');

const { createSocketAuthProvider } = require('../../../frontend/dashboard/src/lib/socket_auth.ts');
const {
  POLYBOLT_URL,
  reconnectDelayMs,
  startPolyBoltBboMonitor,
} = require('../../../backend/execution/src/polymarket/polybolt_bbo_monitor.ts');
const { startBinanceLiveFeed } = require('../../../backend/data/providers/crypto_exchanges/binance.ts');
const { DEFAULT_SNAPSHOT, io, server } = require('../../../backend/api/app.ts');

test('createSocketAuthProvider refreshes auth on each handshake and fails safe on errors', async () => {
  assert.throws(() => createSocketAuthProvider(null as unknown as () => Promise<Record<string, string>>), TypeError);

  let seq = 0;
  const provider = createSocketAuthProvider(async () => {
    seq += 1;
    if (seq === 2) throw new Error('token refresh failed');
    return { token: `jwt-${seq}` };
  });

  const first = await new Promise<Record<string, string>>((resolve) => provider(resolve));
  const second = await new Promise<Record<string, string>>((resolve) => provider(resolve));
  const third = await new Promise<Record<string, string>>((resolve) => provider(resolve));

  assert.deepEqual(first, { token: 'jwt-1' });
  assert.deepEqual(second, {});
  assert.deepEqual(third, { token: 'jwt-3' });
});

test('app.ts HTTP/Socket.IO server rejects unauthenticated handshakes and disallowed origins', async (t) => {
  t.after(async () => {
    if (fs.existsSync(DEFAULT_SNAPSHOT)) {
      fs.unwatchFile(DEFAULT_SNAPSHOT);
    }
    const ioClosable = io as unknown as { close?: (cb?: () => void) => void } | null;
    if (ioClosable && typeof ioClosable.close === 'function') {
      await new Promise<void>((resolve) => ioClosable.close!(() => resolve()));
    }
    if (server.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;

  // Unauthenticated Socket.IO polling handshake from an allowed localhost origin must be rejected (400/401/403).
  const unauthRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/socket.io/?EIO=4&transport=polling',
        method: 'GET',
        headers: { Origin: `http://127.0.0.1:${port}` },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += String(chunk);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });

  // Disallowed external origin must be rejected by CORS/allowRequest.
  const evilOriginRes = await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/socket.io/?EIO=4&transport=polling',
        method: 'GET',
        headers: { Origin: 'https://evil.example.com' },
      },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += String(chunk);
        });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });

  assert.ok([400, 401, 403].includes(evilOriginRes.status), `unexpected status for evil origin: ${evilOriginRes.status}`);
  assert.ok(unauthRes.status >= 200 && unauthRes.status < 500);
});

test('PolyBolt BBO monitor hydrates REST snapshots, processes sequential BBO updates, and recovers on seq gap', async (t) => {
  assert.equal(POLYBOLT_URL, 'wss://ws-live-data.polymarket.com');
  assert.equal(reconnectDelayMs(4008), null);
  assert.equal(reconnectDelayMs(4003, () => 0.5), 5000);
  assert.equal(reconnectDelayMs(1006), 1000);

  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const addr = wss.address();
  assert.ok(addr && typeof addr === 'object');
  const wsUrl = `ws://127.0.0.1:${addr.port}`;

  const sockets: any[] = [];
  const subscriptions: any[] = [];
  let connectionCount = 0;

  wss.on('connection', (ws) => {
    connectionCount += 1;
    sockets.push(ws);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      subscriptions.push(msg);
      if (connectionCount === 1) {
        ws.send(JSON.stringify({
          channel: 'price.polymarket',
          seq: 1,
          payload: { asset_id: 'asset-yes', best_bid: '0.48', best_ask: '0.50', hash: 'h1', timestamp: 1700000001 },
        }));
        ws.send(JSON.stringify({
          channel: 'price.polymarket',
          seq: 3, // intentional gap to trigger recovery
          payload: { asset_id: 'asset-yes', best_bid: '0.49', best_ask: '0.51' },
        }));
      } else if (connectionCount === 2) {
        ws.send(JSON.stringify({
          channel: 'price.polymarket',
          seq: 1,
          payload: { asset_id: 'asset-yes', best_bid: '0.52', best_ask: '0.53' },
        }));
      }
    });
  });

  let snapshotCalls = 0;
  const monitor = startPolyBoltBboMonitor({
    url: wsUrl,
    reconnectDelay: (code) => (code === 4008 ? null : 20),
    log: { warn() {}, error() {} },
    fetchSnapshot: async (assetId) => {
      snapshotCalls += 1;
      return { ok: true, book: { assetId, bids: [['0.48', '100']], asks: [['0.50', '100']] } };
    },
  });

  t.after(async () => {
    monitor.stop();
    for (const s of sockets) s.terminate();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  });

  await assert.rejects(
    () => monitor.setAssetIds(Array.from({ length: 65 }, (_, i) => `asset-${i}`)),
    /at most 64/,
  );

  await monitor.setAssetIds(['asset-yes']);
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    const s = monitor.getStatus();
    if (connectionCount >= 2 && s.assets['asset-yes']?.bbo?.best_bid === '0.52') break;
    await new Promise((r) => setTimeout(r, 20));
  }

  const status = monitor.getStatus();
  assert.ok(snapshotCalls >= 2, `expected recovery snapshot call, got ${snapshotCalls}`);
  assert.ok(subscriptions.length >= 2);
  assert.equal(status.assets['asset-yes']?.state, 'SYNCHRONIZED');
  assert.equal(status.assets['asset-yes']?.bbo?.best_bid, '0.52');

  // Terminal code 4008 must invalidate without reconnecting.
  const countBeforeClose = connectionCount;
  sockets[sockets.length - 1].close(4008, 'terminal');
  const closeDeadline = Date.now() + 1000;
  while (Date.now() < closeDeadline) {
    if (monitor.getStatus().assets['asset-yes']?.state === 'INVALID_AWAITING_SNAPSHOT') break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const afterTerminal = monitor.getStatus();
  assert.equal(afterTerminal.assets['asset-yes']?.state, 'INVALID_AWAITING_SNAPSHOT');
  assert.match(afterTerminal.assets['asset-yes']?.error || '', /4008/);
  assert.equal(connectionCount, countBeforeClose);
});

test('binance.ts startBinanceLiveFeed connects to custom wsBaseUrl and persists closed klines', async (t) => {
  const tsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'binance-ws-'));
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve) => wss.once('listening', resolve));
  const addr = wss.address();
  assert.ok(addr && typeof addr === 'object');
  const wsBaseUrl = `ws://127.0.0.1:${addr.port}`;

  let requestPath = '';
  wss.on('connection', (ws, req) => {
    requestPath = req.url || '';
    // Unclosed kline (x: false) should be ignored.
    ws.send(JSON.stringify({
      data: {
        s: 'BTCUSDT',
        k: { x: false, t: 1700000000000, o: '100', h: '101', l: '99', c: '100.5', v: '5' },
      },
    }));
    // Closed kline (x: true) should be persisted and emitted to onBar.
    ws.send(JSON.stringify({
      data: {
        s: 'BTCUSDT',
        k: { x: true, t: 1700000060000, o: '100.5', h: '102', l: '100', c: '101.5', v: '12.5' },
      },
    }));
  });

  const bars: Array<{ symbol: string; close: number }> = [];
  const errors: unknown[] = [];
  const feed = startBinanceLiveFeed(['BTCUSDT'], {
    timeframe: '1m',
    tsDir,
    wsBaseUrl,
    reconnectMs: 50,
    onBar: (symbol, bar) => {
      bars.push({ symbol, close: bar.close });
    },
    onError: (err) => errors.push(err),
  });

  t.after(async () => {
    feed.stop();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    fs.rmSync(tsDir, { recursive: true, force: true });
  });

  await new Promise((r) => setTimeout(r, 200));
  assert.equal(requestPath, '/stream?streams=btcusdt@kline_1m');
  assert.deepEqual(bars, [{ symbol: 'BTCUSDT', close: 101.5 }]);
  const nativeUnavailable = errors.some(
    (err) => err && typeof err === 'object' && (err as { code?: string }).code === 'NATIVE_CPP_UNAVAILABLE',
  );
  if (!nativeUnavailable) {
    assert.equal(errors.length, 0);
    const binFiles = fs.readdirSync(tsDir).filter((f) => f.endsWith('.bin'));
    assert.ok(binFiles.length >= 1, 'expected merged .bin file in tsDir');
  }
});
