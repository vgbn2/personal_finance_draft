import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { stripVTControlCharacters } from 'node:util';

const root = resolve(import.meta.dirname, '../../..');
const [mode = 'critical', reportPath] = process.argv.slice(2);
assert(['critical', 'full'].includes(mode), 'Use critical or full');
const report = { mode, navigation: plan([]), dispatch: plan([]), skippedDispatchCommands: [] };
const reviewed = {
  Operational: ['runtime/monitor operations', 'status', 'cockpit', 'watch'],
  Data: ['data mutation, ingestion, daemon or operational cache access', 'backend integrity', 'ingest', 'backfill-daemon', 'stop-backfill-daemon', 'clear-api-cache'],
  Tools: ['no verified offline analytics fixture', 'backend stats', 'backend correlation', 'backend visualize', 'backend chart', 'backend volatility-smile', 'backend net-greeks'],
  Research: ['no verified offline strategy or research fixture', 'bt', 'mass-bt', 'optimize', 'sweep', 'edge-decay', 'bias', 'scorecard'],
  AI: ['no verified offline model/provider fixture', 'ml-predict', 'ml-compare', 'models', 'agent', 'strategy-explore'],
  Trade: ['broker, account, or execution surfaces', 'alpaca', 'mt5', 'add-platform', 'trade favorites', 'auto-trade', 'trade positions', 'strategy', 'prop-firms', 'run', 'backend options-bot-runner'],
  Polymarket: ['market/account access, bot submenu or no recorded replay fixture', 'polymarket portfolio', 'polymarket markets', 'polymarket history', 'polymarket backtest', 'polymarket derive-creds', 'bot', 'backend polymarket-bundle'],
  Settings: ['user settings access or mutation is outside quote fixture scope', 'settings show', 'settings favorites', 'settings timezone', 'settings layout', 'settings params', 'settings flags', 'settings alerts', 'settings reset'],
  Account: ['authentication or account handling', 'auth-status', 'login', 'register', 'logout'],
};
const reviewedSubmenus = { bot: ['health', 'status', 'cycle', 'run', 'enable', 'disable', 'config', 'back'] };
const frames = ['1d', '1h', '4h', '15m', '5m', '1m'];
const fixtureCloses = [101.25, 112.50, 123.45];
const shownPrice = (close, frame) => '$' + (close + frames.indexOf(frame) * 10).toFixed(2);
const styles = ['line', 'candle'];
const symbol = 'TUIFIXTURE';
const down = '\x1b[B';
const left = '\x1b[D';
const scope = mkdtempSync(join(tmpdir(), 'sovereign-pty-'));
const env = { PATH: process.env.PATH, TERM: 'xterm', HOME: scope, TMPDIR: scope,
  SOVEREIGN_SKIP_DOTENV: '1', SOVEREIGN_USER_SETTINGS_PATH: join(scope, 'settings.json') };

async function terminal(use) {
  const child = spawn('script', ['-eqc', 'stty rows 66 cols 200; exec ./sv', '/dev/null'], {
    cwd: scope, env, stdio: 'pipe', detached: true,
  });
  child.stdin.on('error', () => {});
  let result;
  const closed = new Promise(resolveClose => {
    child.once('error', error => { result = { error }; resolveClose(); });
    child.once('close', (code, signal) => { result = { code, signal }; resolveClose(); });
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => { output += chunk; });
  }
  const wait = async (label, match, offset = 0) => {
    const until = Date.now() + 12000;
    while (Date.now() < until && !result) {
      const fresh = stripVTControlCharacters(output.slice(offset));
      if (match(fresh)) return fresh;
      await delay(25);
    }
    throw new Error(`${label}: ${JSON.stringify(result)} ${stripVTControlCharacters(output.slice(-14500)).trim()}`);
  };
  const key = async (sequence, label, match) => {
    const offset = output.length;
    child.stdin.write(sequence);
    return wait(label, typeof match === 'string' ? text => text.includes(match) : match, offset);
  };
  try {
    await wait('Dashboard startup', text => text.includes('Tab menu'));
    await use(key);
    child.stdin.write('\x03');
    const until = Date.now() + 5000;
    while (!result && Date.now() < until) await delay(25);
    assert.deepEqual(result, { code: 0, signal: null }, 'Ctrl+C must exit the dashboard cleanly');
  } finally {
    if (!result && child.pid) {
      try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
    await closed;
  }
}

function plan(cases) {
  return { expected: cases.length, executed: 0, skipped: 0, failed: 0,
    cases: Object.fromEntries(cases.map(id => [id, { status: 'pending' }])) };
}

async function run(tally, id, check) {
  tally.executed++;
  try {
    tally.cases[id] = { status: 'passed', evidence: await check() };
  } catch (error) {
    tally.failed++;
    tally.cases[id] = { status: 'failed', reason: error.message };
    throw error;
  }
}

async function main() {
  execFileSync('git', ['ls-files', '-z', '--', 'sv', 'package.json', 'frontend/cli', 'frontend/tui', 'frontend/shared', 'shared', 'configs', 'backend/data', 'backend/research', 'backend/services', 'backend/mcp', 'backend/scripts', 'backend/api/package.json', 'backend/api/auth', 'backend/api/services', 'backend/execution'], { cwd: root })
    .toString().split('\0').filter(Boolean).forEach(file => {
      const dest = join(scope, file);
      mkdirSync(resolve(dest, '..'), { recursive: true });
      cpSync(join(root, file), dest);
    });
  mkdirSync(join(scope, 'storage'));
  symlinkSync(join(root, 'node_modules'), join(scope, 'node_modules'), 'dir');
  const { findBackendBinary } = createRequire(join(root, 'package.json'))('./backend/services/runtime/paths.ts');
  const binary = findBackendBinary();
  assert.ok(binary, 'Build the native core before running the PTY matrix');
  mkdirSync(join(scope, 'build/core'), { recursive: true });
  symlinkSync(binary, join(scope, 'build/core/sovereign_wealth'));
  process.env.SOVEREIGN_SKIP_DOTENV = '1';
  const { M } = await import(join(scope, 'frontend/tui/sovereign_dashboard.mjs'));
  assert.deepEqual(Object.fromEntries(M.map(group => [group.label, group.cmds.map(cmd => cmd.id)])),
    Object.fromEntries(Object.entries(reviewed).map(([group, [, ...commands]]) => [group, commands])),
    'Runtime menu differs from reviewed commands: classify the changes before dispatch');
  const commands = M.flatMap(group => group.cmds);
  assert.deepEqual(Object.fromEntries(commands.filter(cmd => cmd.subcmds)
    .map(cmd => [cmd.id, cmd.subcmds.map(sub => sub.id)])), reviewedSubmenus,
    'Runtime submenus differ from reviewed commands');
  const chart = commands.find(cmd => cmd.id === 'backend chart');
  assert.deepEqual(Object.entries(chart.flags).map(([flag, { t, opts }]) => [flag, t, opts]), [
    ['--symbol', 'txt', undefined], ['--timeframe', 'sel', frames], ['--style', 'sel', styles],
    ['--sma', 'txt', undefined], ['--volume', 'yn', undefined], ['--bars', 'txt', undefined],
  ], 'Chart UI changed: review the fixture domains');
  const { writeTsIndex } = createRequire(join(scope, 'package.json'))('./backend/data/storage/ts_index_storage.ts');
  writeTsIndex(join(scope, 'storage/data/ts'), { sources: frames.flatMap((timeframe, offset) =>
    fixtureCloses.map((base, i) => {
      const close = base + offset * 10;
      return { symbol, timeframe, family: 'equities',
        timestamp: `2025-01-0${i + 1}T00:00:00.000Z`, open: close - 1, high: close + 1,
        low: close - 2, close, volume: 100 * (i + 1) };
    })) });

  const groups = mode === 'critical' ? M.slice(0, 3) : M;
  const selected = (group, cmd) => mode === 'full' || cmd === group.cmds[0] || cmd === chart;
  const navIds = groups.flatMap(group => group.cmds.filter(cmd => selected(group, cmd))
    .map(cmd => `${group.label}/${cmd.id}`));
  const grid = frames.flatMap(frame => styles.flatMap(style => [2, 200].flatMap(bars =>
    (style === 'line' ? [0] : [0, 2]).flatMap(sma => (style === 'line' ? [false] : [false, true])
      .map(volume => ({ frame, style, bars, sma, volume, id: `Tools/backend chart/${symbol}/${frame}/${style}/${bars}/${sma}/${volume}` }))))));
  assert.equal(grid.length, 60);
  assert.equal(new Set(grid.map(test => test.id)).size, grid.length, 'Every fixture combination needs a distinct ID');
  const dispatch = mode === 'full' ? grid : grid.filter(({ frame, style, bars, sma, volume }) =>
    frame === '1d' && ((style === 'line' && bars === 200) || (style === 'candle' && bars === 2 && sma === 2 && volume)));
  report.navigation = plan(navIds);
  report.dispatch = plan(dispatch.map(test => test.id));
  report.skippedDispatchCommands = M.flatMap(group => group.cmds.filter(cmd => cmd !== chart)
    .map(cmd => ({ group: group.label, id: cmd.id, reason: reviewed[group.label][0] })));
  report.skippedDispatchCount = report.skippedDispatchCommands.length;
  report.skippedSubmenuEntries = reviewedSubmenus.bot.map(id => ({ id: `bot/${id}`,
    reason: id === 'back' ? 'navigation only' : 'bot account/runtime actions do not have an offline dispatch fixture' }));
  try {
    await terminal(async key => {
      await key('\t', 'Sidebar focus', 'Tab chat');
      for (const [index, group] of groups.entries()) {
        if (index) await key(down, group.label, `▸ ${group.label}`);
        for (const [i, cmd] of group.cmds.entries()) {
          const check = () => key(i ? down : '\r', cmd.id, `▸ ${cmd.label}`)
            .then(() => `▸ ${cmd.label}`);
          if (selected(group, cmd)) await run(report.navigation, `${group.label}/${cmd.id}`, check);
          else if (group === groups.at(-1) && i < group.cmds.indexOf(chart)) await check();
          else break;
        }
        await key(left, 'Return to categories', `▸ ${group.label}`);
      }
    });
  } catch (error) { report.navigation.sessionError = error.message; }

  // What: independent serial terminals. Does: renders each chart on a fresh terminal. Why: prevents stale output and overlapping input setup.
  for (const { id, frame, style, bars, sma, volume } of dispatch) {
    try {
      await run(report.dispatch, id, async () => {
        const count = bars === 2 ? 2 : 3;
        const first = shownPrice(fixtureCloses[bars === 2 ? 1 : 0], frame);
        const last = shownPrice(fixtureCloses.at(-1), frame);
        const title = style === 'line' ? 'Price Chart' : 'Candlestick Chart';
        const command = `backend chart --symbol ${symbol} --timeframe ${frame} --style ${style} --bars ${bars}${sma ? ` --sma ${sma}` : ''}${volume ? ' --volume' : ''}`;
        await terminal(async key => {
          if (frame === '1d' && style === 'line' && bars === 200) {
            await key('\t', 'Sidebar focus', 'Tab chat');
            await key(down, 'Data', '▸ Data');
            await key(down, 'Tools', '▸ Tools');
            for (const [i, item] of M[2].cmds.slice(0, M[2].cmds.indexOf(chart) + 1).entries()) {
              await key(i ? down : '\r', item.id, `▸ ${item.label}`);
            }
            await key(left, 'Return to categories', '▸ Tools');
            await key('\t', 'Chat focus', 'Tab menu');
          }
          await key(command, 'Command typed', command);
          const text = await key('\r', id, rendered => rendered.includes(`${title} (${count} bars loaded`) &&
            rendered.includes(`First: ${first}  Last: ${last}`) && (!volume || rendered.includes('Volume (max 300)')));
          assert.equal(text.includes('SMA(2)'), !!sma, 'Unexpected SMA rendering');
          assert.equal(text.includes('Volume (max 300)'), volume, 'Unexpected volume rendering');
        });
        return `${title}: ${count} bars, ${first} → ${last}${sma ? ', SMA(2)' : ''}${volume ? ', Volume (max 300)' : ''}; Ctrl+C exit 0`;
      });
    } catch { /* What: recorded case failure. Does: continues executing scheduled cases. Why: report all failed fixture combinations. */ }
  }
}

try { await main(); } catch (error) { report.error = error.message; }
finally {
  for (const tally of [report.navigation, report.dispatch]) {
    for (const item of Object.values(tally.cases ?? {})) {
      if (item.status === 'pending') { item.status = 'skipped'; item.reason = 'Session interrupted'; tally.skipped++; }
    }
  }
  rmSync(scope, { recursive: true, force: true });
  if (reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
  for (const name of ['navigation', 'dispatch']) {
    const { expected, executed, skipped, failed, sessionError } = report[name];
    console.log(`${mode} ${name}: expected=${expected} executed=${executed} skipped=${skipped} failed=${failed}`);
    if (sessionError) console.error(sessionError);
    for (const [id, outcome] of Object.entries(report[name].cases ?? {})) {
      if (outcome.status === 'failed') console.error(`${id}: ${outcome.reason}`);
    }
    if (!expected || expected !== executed || skipped || failed || sessionError) process.exitCode = 1;
  }
  console.log(`Unexecuted reviewed commands: ${report.skippedDispatchCount ?? 0}; submenu entries: ${report.skippedSubmenuEntries?.length ?? 0} (reasons in JSON)`);
  if (report.error) { console.error(report.error); process.exitCode = 1; }
}
