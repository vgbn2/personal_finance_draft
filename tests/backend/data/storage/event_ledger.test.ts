const test = require('node:test');
const os = require('node:os');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventLedger, GENESIS_PREV_HASH } = require('../../../../backend/data/storage/event_ledger.ts');

test('Pillar 3: EventLedger maintains unbroken SHA-256 hash chain and detects tampering', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sovereign-event-ledger-'));
  const tmpFile = path.join(tmpDir, 'ledger.jsonl');
  try {
    const ledger = new EventLedger(tmpFile);
    assert.strictEqual(ledger.verifyIntegrity().valid, true);

    const e1 = ledger.append('MARKET_CREATED', { symbol: 'BTC_2026', strike: 70000 });
    assert.strictEqual(e1.index, 0);
    assert.strictEqual(e1.prev_hash, GENESIS_PREV_HASH);
    assert.strictEqual(e1.hash.length, 64);

    const e2 = ledger.append('ORDER_FILLED', { order_id: 'ord_1', price: 0.55, size: 100 });
    assert.strictEqual(e2.index, 1);
    assert.strictEqual(e2.prev_hash, e1.hash);

    const e3 = ledger.append('ORACLE_RESOLVED', { winner: 'YES', payout: 1.0 });
    assert.strictEqual(e3.index, 2);
    assert.strictEqual(e3.prev_hash, e2.hash);

    const intact = ledger.verifyIntegrity();
    assert.strictEqual(intact.valid, true);
    assert.strictEqual(intact.count, 3);
    assert.strictEqual(intact.last_hash, e3.hash);

    const reloadedLedger = new EventLedger(tmpFile);
    assert.strictEqual(reloadedLedger.count, 3);
    assert.strictEqual(reloadedLedger.getLatestEvent()?.hash, e3.hash);
    assert.strictEqual(reloadedLedger.verifyIntegrity().valid, true);

    const content = fs.readFileSync(tmpFile, 'utf8').trim().split('\n');
    const tamperedObj = JSON.parse(content[1]!);
    tamperedObj.payload.price = 0.99;
    content[1] = JSON.stringify(tamperedObj);
    fs.writeFileSync(tmpFile, content.join('\n') + '\n', 'utf8');

    const tamperedLedger = new EventLedger(tmpFile);
    const result = tamperedLedger.verifyIntegrity();
    assert.strictEqual(result.valid, false);
    assert.strictEqual(result.corrupted_index, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('EventLedger memory mode and event filters preserve source behavior', () => {
  const ledger = new EventLedger(':memory:');
  ledger.append('QUOTE', { symbol: 'BTC' }, 10);
  ledger.append('TRADE', { symbol: 'ETH' }, 20);
  ledger.append('QUOTE', { symbol: 'ETH' }, 30);

  assert.equal(ledger.count, 3);
  assert.deepEqual(ledger.getEvents({ eventType: 'QUOTE' }).map((event: Record<string, any>) => event.timestamp), [10, 30]);
  assert.deepEqual(ledger.getEvents({ sinceTimestamp: 20, limit: 1 }).map((event: Record<string, any>) => event.event_type), ['QUOTE']);
  assert.equal(ledger.verifyIntegrity().valid, true);
});
