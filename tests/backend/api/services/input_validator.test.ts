const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { REPO_ROOT } = require('../../../../backend/data/providers/common.ts');
const {
  isPathWithinAllowedRoots,
  isValidPositionId,
  isValidPromotionId,
  isValidSignalId,
  isValidSymbol,
  isValidTimeframe,
  sanitizeSymbol,
} = require('../../../../backend/api/services/input_validator.ts');

const STORAGE_DATA_DIR = path.join(REPO_ROOT, 'storage', 'data');

test('identifier validators preserve accepted formats and reject malformed values', () => {
  assert.equal(isValidSymbol(' BTC-USDT '), true);
  assert.equal(isValidSymbol('ETH/USDT'), false);
  assert.equal(isValidSymbol(null), false);
  assert.equal(isValidTimeframe('1mo'), true);
  assert.equal(isValidTimeframe('1d; id'), false);
  assert.equal(isValidSignalId('sig_01-2'), true);
  assert.equal(isValidSignalId('bad/id'), false);
  assert.equal(isValidPromotionId('promote:run.v1-2'), true);
  assert.equal(isValidPromotionId('bad/id'), false);
  assert.equal(isValidPositionId('position_01-2'), true);
  assert.equal(isValidPositionId('bad/id'), false);
  assert.equal(sanitizeSymbol(' btc-usdt '), 'BTC-USDT');
  assert.equal(sanitizeSymbol('ETH/USDT'), null);
});

test('path validation allows paths lexically inside configured roots only', () => {
  assert.equal(isPathWithinAllowedRoots(path.join(REPO_ROOT, 'tests', 'fixture.json')), true);
  assert.equal(isPathWithinAllowedRoots(path.join(STORAGE_DATA_DIR, 'cache', 'item.json')), true);
  assert.equal(isPathWithinAllowedRoots(path.join(os.tmpdir(), 'item.json')), true);
  assert.equal(isPathWithinAllowedRoots(path.resolve(REPO_ROOT, '..', '..', 'outside')), false);
  assert.equal(isPathWithinAllowedRoots(''), false);
  assert.equal(isPathWithinAllowedRoots(undefined), false);
  assert.equal(isPathWithinAllowedRoots('/safe/root/item', ['/safe/root']), true);
  assert.equal(isPathWithinAllowedRoots('/safe/rooted/item', ['/safe/root']), false);
});
