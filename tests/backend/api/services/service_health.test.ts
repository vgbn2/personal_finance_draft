const test = require('node:test');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { buildServiceHealth } = require('../../../../backend/api/services/service_health.ts');
const { writeServiceHeartbeat } = require('../../../../backend/services/runtime/service_heartbeat.ts');

test('service health projects a real persisted heartbeat from its supplied directory', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'service-health-'));
  try {
    const nowMs = Date.parse('2026-07-30T10:00:00.000Z');
    writeServiceHeartbeat('host_health', {
      state: 'healthy',
      success: true,
      next_run_at: '2026-07-30T10:15:00.000Z',
    }, { directory, nowMs });
    const result = buildServiceHealth({ directory, nowMs, services: ['host_health'] });
    assert.equal(result.ok, true);
    assert.equal(result.type, 'service_health');
    assert.equal(result.generated_at, '2026-07-30T10:00:00.000Z');
    assert.deepEqual(result.counts, { total: 1, healthy: 1, running: 0, degraded: 0, unavailable: 0 });
    assert.equal((result.services as Array<Record<string, unknown>>)[0]?.service, 'host_health');
    assert.equal((result.services as Array<Record<string, unknown>>)[0]?.state, 'healthy');
    assert.equal((result.services as Array<Record<string, unknown>>)[0]?.next_run_at, '2026-07-30T10:15:00.000Z');
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
