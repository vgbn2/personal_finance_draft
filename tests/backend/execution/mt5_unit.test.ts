const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const { MagicCodec } = require('../../../backend/execution/intergrations/MT5/mt5_magic_codec.ts');
const {
  MT5_PROFILE_SLOTS,
  decryptSecret,
  deleteMt5Profile,
  encryptSecret,
  getMt5Profile,
  getMt5ProfileChoices,
  listMt5Profiles,
  normalizeMt5Slot,
  slotLabel,
  summarizeMt5Profile,
  upsertMt5Profile,
} = require('../../../backend/execution/intergrations/MT5/mt5_profiles.ts');
const { buildMt5Report, resolveMt5Settings } = require('../../../backend/execution/brokers/mt5_env.ts');
const { Mt5Adapter } = require('../../../backend/execution/src/adapters/mt5_adapter.ts');

test('MagicCodec encodes and decodes 64-bit MT5 magic numbers with clear sign bit', () => {
  assert.equal(MagicCodec.SYSTEM_ID, 0x534f);

  const encoded = MagicCodec.encode({
    strategyId: 'alpha_breakout_v2',
    timeframeMinutes: 60,
    instanceId: 42,
  });
  const decoded = MagicCodec.decode(encoded);
  assert.equal(decoded.systemId, MagicCodec.SYSTEM_ID);
  assert.equal(decoded.strategyId, MagicCodec.crc16('alpha_breakout_v2'));
  assert.equal(decoded.timeframeMinutes, 60);
  assert.equal(decoded.instanceId, 42);
  assert.ok(BigInt(encoded) < (1n << 63n), 'sign bit must remain clear for signed MQL5');

  const numericStrategy = MagicCodec.encode({
    systemId: 0x1234,
    strategyId: 0xabcd,
    timeframeMinutes: 1440,
    instanceId: 65535,
  });
  assert.deepEqual(MagicCodec.decode(numericStrategy), {
    systemId: 0x1234,
    strategyId: 0xabcd,
    timeframeMinutes: 1440,
    instanceId: 65535,
  });
});

test('mt5_profiles normalizes slots, encrypts vault secrets, and omits secrets from summaries', (t) => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt5-vault-'));
  t.after(() => fs.rmSync(vaultDir, { recursive: true, force: true }));

  assert.equal(normalizeMt5Slot('prop'), 'propfirm');
  assert.equal(normalizeMt5Slot('DEMO'), 'test');
  assert.equal(normalizeMt5Slot('production'), 'live');
  assert.equal(normalizeMt5Slot('unknown_slot'), '');
  assert.equal(slotLabel('prop'), 'Propfirm');
  assert.deepEqual(
    getMt5ProfileChoices().map((c) => c.value),
    MT5_PROFILE_SLOTS,
  );

  const ciphertext = encryptSecret('s3cr3t-pass', { baseDir: vaultDir });
  assert.ok(ciphertext.startsWith('v1:'));
  assert.equal(decryptSecret(ciphertext, { baseDir: vaultDir }), 's3cr3t-pass');
  assert.throws(() => decryptSecret('invalid-payload', { baseDir: vaultDir }), /Invalid MT5 secret payload/);

  const summary = upsertMt5Profile(
    {
      slot: 'demo',
      login: '12345678',
      server: 'Headway-Demo',
      password: 'vault-password-1',
      terminalPath: '/opt/mt5/terminal64.exe',
    },
    { baseDir: vaultDir },
  );
  assert.ok(summary);
  assert.equal(summary.slot, 'test');
  assert.equal(summary.has_password, true);
  assert.equal('password' in summary, false);
  assert.equal('password_ciphertext' in summary, false);

  const withoutSecret = getMt5Profile('test', { baseDir: vaultDir, env: {} });
  assert.ok(withoutSecret);
  assert.equal('password' in withoutSecret, false);

  const withSecret = getMt5Profile('test', { baseDir: vaultDir, includeSecret: true, env: {} }) as Record<string, unknown> | null;
  assert.ok(withSecret);
  assert.equal(withSecret.password, 'vault-password-1');

  const envFallback = getMt5Profile('live', {
    baseDir: vaultDir,
    env: {
      MT5_LIVE_LOGIN: '998877',
      MT5_LIVE_SERVER: 'Headway-Real',
      MT5_LIVE_PASSWORD: 'env-password',
    },
  });
  assert.ok(envFallback);
  assert.equal(envFallback.login, '998877');
  assert.equal('password' in envFallback, false);

  const listed = listMt5Profiles({ baseDir: vaultDir, env: {} });
  assert.equal(listed.length, 3);
  assert.equal(summarizeMt5Profile(null), null);

  const removed = deleteMt5Profile('test', { baseDir: vaultDir });
  assert.ok(removed);
  assert.equal(removed.slot, 'test');
  assert.equal(getMt5Profile('test', { baseDir: vaultDir, env: {} }), null);
});

test('mt5_env builds broker report and resolves settings with option overrides', () => {
  const missing = buildMt5Report({});
  assert.equal(missing.broker, 'mt5');
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ['MT5_TERMINAL_ID']);

  const configured = buildMt5Report({
    MT5_TERMINAL_ID: 'term-01',
    SOVEREIGN_HEADWAY_MT5_QUOTES_PATH: '/var/quotes/headway.json',
  });
  assert.equal(configured.ok, true);
  assert.deepEqual(configured.missing, []);

  const resolved = resolveMt5Settings(
    {
      MT5_TERMINAL_ID: 'env-term',
      MT5_METAEDITOR_PATH: '/env/metaeditor.exe',
      HEADWAY_MT5_QUOTES_PATH: '/env/quotes.json',
    },
    { terminalId: 'override-term' },
  );
  assert.deepEqual(resolved, {
    terminalId: 'override-term',
    metaEditorPath: '/env/metaeditor.exe',
    quotesPath: '/env/quotes.json',
  });
});

test('Mt5Adapter handles TCP registration, orders, account/positions/quotes, and disconnects offline', async (t) => {
  const adapter = new Mt5Adapter({
    host: '127.0.0.1',
    port: 0,
    timeoutMs: 1000,
    connectTimeoutMs: 500,
    autoStartServer: false,
  });
  await adapter.startServer();
  const port = adapter.getListeningPort();
  assert.ok(port && port > 0);

  let client: net.Socket | null = null;
  t.after(async () => {
    if (client && !client.destroyed) client.destroy();
    await adapter.stop();
  });

  const received: any[] = [];
  client = net.createConnection({ host: '127.0.0.1', port });
  await new Promise<void>((resolve, reject) => {
    client!.once('connect', resolve);
    client!.once('error', reject);
  });

  const rl = readline.createInterface({ input: client, crlfDelay: Infinity });
  const ackPromise = new Promise<any>((resolve) => {
    rl.on('line', (line) => {
      const msg = JSON.parse(line);
      received.push(msg);
      if (msg.type === 'REGISTER_ACK') {
        resolve(msg);
      } else if (msg.type === 'ORDER_SUBMIT') {
        client!.write(JSON.stringify({ nonce: msg.nonce, ok: true, ticket: 77001 }) + '\n');
      } else if (msg.type === 'POSITION_MODIFY' || msg.type === 'ORDER_CANCEL') {
        client!.write(JSON.stringify({ nonce: msg.nonce, ok: true, ticket: msg.ticket }) + '\n');
      } else if (msg.type === 'ACCOUNT_GET') {
        client!.write(JSON.stringify({ nonce: msg.nonce, ok: true, balance: 10000, equity: 10250, freeMargin: 9500 }) + '\n');
      } else if (msg.type === 'POSITIONS_GET') {
        client!.write(
          JSON.stringify({
            nonce: msg.nonce,
            ok: true,
            positions: [{ ticket: 77001, symbol: 'EURUSD', volume: 0.1, openPrice: 1.085, profit: 12.5, side: 'buy' }],
          }) + '\n',
        );
      } else if (msg.type === 'QUOTE_GET') {
        client!.write(JSON.stringify({ nonce: msg.nonce, ok: true, price: 1.0862 }) + '\n');
      }
    });
  });

  client.write(JSON.stringify({ type: 'REGISTER', account: '12345', server: 'Demo' }) + '\n');
  const ack = await ackPromise;
  assert.equal(ack.ok, true);
  assert.equal(adapter.isConnected(), true);
  assert.equal(adapter.getTerminalInfo()?.account, '12345');

  client.write(JSON.stringify({ type: 'PING' }) + '\n');

  const placed = await adapter.placeOrder({
    instrumentId: 'EURUSD',
    side: 'buy',
    type: 'market',
    quantity: 0.1,
    timeframe: '1h',
    strategyId: 'trend_v1',
    sl: 1.08,
    tp: 1.095,
  });
  assert.deepEqual(placed, { orderId: '77001', status: 'filled' });

  const orderMsg = received.find((m) => m.type === 'ORDER_SUBMIT');
  assert.ok(orderMsg);
  assert.equal(MagicCodec.decode(orderMsg.magic).timeframeMinutes, 60);
  assert.equal(MagicCodec.decode(orderMsg.magic).strategyId, MagicCodec.crc16('trend_v1'));

  assert.equal(await adapter.modifyOrder('77001', { sl: 1.081, tp: 1.096 }), true);
  assert.equal(await adapter.cancelOrder('77001'), true);
  assert.deepEqual(await adapter.getPortfolioBalance(), { USD: 10000, EQUITY: 10250, FREE_MARGIN: 9500 });
  const positions = await adapter.getPositions();
  assert.equal(positions.length, 1);
  assert.equal(positions[0]?.symbol, 'EURUSD');
  assert.equal(await adapter.getQuote('EURUSD'), 1.0862);

  client.destroy();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(adapter.isConnected(), false);
  await assert.rejects(() => adapter.getQuote('EURUSD'), /not connected/);
});
