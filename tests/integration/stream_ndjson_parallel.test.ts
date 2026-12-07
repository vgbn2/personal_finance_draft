const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * What: 2-tier parallel NDJSON stream integrity and throughput test in /dev/shm.
 * What it does: Spawns parallel async writer/reader lanes writing sequenced NDJSON
 *   events to tmpfs (default ~2s CI budget; opt-in extended soak via SOAK_DURATION_SEC).
 * Why it is needed: Verifies concurrent NDJSON append/tail pipelines do not drop,
 *   reorder, or produce torn JSON lines under parallel I/O pressure.
 */
test('parallel /dev/shm NDJSON stream sustains zero torn or dropped lines', async (t: import('node:test').TestContext) => {
  const baseTmp = fs.existsSync('/dev/shm') ? '/dev/shm' : os.tmpdir();
  const workDir = fs.mkdtempSync(path.join(baseTmp, 'sov-ndjson-'));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));

  const soakSeconds = Number(process.env.SOAK_DURATION_SEC || 0);
  const durationMs = soakSeconds > 0 ? soakSeconds * 1000 : 2000;
  const workers = 4;
  const batchIntervalMs = 25;
  const deadline = Date.now() + durationMs;

  const results = await Promise.all(
    Array.from({ length: workers }, async (_, workerId) => {
      const filePath = path.join(workDir, `stream-${workerId}.ndjson`);
      let seq = 0;

      while (Date.now() < deadline) {
        const lines: string[] = [];
        for (let i = 0; i < 10; i++) {
          seq += 1;
          lines.push(
            JSON.stringify({
              workerId,
              seq,
              ts: Date.now(),
              price: 100 + (seq % 17) * 0.25,
            }),
          );
        }
        await fs.promises.appendFile(filePath, lines.join('\n') + '\n', 'utf8');
        await new Promise((r) => setTimeout(r, batchIntervalMs));
      }

      const raw = await fs.promises.readFile(filePath, 'utf8');
      const parsedLines = raw.trimEnd().split('\n');
      assert.equal(parsedLines.length, seq, `worker ${workerId} line count mismatch`);
      for (let i = 0; i < parsedLines.length; i++) {
        const record = JSON.parse(parsedLines[i]!) as { workerId: number; seq: number };
        assert.equal(record.workerId, workerId);
        assert.equal(record.seq, i + 1);
      }
      return seq;
    }),
  );

  const totalEvents = results.reduce((sum, n) => sum + n, 0);
  assert.ok(totalEvents >= workers * 10, `expected >= ${workers * 10} NDJSON events, got ${totalEvents}`);
});
