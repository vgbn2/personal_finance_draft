import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '../..');
const SV = path.join(ROOT, 'sv');

function runHeadless(args, { env = {}, input = '', timeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(SV, args, {
      cwd: ROOT,
      env: {
        ...process.env,
        TERM: 'xterm-256color',
        COLUMNS: '100',
        LINES: '30',
        ...env,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stderr += d.toString(); });

    if (input) {
      child.stdin.write(input);
    }
    child.stdin.end();

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`TUI process timed out after ${timeoutMs}ms:\nSTDOUT: ${stdout.slice(0, 300)}\nSTDERR: ${stderr.slice(0, 300)}`));
    }, timeoutMs);

    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

const stripAnsi = (str) => str.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '');

test('TUI: cockpit renders cards cleanly in non-interactive mode', async () => {
  const { code, stdout } = await runHeadless(['cockpit'], {
    env: { SOVEREIGN_NONINTERACTIVE: 'true' },
    timeoutMs: 3000,
  });
  assert.equal(code, 0);
  const plain = stripAnsi(stdout);
  assert.ok(plain.includes('Sovereign CLI Cockpit'));
  assert.ok(plain.includes('System: backend=available'));
  assert.ok(plain.includes('CNN_WINDOW_V0'));
});

test('TUI: backend visualize emits DEC Mode 2026 synchronized output markers', async () => {
  const child = spawn(SV, ['backend', 'visualize'], {
    cwd: ROOT,
    env: {
      ...process.env,
      SOVEREIGN_FORCE_TUI: 'true',
      COLUMNS: '80',
      LINES: '24',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let raw = '';
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2500);
    child.stdout.on('data', (d) => {
      raw += d.toString();
      if (raw.includes('\x1b[?2026h') && raw.includes('\x1b[?2026l')) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  child.kill('SIGTERM');

  assert.ok(raw.includes('\x1b[?2026h'), 'Expected DEC synchronized output start marker \\x1b[?2026h');
  assert.ok(raw.includes('\x1b[?2026l'), 'Expected DEC synchronized output end marker \\x1b[?2026l');
});

test('TUI: non-interactive invocation on empty stdin exits 0 with status', async () => {
  const { code, stdout } = await runHeadless([], {
    env: { SOVEREIGN_NONINTERACTIVE: 'true' },
    timeoutMs: 3000,
  });
  assert.equal(code, 0);
  assert.ok(stdout.includes('SYSTEM STATUS & HEALTH'));
  assert.ok(stdout.includes('native-cpp20 (healthy)'));
});

test('TUI: market monitor in non-interactive mode renders table layout without hanging', async () => {
  const { code, stdout } = await runHeadless(['market', 'monitor', '--limit', '5'], {
    env: { SOVEREIGN_NONINTERACTIVE: 'true' },
    timeoutMs: 3000,
  });
  assert.equal(code, 0);
  assert.ok(stdout.includes('GLOBAL MARKET MONITOR') || stdout.includes('INSTRUMENT') || stdout.includes('ADAUSDT'));
});
