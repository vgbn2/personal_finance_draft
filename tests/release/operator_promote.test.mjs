import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const operatorPromote = new URL('../../backend/scripts/ops/operator_promote.sh', import.meta.url).pathname;
const commit = 'a'.repeat(40);
const run = '4242.1';

function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'operator-promote-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const archive = join(dir, 'sovereign.tar.gz');
  const payload = Buffer.from('plan-b attested archive fixture\0');
  writeFileSync(archive, payload);
  const digest = createHash('sha256').update(payload).digest('hex');

  const sshSpy = join(dir, 'ssh-spy');
  const sshLog = join(dir, 'ssh-called');
  writeFileSync(sshSpy, `#!/bin/sh\necho called >> '${sshLog}'\nexit 0\n`, { mode: 0o700 });

  const stageReceipt = join(dir, 'stage-receipt.json');
  writeFileSync(
    stageReceipt,
    JSON.stringify({
      schema: 1,
      commit,
      digest,
      run,
      target: 'CT100',
      profile: 'mock',
      native: true,
      api: true,
      dashboard: true,
      mockOrder: true,
      liveDisabled: true,
      stateExternal: true,
    }),
  );

  const prodReceipt = join(dir, 'prod-receipt.json');
  const exec = (args) =>
    spawnSync(operatorPromote, args, {
      encoding: 'utf8',
      env: { ...process.env, SSH_BIN: sshSpy },
    });

  return { archive, digest, exec, prodReceipt, sshLog, stageReceipt };
}

test('promote-ct114 refuses without --confirm-ct114 and never invokes ssh', (t) => {
  const f = setup(t);
  const res = f.exec(['promote-ct114', f.archive, commit, f.digest, run, f.stageReceipt, f.prodReceipt]);
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /--confirm-ct114/);
  assert.equal(existsSync(f.sshLog), false);
});

test('promote-ct114 refuses missing/mismatched stage receipt or tampered archive without invoking ssh', (t) => {
  const f = setup(t);

  // Missing receipt
  let res = f.exec(['promote-ct114', f.archive, commit, f.digest, run, `${f.stageReceipt}.missing`, f.prodReceipt, '--confirm-ct114']);
  assert.notEqual(res.status, 0);
  assert.equal(existsSync(f.sshLog), false);

  // Mismatched run id
  const badRunReceipt = `${f.stageReceipt}.badrun`;
  const parsed = JSON.parse(readFileSync(f.stageReceipt, 'utf8'));
  writeFileSync(badRunReceipt, JSON.stringify({ ...parsed, run: '9999.1' }));
  res = f.exec(['promote-ct114', f.archive, commit, f.digest, run, badRunReceipt, f.prodReceipt, '--confirm-ct114']);
  assert.notEqual(res.status, 0);
  assert.equal(existsSync(f.sshLog), false);

  // Tampered archive bytes
  writeFileSync(f.archive, 'tampered!');
  res = f.exec(['promote-ct114', f.archive, commit, f.digest, run, f.stageReceipt, f.prodReceipt, '--confirm-ct114']);
  assert.notEqual(res.status, 0);
  assert.equal(existsSync(f.sshLog), false);
});

test('stage --dry-run and promote-ct114 --confirm-ct114 --dry-run pass offline without invoking ssh', (t) => {
  const f = setup(t);

  const stageDry = f.exec(['stage', f.archive, commit, f.digest, run, `${f.stageReceipt}.dry`, '--dry-run']);
  assert.equal(stageDry.status, 0, stageDry.stderr);
  assert.match(stageDry.stdout, /\[dry-run\] CT 100 stage plan/);
  assert.equal(existsSync(`${f.stageReceipt}.dry`), false);

  const prodDry = f.exec(['promote-ct114', f.archive, commit, f.digest, run, f.stageReceipt, f.prodReceipt, '--confirm-ct114', '--dry-run']);
  assert.equal(prodDry.status, 0, prodDry.stderr);
  assert.match(prodDry.stdout, /\[dry-run\] CT 114 promotion plan/);
  assert.equal(existsSync(f.prodReceipt), false);
  assert.equal(existsSync(f.sshLog), false);
});

test('rollback-ct114 enforces --confirm-ct114 and supports --dry-run offline', (t) => {
  const f = setup(t);

  const denied = f.exec(['rollback-ct114']);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /--confirm-ct114/);

  const dry = f.exec(['rollback-ct114', '--confirm-ct114', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /\[dry-run\] CT 114 rollback plan/);
  assert.equal(existsSync(f.sshLog), false);
});

test('operator_promote.sh symlinks workspace, enforces >=9 containers, pins COMPOSE_PROJECT_NAME=sv, and handles legacy searxng', () => {
  const script = readFileSync(operatorPromote, 'utf8');
  assert.match(script, /CT100_STATE_DIR\/workspace/);
  assert.match(script, /count -ge 9/);
  assert.match(script, /COMPOSE_PROJECT_NAME=sv/);
  assert.match(script, /build web feedd/);
  assert.match(script, /searxng\/compose\.yml/);
  assert.match(script, /SOVEREIGN_WEB_BIND=/);
});

test('stage publishes a valid receipt cleanly without unbound variable errors using ssh spy', (t) => {
  const f = setup(t);
  const receiptOut = `${f.stageReceipt}.live-spy`;
  const stageRes = f.exec(['stage', f.archive, commit, f.digest, run, receiptOut]);
  assert.equal(stageRes.status, 0, stageRes.stderr);
  assert.doesNotMatch(stageRes.stderr, /unbound variable/);
  assert.equal(existsSync(receiptOut), true);
  assert.equal(existsSync(f.sshLog), true);

  const prodDry = f.exec(['promote-ct114', f.archive, commit, f.digest, run, receiptOut, f.prodReceipt, '--confirm-ct114', '--dry-run']);
  assert.equal(prodDry.status, 0, prodDry.stderr);
  assert.match(prodDry.stdout, /\[dry-run\] CT 114 promotion plan/);
  assert.match(prodDry.stdout, /\.env\.central/);
  assert.match(prodDry.stdout, /\.env\.services/);
  assert.match(prodDry.stdout, /live-secret fail-closed guard/);
});

test('operator_promote.sh supports CT114_ENV_FILE, .env.services, configs/strategies/automated, and live-secret guard', () => {
  const script = readFileSync(operatorPromote, 'utf8');
  assert.match(script, /CT114_ENV_FILE=\$\{CT114_ENV_FILE:-\$CT114_STATE_DIR\/\.env\.central\}/);
  assert.match(script, /\.env\.services/);
  assert.match(script, /configs\/strategies\/automated/);
  assert.match(script, /ALPACA_LIVE_API_KEY\|ALPACA_LIVE_SECRET_KEY\|POLYMARKET_PRIVATE_KEY/);
});

test('promote-ct114 live-secret guard aborts with key name only (never value) before stopping stack', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'operator-promote-guard-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // What: Offline tar.gz release fixture and local ssh/pct harness for CT 114 guard testing.
  // Does: Executes the remote bash payload locally against a temp state dir containing a forbidden live key.
  // Why: Verifies the bash guard syntax, secret masking, and fail-closed ordering without touching remote hosts.
  const srcDir = join(dir, 'relsrc');
  mkdirSync(srcDir, { recursive: true });
  writeFileSync(join(srcDir, 'RELEASE_COMMIT'), `${commit}\n`);
  const archive = join(dir, 'sovereign.tar.gz');
  const tarRes = spawnSync('tar', ['-czf', archive, '-C', srcDir, 'RELEASE_COMMIT'], { encoding: 'utf8' });
  assert.equal(tarRes.status, 0, tarRes.stderr);
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');

  const stateDir = join(dir, 'ct114-state');
  const releasesDir = join(dir, 'ct114-releases');
  mkdirSync(join(stateDir, '.env.services'), { recursive: true });
  mkdirSync(releasesDir, { recursive: true });
  writeFileSync(join(stateDir, '.env.central'), 'ALPACA_LIVE_API_KEY=""\nSOVEREIGN_WEB_BIND=127.0.0.1\n');
  const secretValue = '0xSuperSecretWalletKeyDoNotLeak';
  writeFileSync(join(stateDir, '.env.services', 'bot.env'), `POLYMARKET_PRIVATE_KEY=${secretValue}\n`);

  const dockerLog = join(dir, 'docker-called');
  const binDir = join(dir, 'bin');
  mkdirSync(binDir, { recursive: true });
  writeFileSync(join(binDir, 'docker'), `#!/bin/sh\necho "$@" >> '${dockerLog}'\nexit 0\n`, { mode: 0o700 });

  const sshExec = join(dir, 'ssh-exec');
  writeFileSync(
    sshExec,
    `#!/usr/bin/env bash
set -euo pipefail
remote_cmd="$4"
bash_cmd="\${remote_cmd#*-- }"
exec bash -c "$bash_cmd"
`,
    { mode: 0o700 },
  );

  const stageReceipt = join(dir, 'stage-receipt.json');
  writeFileSync(
    stageReceipt,
    JSON.stringify({
      schema: 1,
      commit,
      digest,
      run,
      target: 'CT100',
      profile: 'mock',
      native: true,
      api: true,
      dashboard: true,
      mockOrder: true,
      liveDisabled: true,
      stateExternal: true,
    }),
  );

  const res = spawnSync(
    operatorPromote,
    ['promote-ct114', archive, commit, digest, run, stageReceipt, join(dir, 'prod-receipt.json'), '--confirm-ct114'],
    {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        SSH_BIN: sshExec,
        CT114_STATE_DIR: stateDir,
        CT114_RELEASES_DIR: releasesDir,
      },
    },
  );

  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /POLYMARKET_PRIVATE_KEY/);
  assert.doesNotMatch(res.stderr, new RegExp(secretValue));
  assert.doesNotMatch(res.stdout, new RegExp(secretValue));
  assert.equal(existsSync(dockerLog), false, 'docker must not be called when live-secret guard trips');
});
