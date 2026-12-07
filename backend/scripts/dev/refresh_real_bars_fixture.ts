const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const path = require('node:path') as typeof import('node:path');

export interface RealBarRecord {
  family: string;
  provider: string;
  symbol: string;
  timeframe: string;
  timestamp: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface RefreshRealBarsResult {
  fixture: string;
  records: number;
  first_timestamp: string | null;
  last_timestamp: string | null;
}

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const FIXTURE_PATH = path.join(REPO_ROOT, 'tests', 'fixtures', 'real_bars_btc.json');

async function refreshRealBarsFixture(): Promise<RefreshRealBarsResult> {
  const symbol = 'BTCUSDT';
  const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=1h&limit=100`;

  console.log(`[VISIBILITY] Fetching real ${symbol} bars from Binance...`);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Binance fixture refresh failed: ${response.status} ${response.statusText}`);
  }
  const data = (await response.json()) as Array<Array<number | string>>;

  const bars: RealBarRecord[] = data.map((bar) => ({
    family: 'crypto',
    provider: 'binance',
    symbol,
    timeframe: '1h',
    timestamp: new Date(Number(bar[0])).toISOString(),
    open: Number(bar[1]),
    high: Number(bar[2]),
    low: Number(bar[3]),
    close: Number(bar[4]),
    volume: Number(bar[5]),
  }));

  const payload = {
    fetched_at: new Date().toISOString(),
    sources: bars,
  };

  await fs.mkdir(path.dirname(FIXTURE_PATH), { recursive: true });
  await fs.writeFile(FIXTURE_PATH, JSON.stringify(payload, null, 2), 'utf8');

  return {
    fixture: FIXTURE_PATH,
    records: bars.length,
    first_timestamp: bars[0]?.timestamp || null,
    last_timestamp: bars.at(-1)?.timestamp || null,
  };
}

if (require.main === module) {
  refreshRealBarsFixture()
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
    })
    .catch((error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error));
      console.error(err.stack || err.message);
      process.exitCode = 1;
    });
}

module.exports = {
  FIXTURE_PATH,
  refreshRealBarsFixture,
};
