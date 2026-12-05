'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  capturePolymarketOrderbookLite,
  loadArchivedOrderbookLite,
  normalizePmxtOrderBookSnapshot,
  summarizeArchiveCoverage,
  writePolymarketArchiveChunk,
} = require('../../../../backend/data/storage/polymarket_history.ts');

function tempArchive() {
  return fs.mkdtempSync(path.join('/tmp/opencode', 'polyob-'));
}

test('normalizePmxtOrderBookSnapshot derives spread and depth metrics', () => {
  const rows = normalizePmxtOrderBookSnapshot({
    bids: [
      { price: 0.438, size: 80 },
      { price: 0.437, size: 25 },
    ],
    asks: [
      { price: 0.442, size: 60 },
      { price: 0.443, size: 10 },
    ],
    timestamp: 1710000000000,
    datetime: '2024-03-09T00:00:00.000Z',
    lastTradePrice: 0.44,
    sourceMetadata: { source: 'pmxt-archive' },
  }, {
    tokenId: 'tok-1',
    outcome: 'yes',
    role: 'entry',
    since: 1710000000000,
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.best_bid, 0.438);
  assert.equal(rows[0]!.best_ask, 0.442);
  assert.equal(rows[0]!.mid, 0.44);
  assert.equal(rows[0]!.spread, 0.004);
  assert.ok(rows[0]!.depth_1pct > 0);
  assert.ok(rows[0]!.depth_5pct >= rows[0]!.depth_1pct);
  assert.equal(rows[0]!.source, 'pmxt-archive');
});

test('capturePolymarketOrderbookLite writes JSONL snapshots for a candidate window', async () => {
  const root = tempArchive();
  try {
    const market = {
      id: 'm-1',
      market_id: 'm-1',
      condition_id: 'cond-1',
      tokens: [{ token_id: 'tok-1', outcome: 'Yes' }],
      question: 'Will orderbook-lite work?',
    };
    const result = await capturePolymarketOrderbookLite(market, 'tok-1', {
      root,
      role: 'entry',
      since: 1710000000000,
      fetcher: async () => new Response(JSON.stringify({
          data: {
            bids: [{ price: 0.40, size: 50 }],
            asks: [{ price: 0.44, size: 55 }],
            timestamp: 1710000000000,
            datetime: '2024-03-09T00:00:00.000Z',
            lastTradePrice: 0.42,
            sourceMetadata: { source: 'pmxt' },
          },
        }), { status: 200, headers: { 'content-type': 'application/json' } }),
    });

    assert.equal(result.ok, true);
    assert.equal(loadArchivedOrderbookLite('tok-1', { root }).length, 1);
    assert.equal(summarizeArchiveCoverage(root).orderbook_files, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('capturePolymarketOrderbookLite uses market id and yes/no outcome for PMXT', async () => {
  const root = tempArchive();
  try {
    const seen: string[] = [];
    const market = {
      id: '573655',
      condition_id: '0xa0f4c4924ea1a8b410b4ce821c2a9955fad21a1b19bdcfde90816732278b3dd5',
      tokens: [{ token_id: '13915689317269078219168496739008737517740566192006337297676041270492637394586', outcome: 'Yes' }],
      question: 'Will Bitcoin hit $150k by June 30, 2026?',
    };
    const result = await capturePolymarketOrderbookLite(market, '13915689317269078219168496739008737517740566192006337297676041270492637394586', {
      root,
      role: 'probe',
      since: 1710000000000,
      fetcher: async (url: unknown) => {
        seen.push(String(url));
        return new Response(JSON.stringify({
            data: {
              bids: [{ price: 0.40, size: 50 }],
              asks: [{ price: 0.44, size: 55 }],
              timestamp: 1710000000000,
              datetime: '2024-03-09T00:00:00.000Z',
              lastTradePrice: 0.42,
              sourceMetadata: { source: 'pmxt' },
            },
          }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });

    assert.equal(result.ok, true);
    assert.equal(seen.length, 1);
    assert.match(seen[0]!, /outcomeId=573655/);
    assert.match(seen[0]!, /outcome=yes/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('capturePolymarketOrderbookLite resolves yes/no from raw clobTokenIds', async () => {
  const root = tempArchive();
  try {
    const seen: string[] = [];
    const market = {
      id: '573655',
      condition_id: '0xa0f4c4924ea1a8b410b4ce821c2a9955fad21a1b19bdcfde90816732278b3dd5',
      clobTokenIds: '["13915689317269078219168496739008737517740566192006337297676041270492637394586","13290642914521189871602119663452054126359842904805799115978921503195267156991"]',
      question: 'Will Bitcoin hit $150k by June 30, 2026?',
    };
    const result = await capturePolymarketOrderbookLite(market, '13915689317269078219168496739008737517740566192006337297676041270492637394586', {
      root,
      role: 'probe',
      since: 1710000000000,
      fetcher: async (url: unknown) => {
        seen.push(String(url));
        return new Response(JSON.stringify({
            data: {
              bids: [{ price: 0.40, size: 50 }],
              asks: [{ price: 0.44, size: 55 }],
              timestamp: 1710000000000,
              datetime: '2024-03-09T00:00:00.000Z',
              lastTradePrice: 0.42,
              sourceMetadata: { source: 'pmxt' },
            },
          }), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });

    assert.equal(result.ok, true);
    assert.equal(seen.length, 1);
    assert.match(seen[0]!, /outcomeId=573655/);
    assert.match(seen[0]!, /outcome=yes/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
