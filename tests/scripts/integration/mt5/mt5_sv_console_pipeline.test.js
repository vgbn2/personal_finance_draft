'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { spawn, spawnSync } = require('node:child_process');
const net = require('node:net');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '../../../../');
const CLI_PATH = path.join(REPO_ROOT, 'frontend', 'cli-tui', 'sovereign_cli.js');

test('SV Console to MT5 Pipeline: trade balance, positions, quote, and diagnostics end-to-end', async () => {
  const PORT = await reserveLoopbackPort();
  const TERMINAL_ID = `MT5-TEST-${process.pid}-${PORT}`;
  const daemonCode = `
    const net = require('net');
    let sock = null;
    let pollHandle = null;

    function schedulePoll() {
      if (pollHandle) return;
      pollHandle = setImmediate(() => {
        pollHandle = null;
        poll();
      });
    }

    function cleanup() {
      if (sock) {
        try { sock.destroy(); } catch {}
        sock = null;
      }
      schedulePoll();
    }

    function poll() {
      if (sock) return;
      const s = net.connect(${PORT}, '127.0.0.1', () => {
        sock = s;
        sock.write(JSON.stringify({
          type: 'REGISTER',
           terminal_id: ${JSON.stringify(TERMINAL_ID)},
          login: 665544,
          company: 'MetaQuotes Software Corp.',
          currency: 'USD',
          leverage: 100,
          server: 'MetaQuotes-Demo'
        }) + '\\n');
      });

      let buf = '';
      s.on('data', (d) => {
        buf += d.toString();
        let idx;
        while ((idx = buf.indexOf('\\n')) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (line) handleMsg(line);
        }
      });

      s.on('error', () => {
        if (sock === s) sock = null;
        schedulePoll();
      });

      s.on('close', () => {
        if (sock === s) sock = null;
        schedulePoll();
      });
    }

    function handleMsg(line) {
      try {
        const msg = JSON.parse(line);
        if (msg.type === 'REGISTER_ACK') {
          if (process.send) process.send({ type: 'bridge-ready' });
          return;
        }
        if (msg.type === 'ACCOUNT_GET' || msg.type === 'ACCOUNT_INFO') {
          sock.write(JSON.stringify({
            type: 'ACCOUNT_RESULT',
            nonce: msg.nonce,
            ok: true,
            balance: 50000.0,
            equity: 50010.0,
            freeMargin: 49500.0
          }) + '\\n');
          return;
        }
        if (msg.type === 'POSITIONS_GET') {
          sock.write(JSON.stringify({
            type: 'POSITIONS_RESULT',
            nonce: msg.nonce,
            ok: true,
            positions: [{
              ticket: 1001,
              symbol: 'EURUSD',
              side: 'buy',
              volume: 0.10,
              openPrice: 1.0850,
              currentPrice: 1.0860,
              unrealizedPl: 10.0,
              sl: 1.0800,
              tp: 1.0950,
              magic: 123456,
              comment: 'sov:forex_trend'
            }]
          }) + '\\n');
          return;
        }
        if (msg.type === 'QUOTE_GET') {
          sock.write(JSON.stringify({
            type: 'QUOTE_RESULT',
            nonce: msg.nonce,
            ok: true,
            price: 1.0855
          }) + '\\n');
          return;
        }
        if (msg.type === 'ORDER_SUBMIT') {
          sock.write(JSON.stringify({
            type: 'ORDER_RESULT',
            nonce: msg.nonce,
            ok: true,
            ticket: 998877,
            deal: 112233,
            volume: msg.quantity / 100000,
            fillPrice: msg.price || 1.0855,
            retcode: 10009,
            retcodeDescription: 'TRADE_RETCODE_DONE'
          }) + '\\n');
          return;
        }
      } catch {}
    }

    poll();
  `;

  const daemonChild = spawn(process.execPath, ['-e', daemonCode], {
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });

  try {
    // 1. sovereign mt5 doctor
    const docResult = spawnSync(process.execPath, [CLI_PATH, 'mt5', 'doctor', '--slot', 'test', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
         MT5_LOGIN: '665544',
        MT5_SERVER: 'MetaQuotes-Demo',
        MT5_PASSWORD: 'password123',
        SOVEREIGN_MT5_TERMINAL_PATH: CLI_PATH,
      },
    });
    assert.equal(docResult.status, 0, `Doctor failed: ${docResult.stderr || docResult.stdout}`);
    const doc = JSON.parse(docResult.stdout.trim());
    assert.equal(doc.ok, true);
    assert.equal(doc.slot, 'test');
    assert.equal(doc.login, '66***44');

    // 2. sovereign mt5 profile list
    const listResult = spawnSync(process.execPath, [CLI_PATH, 'mt5', 'profile', 'list', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: { ...process.env },
    });
    assert.equal(listResult.status, 0);
    const list = JSON.parse(listResult.stdout.trim());
    assert.ok(Array.isArray(list.profiles));
    assert.equal(list.profiles.length, 3);

    // 3. sovereign trade balance --broker mt5 --json
    const balResult = await runCliWithBridge(daemonChild, [
      CLI_PATH,
      'trade',
      'balance',
      '--broker',
      'mt5',
      '--json',
    ], bridgeEnvironment(PORT));
    assert.equal(balResult.status, 0, `Balance failed: ${balResult.stderr || balResult.stdout}`);
    const bal = JSON.parse(balResult.stdout.trim());
    assert.equal(bal.USD, 50000.0);
    assert.equal(bal.EQUITY, 50010.0);
    assert.equal(bal.FREE_MARGIN, 49500.0);

    // 4. sovereign trade positions --broker mt5 --json
    const posResult = await runCliWithBridge(daemonChild, [
      CLI_PATH,
      'trade',
      'positions',
      '--broker',
      'mt5',
      '--json',
    ], bridgeEnvironment(PORT));
    assert.equal(posResult.status, 0, `Positions failed: ${posResult.stderr || posResult.stdout}`);
    const pos = JSON.parse(posResult.stdout.trim());
    const posList = pos.positions || pos;
    assert.ok(Array.isArray(posList));
    assert.equal(posList.length, 1);
    assert.equal(posList[0].symbol, 'EURUSD');
    assert.equal(posList[0].quantity, 0.10);
    assert.equal(posList[0].unrealizedPl, 10.0);

    // 5. sovereign trade buy EURUSD 1000 --broker mt5 --live --pin 1234 --json
    const buyResult = await runCliWithBridge(daemonChild, [
      CLI_PATH,
      'trade',
      'buy',
      'EURUSD',
      '1000',
      '--broker',
      'mt5',
      '--live',
      '--pin',
      '1234',
      '--json',
    ], {
      ...bridgeEnvironment(PORT),
      SOVEREIGN_TRADE_PIN: '1234',
      SOVEREIGN_MOCK: 'true',
      CURRENT_PORTFOLIO_DRAWDOWN: '0.02',
    });
    assert.equal(buyResult.status, 0, `Buy order failed: ${buyResult.stderr || buyResult.stdout}`);
    const firstBrace = buyResult.stdout.indexOf('{');
    const lastBrace = buyResult.stdout.lastIndexOf('}');
    assert.ok(firstBrace !== -1 && lastBrace !== -1, `Expected JSON payload in: ${buyResult.stdout}`);
    const buyPayload = JSON.parse(buyResult.stdout.substring(firstBrace, lastBrace + 1));
    const buy = buyPayload.order || buyPayload;
    assert.equal(buy.status, 'filled');
    assert.equal(buy.orderId, '998877');

  } finally {
    daemonChild.kill('SIGKILL');
  }
});

function bridgeEnvironment(port) {
  return {
    ...process.env,
    MT5_BRIDGE_HOST: '127.0.0.1',
    MT5_BRIDGE_PORT: String(port),
    MT5_CONNECT_TIMEOUT_MS: '3000',
    SOVEREIGN_NONINTERACTIVE: 'true',
  };
}

function reserveLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : null;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        if (!port) {
          reject(new Error('failed to reserve an isolated MT5 bridge port'));
          return;
        }
        resolve(port);
      });
    });
  });
}

function waitForBridgeReady(daemonChild, cliChild) {
  return new Promise((resolve, reject) => {
    const onMessage = (message) => {
      if (message?.type !== 'bridge-ready') return;
      cleanup();
      resolve();
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onDaemonExit = (code, signal) => {
      cleanup();
      reject(new Error(`MT5 bridge exited before registration handshake (code=${code}, signal=${signal})`));
    };
    const onCliExit = (code, signal) => {
      cleanup();
      reject(new Error(`MT5 CLI exited before bridge registration handshake (code=${code}, signal=${signal})`));
    };
    const cleanup = () => {
      daemonChild.off('message', onMessage);
      daemonChild.off('error', onError);
      daemonChild.off('exit', onDaemonExit);
      cliChild.off('exit', onCliExit);
    };

    daemonChild.on('message', onMessage);
    daemonChild.once('error', onError);
    daemonChild.once('exit', onDaemonExit);
    cliChild.once('exit', onCliExit);
  });
}

function runCliWithBridge(daemonChild, args, env) {
  const cliChild = spawn(process.execPath, args, {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const ready = waitForBridgeReady(daemonChild, cliChild);
  const result = collectChildOutput(cliChild);

  return ready.then(
    () => result,
    (error) => {
      try {
        cliChild.kill('SIGTERM');
      } catch {}
      throw error;
    },
  );
}

function collectChildOutput(child) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('close', (status, signal) => resolve({
      status: status ?? 1,
      signal,
      stdout,
      stderr,
    }));
  });
}
