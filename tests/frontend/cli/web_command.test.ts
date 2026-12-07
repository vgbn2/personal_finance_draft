import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const cliEntry = fileURLToPath(new URL('../../../frontend/cli/sovereign_cli.ts', import.meta.url));

interface SpawnSyncCall {
  command: string;
  args: string[];
  options: Record<string, unknown> | undefined;
}

interface SpawnCall {
  command: string;
  args: string[];
  options: Record<string, unknown> | undefined;
}

interface WebModule {
  DEFAULT_WEB_URL: string;
  commandWeb: (args?: string[], deps?: Record<string, unknown>) => Promise<number>;
  resolveWebUrl: (deps?: Record<string, unknown>) => { url: string; source: string };
}

const webMod = require('../../../frontend/cli/commands/operational/web.ts') as WebModule;

function startMockHealthServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ server: http.Server; url: string; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

test('sv web url follows SOVEREIGN_WEB_URL > remote config > default http://127.0.0.1:8787 precedence', async () => {
  const outEnv: string[] = [];
  const codeEnv = await webMod.commandWeb(['url', '--json'], {
    env: { SOVEREIGN_WEB_URL: 'https://override.example.ts.net/' },
    loadRemoteConfig: () => ({ baseUrl: 'https://remote.example.ts.net' }),
    writeStdout: (line: string) => outEnv.push(line),
  });
  assert.equal(codeEnv, 0);
  assert.deepEqual(JSON.parse(outEnv.join('\n')), {
    ok: true,
    url: 'https://override.example.ts.net',
    source: 'env',
  });

  const outRemote: string[] = [];
  const codeRemote = await webMod.commandWeb(['url'], {
    env: {},
    loadRemoteConfig: () => ({ baseUrl: 'https://remote.example.ts.net/' }),
    writeStdout: (line: string) => outRemote.push(line),
  });
  assert.equal(codeRemote, 0);
  assert.equal(outRemote.join('\n').trim(), 'https://remote.example.ts.net');

  const outDefault: string[] = [];
  const codeDefault = await webMod.commandWeb(['url', '--json'], {
    env: {},
    loadRemoteConfig: () => ({ baseUrl: null }),
    writeStdout: (line: string) => outDefault.push(line),
  });
  assert.equal(codeDefault, 0);
  assert.deepEqual(JSON.parse(outDefault.join('\n')), {
    ok: true,
    url: 'http://127.0.0.1:8787',
    source: 'default',
  });

  // Verify real default loadRemoteConfig with empty config dir does not leak remote_client's :8788 default.
  const emptyConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-web-url-'));
  try {
    const resolved = webMod.resolveWebUrl({
      env: { XDG_CONFIG_HOME: emptyConfigDir, APPDATA: emptyConfigDir },
    });
    assert.deepEqual(resolved, {
      url: 'http://127.0.0.1:8787',
      source: 'default',
    });
  } finally {
    fs.rmSync(emptyConfigDir, { recursive: true, force: true });
  }
});

test('sv web status returns 0 for healthy 200 /health and 1 for 503 or unreachable servers', async () => {
  let mode: 'healthy' | 'degraded' | 'false_ok' = 'healthy';
  const mock = await startMockHealthServer((req, res) => {
    if (req.url === '/health' && mode === 'healthy') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, service: 'sovereign-web' }));
      return;
    }
    if (req.url === '/health' && mode === 'false_ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, service: 'sovereign-web' }));
      return;
    }
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: false, service: 'sovereign-web', error: 'starting' }));
  });

  try {
    const healthyOut: string[] = [];
    const okCode = await webMod.commandWeb(['status', '--json'], {
      env: { SOVEREIGN_WEB_URL: mock.url },
      writeStdout: (line: string) => healthyOut.push(line),
    });
    assert.equal(okCode, 0);
    assert.deepEqual(JSON.parse(healthyOut.join('\n')), {
      ok: true,
      service: 'sovereign-web',
      url: mock.url,
    });

    mode = 'degraded';
    const degradedOut: string[] = [];
    const degradedCode = await webMod.commandWeb(['status', '--json'], {
      env: { SOVEREIGN_WEB_URL: mock.url },
      writeStdout: (line: string) => degradedOut.push(line),
    });
    assert.equal(degradedCode, 1);
    const degradedPayload = JSON.parse(degradedOut.join('\n')) as Record<string, unknown>;
    assert.equal(degradedPayload.ok, false);
    assert.equal(degradedPayload.url, mock.url);

    mode = 'false_ok';
    const falseOkOut: string[] = [];
    const falseOkCode = await webMod.commandWeb(['status', '--json'], {
      env: { SOVEREIGN_WEB_URL: mock.url },
      writeStdout: (line: string) => falseOkOut.push(line),
    });
    assert.equal(falseOkCode, 1);
    assert.equal((JSON.parse(falseOkOut.join('\n')) as Record<string, unknown>).ok, false);
  } finally {
    await mock.close();
  }

  // Server is now closed -> unreachable must exit 1.
  const unreachableOut: string[] = [];
  const unreachableCode = await webMod.commandWeb(['status', '--json'], {
    env: { SOVEREIGN_WEB_URL: mock.url },
    timeoutMs: 1000,
    writeStdout: (line: string) => unreachableOut.push(line),
  });
  assert.equal(unreachableCode, 1);
  const unreachablePayload = JSON.parse(unreachableOut.join('\n')) as Record<string, unknown>;
  assert.equal(unreachablePayload.ok, false);
  assert.equal(unreachablePayload.url, mock.url);
});

test('sv web open checks health first and launches platform browser safely with shell=false', async () => {
  const mock = await startMockHealthServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'sovereign-web' }));
  });

  const platforms: Array<{ platform: NodeJS.Platform; command: string; args: string[] }> = [
    { platform: 'linux', command: 'xdg-open', args: [mock.url] },
    { platform: 'darwin', command: 'open', args: [mock.url] },
    { platform: 'win32', command: 'cmd', args: ['/c', 'start', '', mock.url] },
  ];

  try {
    for (const spec of platforms) {
      const calls: SpawnCall[] = [];
      let unrefCalled = false;
      const out: string[] = [];
      const code = await webMod.commandWeb(['open', '--json'], {
        env: { SOVEREIGN_WEB_URL: mock.url },
        platform: spec.platform,
        spawn: (command: string, args: string[], options?: Record<string, unknown>) => {
          calls.push({ command, args, options });
          return {
            on: () => {},
            unref: () => { unrefCalled = true; },
          };
        },
        writeStdout: (line: string) => out.push(line),
      });
      assert.equal(code, 0);
      assert.equal(calls.length, 1);
      assert.equal(calls[0]!.command, spec.command);
      assert.deepEqual(calls[0]!.args, spec.args);
      assert.deepEqual(calls[0]!.options, { shell: false, detached: true, stdio: 'ignore' });
      assert.equal(unrefCalled, true);
      assert.equal((JSON.parse(out.join('\n')) as Record<string, unknown>).opened, true);
    }
  } finally {
    await mock.close();
  }

  // Unreachable dashboard must exit 1 without invoking spawn.
  const blockedCalls: SpawnCall[] = [];
  const blockedErr: string[] = [];
  const blockedCode = await webMod.commandWeb(['open'], {
    env: { SOVEREIGN_WEB_URL: mock.url },
    timeoutMs: 1000,
    spawn: (command: string, args: string[], options?: Record<string, unknown>) => {
      blockedCalls.push({ command, args, options });
      return {};
    },
    writeStderr: (line: string) => blockedErr.push(line),
  });
  assert.equal(blockedCode, 1);
  assert.equal(blockedCalls.length, 0);
  assert.match(blockedErr.join('\n'), /unreachable/i);
});

test('sv web start launches backend/api/app.ts via node with loopback defaults without mutating LIVE_TRADING', async () => {
  const calls: SpawnSyncCall[] = [];
  const callerEnv: NodeJS.ProcessEnv = { LIVE_TRADING: 'false' };
  const code = await webMod.commandWeb(['start'], {
    env: callerEnv,
    repoRoot: root,
    execPath: '/usr/bin/node',
    spawnSync: (command: string, args: string[], options?: Record<string, unknown>) => {
      calls.push({ command, args, options });
      return { status: 0 };
    },
  });
  assert.equal(code, 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.command, '/usr/bin/node');
  assert.deepEqual(calls[0]!.args, [path.join(root, 'backend', 'api', 'app.ts')]);
  const childEnv = calls[0]!.options?.env as NodeJS.ProcessEnv;
  assert.equal(childEnv.SOVEREIGN_WEB_HOST, '127.0.0.1');
  assert.equal(childEnv.SOVEREIGN_WEB_PORT, '8787');
  assert.equal(childEnv.LIVE_TRADING, 'false');
  assert.equal(callerEnv.SOVEREIGN_WEB_HOST, undefined);
});

test('sv web expose --funnel refuses when SOVEREIGN_ALLOW_LOCAL_GUEST is unset or true, or when --confirm is omitted', async () => {
  const refusalCases: Array<{ name: string; args: string[]; env: NodeJS.ProcessEnv; pattern: RegExp }> = [
    {
      name: 'unset SOVEREIGN_ALLOW_LOCAL_GUEST even with --confirm',
      args: ['expose', '--funnel', '--confirm'],
      env: {},
      pattern: /SOVEREIGN_ALLOW_LOCAL_GUEST=false/,
    },
    {
      name: 'SOVEREIGN_ALLOW_LOCAL_GUEST=true even with --confirm',
      args: ['expose', '--funnel', '--confirm'],
      env: { SOVEREIGN_ALLOW_LOCAL_GUEST: 'true' },
      pattern: /SOVEREIGN_ALLOW_LOCAL_GUEST=false/,
    },
    {
      name: 'missing --confirm even with SOVEREIGN_ALLOW_LOCAL_GUEST=false',
      args: ['expose', '--funnel'],
      env: { SOVEREIGN_ALLOW_LOCAL_GUEST: 'false' },
      pattern: /--confirm/,
    },
    {
      name: 'both missing in --json mode',
      args: ['expose', '--funnel', '--json'],
      env: {},
      pattern: /SOVEREIGN_ALLOW_LOCAL_GUEST=false.*--confirm/,
    },
  ];

  for (const tc of refusalCases) {
    const calls: SpawnSyncCall[] = [];
    const out: string[] = [];
    const err: string[] = [];
    const code = await webMod.commandWeb(tc.args, {
      env: tc.env,
      spawnSync: (command: string, args: string[], options?: Record<string, unknown>) => {
        calls.push({ command, args, options });
        return { status: 0, stdout: '' };
      },
      writeStdout: (line: string) => out.push(line),
      writeStderr: (line: string) => err.push(line),
    });
    assert.equal(code, 1, tc.name);
    assert.equal(calls.length, 0, `tailscale must never be spawned when refused (${tc.name})`);
    assert.match(out.join('\n') + err.join('\n'), tc.pattern, tc.name);
  }
});

test('sv web expose (serve & funnel) and unexpose invoke exact tailscale commands', async () => {
  // Default expose -> tailscale serve --bg 8787
  const serveCalls: SpawnSyncCall[] = [];
  const serveOut: string[] = [];
  const serveCode = await webMod.commandWeb(['expose', '--json'], {
    env: {},
    spawnSync: (command: string, args: string[], options?: Record<string, unknown>) => {
      serveCalls.push({ command, args, options });
      return { status: 0, stdout: 'Available within your tailnet:\nhttps://node.tailnet.ts.net/\n' };
    },
    writeStdout: (line: string) => serveOut.push(line),
  });
  assert.equal(serveCode, 0);
  assert.equal(serveCalls.length, 1);
  assert.equal(serveCalls[0]!.command, 'tailscale');
  assert.deepEqual(serveCalls[0]!.args, ['serve', '--bg', '8787']);
  assert.equal(serveCalls[0]!.options?.shell, false);
  const servePayload = JSON.parse(serveOut.join('\n')) as Record<string, unknown>;
  assert.equal(servePayload.ok, true);
  assert.equal(servePayload.mode, 'serve');
  assert.equal(servePayload.url, 'https://node.tailnet.ts.net/');

  // Funnel with BOTH SOVEREIGN_ALLOW_LOCAL_GUEST=false and --confirm -> tailscale funnel --bg 8787
  const funnelCalls: SpawnSyncCall[] = [];
  const funnelOut: string[] = [];
  const funnelEnv: NodeJS.ProcessEnv = {
    SOVEREIGN_ALLOW_LOCAL_GUEST: 'false',
    LIVE_TRADING: 'false',
  };
  const funnelCode = await webMod.commandWeb(['expose', '--funnel', '--confirm', '--json'], {
    env: funnelEnv,
    spawnSync: (command: string, args: string[], options?: Record<string, unknown>) => {
      funnelCalls.push({ command, args, options });
      if (args[1] === '--bg') {
        return { status: 0, stdout: 'Funnel started in background\n' };
      }
      return { status: 0, stdout: 'https://sovereign.tailnet.ts.net (Funnel on)\n' };
    },
    writeStdout: (line: string) => funnelOut.push(line),
  });
  assert.equal(funnelCode, 0);
  assert.equal(funnelEnv.LIVE_TRADING, 'false');
  assert.equal(funnelCalls.length, 2);
  assert.deepEqual(funnelCalls[0]!.args, ['funnel', '--bg', '8787']);
  assert.deepEqual(funnelCalls[1]!.args, ['funnel', 'status']);
  const funnelPayload = JSON.parse(funnelOut.join('\n')) as Record<string, unknown>;
  assert.equal(funnelPayload.ok, true);
  assert.equal(funnelPayload.mode, 'funnel');
  assert.equal(funnelPayload.url, 'https://sovereign.tailnet.ts.net');

  // Unexpose default -> tailscale serve reset
  const unexposeCalls: SpawnSyncCall[] = [];
  const unexposeCode = await webMod.commandWeb(['unexpose', '--json'], {
    env: {},
    spawnSync: (command: string, args: string[], options?: Record<string, unknown>) => {
      unexposeCalls.push({ command, args, options });
      return { status: 0, stdout: '' };
    },
    writeStdout: () => {},
  });
  assert.equal(unexposeCode, 0);
  assert.equal(unexposeCalls.length, 1);
  assert.equal(unexposeCalls[0]!.command, 'tailscale');
  assert.deepEqual(unexposeCalls[0]!.args, ['serve', 'reset']);

  // Unexpose --funnel -> tailscale serve reset AND tailscale funnel reset
  const unexposeFunnelCalls: SpawnSyncCall[] = [];
  const unexposeFunnelCode = await webMod.commandWeb(['unexpose', '--funnel', '--json'], {
    env: {},
    spawnSync: (command: string, args: string[], options?: Record<string, unknown>) => {
      unexposeFunnelCalls.push({ command, args, options });
      return { status: 0, stdout: '' };
    },
    writeStdout: () => {},
  });
  assert.equal(unexposeFunnelCode, 0);
  assert.equal(unexposeFunnelCalls.length, 2);
  assert.deepEqual(unexposeFunnelCalls[0]!.args, ['serve', 'reset']);
  assert.deepEqual(unexposeFunnelCalls[1]!.args, ['funnel', 'reset']);
});

test('sovereign_cli dispatches web url and documents web in help commands', () => {
  const emptyConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sv-cli-web-'));
  try {
    const urlRes = spawnSync(process.execPath, [cliEntry, 'web', 'url'], {
      cwd: root,
      env: {
        ...process.env,
        SOVEREIGN_SKIP_DOTENV: '1',
        SOVEREIGN_WEB_URL: '',
        SOVEREIGN_REMOTE_URL: '',
        XDG_CONFIG_HOME: emptyConfigDir,
        APPDATA: emptyConfigDir,
      },
      encoding: 'utf8',
    });
    assert.equal(urlRes.status, 0, urlRes.stderr);
    assert.equal(urlRes.stdout.trim(), 'http://127.0.0.1:8787');

    const helpRes = spawnSync(process.execPath, [cliEntry, 'help', 'commands', '--no-pager'], {
      cwd: root,
      env: { ...process.env, SOVEREIGN_SKIP_DOTENV: '1' },
      encoding: 'utf8',
    });
    assert.equal(helpRes.status, 0, helpRes.stderr);
    assert.match(helpRes.stdout, /web \[url\|status\|open\|start\|expose\|unexpose\]/);
  } finally {
    fs.rmSync(emptyConfigDir, { recursive: true, force: true });
  }
});
