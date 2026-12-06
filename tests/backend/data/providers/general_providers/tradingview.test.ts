const assert = require('node:assert/strict');
const os = require('node:os');
const test = require('node:test');
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const sourceModule = new URL('../../../../../backend/data/providers/general_providers/tradingview.ts', pathToFileURL(__filename).href);
const { fetchTradingViewQuotes } = require('../../../../../backend/data/providers/general_providers/tradingview.ts');
async function importWithInstalledFixture(t: test.TestContext, apiSource: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'tradingview-adapter-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const moduleDir = join(root, 'backend/data/providers/general_providers');
  const packageDir = join(root, 'node_modules/@mathieuc/tradingview');
  const stateFile = join(root, 'fixture-state.json');
  await mkdir(moduleDir, { recursive: true });
  await mkdir(packageDir, { recursive: true });
  await writeFile(join(moduleDir, 'tradingview.ts'), await readFile(sourceModule));
  await writeFile(stateFile, '{}');
  await writeFile(join(packageDir, 'index.js'), `
    const { EventEmitter } = require('node:events');
    const fs = require('node:fs');
    const stateFile = ${JSON.stringify(stateFile)};
    const state = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const save = (next) => fs.writeFileSync(stateFile, JSON.stringify({ ...state(), ...next }));
    ${apiSource}
  `);
  const imported = await import(pathToFileURL(join(moduleDir, 'tradingview.ts')).href);
  return { root, stateFile, fetchQuotes: imported.fetchTradingViewQuotes as typeof fetchTradingViewQuotes };
}

test('TradingView reports unavailable honestly when the optional package is absent', async (t) => {
  try {
    require.resolve('@mathieuc/tradingview');
    t.skip('optional @mathieuc/tradingview package is installed; no absence claim made');
  } catch {
    assert.deepEqual(await fetchTradingViewQuotes(['NASDAQ:AAPL']), []);
    assert.deepEqual(await fetchTradingViewQuotes([]), []);
  }
});

test('getQuotes branch maps fixture quote records and passes the source timeout', async (t) => {
  const fixture = await importWithInstalledFixture(t, `
    exports.getQuotes = async (options) => {
      save({ options });
      return { 'NASDAQ:AAPL': { lp: 190, bid: 189.9, ask: 190.1, volume: 12, sector: 'Technology', industry: 'Software', local_description: 'Apple Inc.' } };
    };
  `);
  try {
    const rows = await fixture.fetchQuotes(['NASDAQ:AAPL']);
    assert.deepEqual(JSON.parse(await readFile(fixture.stateFile, 'utf8')).options, { symbols: ['NASDAQ:AAPL'], timeout: 15000 });
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], {
      symbol: 'AAPL', exchange: 'NASDAQ', full_symbol: 'NASDAQ:AAPL', provider: 'tradingview',
      timestamp: rows[0]?.timestamp, price: 190, bid: 189.9, ask: 190.1, volume: 12,
      sector: 'Technology', industry: 'Software', description: 'Apple Inc.', source: 'tradingview-ws',
    });
    assert.ok(Number.isFinite(Date.parse(String(rows[0]?.timestamp))));
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('Client quote-event branch maps data, closes tickers, ends after data and error callbacks', async (t) => {
  const fixture = await importWithInstalledFixture(t, `
    exports.Client = class Client {
      constructor() {
        this.ended = false;
        save({ client: { ended: false } });
        this.Session = { Quote: class Quote {
          constructor() {
            this.Market = class Market {
              constructor(symbol) {
            const events = new EventEmitter();
            const ticker = {
              close() { save({ closed: [...(state().closed || []), symbol] }); },
              onData(callback) { events.on('data', callback); },
              onError(callback) { events.on('error', callback); },
            };
            queueMicrotask(() => symbol === 'NYSE:IBM'
              ? events.emit('data', { lp: 205, bid: 204, ask: 206, volume: 7, sector: 'Technology', description: 'IBM' })
              : events.emit('error', new Error('fixture error')));
            return ticker;
              }
            };
          }
        } };
      }
      end() { this.ended = true; save({ client: { ended: true } }); }
    };
  `);
  const originalError = console.error;
  console.error = () => {};
  try {
    const rows = await fixture.fetchQuotes(['NYSE:IBM', 'NYSE:BAD']);
    assert.equal(rows.length, 1);
    assert.deepEqual(rows[0], {
      symbol: 'IBM', exchange: 'NYSE', full_symbol: 'NYSE:IBM', provider: 'tradingview',
      timestamp: rows[0]?.timestamp, price: 205, bid: 204, ask: 206, volume: 7,
      sector: 'Technology', industry: null, description: 'IBM', source: 'tradingview-ws',
    });
    assert.ok(Number.isFinite(Date.parse(String(rows[0]?.timestamp))));
    const state = JSON.parse(await readFile(fixture.stateFile, 'utf8'));
    assert.deepEqual(state.closed, ['NYSE:IBM']);
    assert.equal(state.client.ended, true);
  } finally {
    console.error = originalError;
    await rm(fixture.root, { recursive: true, force: true });
  }
});
