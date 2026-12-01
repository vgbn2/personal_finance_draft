'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '../../..');
const composePath = path.join(root, 'infra/docker/docker-compose.yml');

function cleanEnvironment(scratch) {
  const projectName = `quant-contract-${path.basename(scratch)}`
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-');
  return {
    ...process.env,
    PATH: process.env.PATH,
    HOME: scratch,
    DOCKER_CONFIG: path.join(scratch, 'docker-config'),
    COMPOSE_DISABLE_ENV_FILE: '1',
    COMPOSE_PROJECT_NAME: projectName,
  };
}

function renderCompose(profile, file = composePath) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-compose-'));
  const environment = cleanEnvironment(scratch);
  fs.mkdirSync(environment.DOCKER_CONFIG, { recursive: true });
  const args = [
    'compose',
    '--env-file', '/dev/null',
    '--project-directory', root,
    '-f', file,
  ];
  if (profile) {
    args.push('--profile', profile);
    if (profile === 'monitoring') {
      args.push('--profile', 'writer');
    }
  }
  args.push('config', '--no-env-resolution', '--format', 'json');
  try {
    const result = spawnSync('docker', args, {
      cwd: scratch,
      encoding: 'utf8',
      env: environment,
      timeout: 10000,
    });
    if (result.error) {
      const pathEntries = String(environment.PATH || '').split(path.delimiter).filter(Boolean);
      const dockerOnPath = pathEntries.some((entry) => {
        const candidate = path.join(entry, 'docker');
        try {
          fs.accessSync(candidate, fs.constants.X_OK);
          return true;
        } catch {
          return false;
        }
      });
      assert.fail(
        `Docker Compose could not start: ${result.error.code || result.error.message}; `
        `cwd=${scratch} exists=${fs.existsSync(scratch)}; `
        `dockerOnPath=${dockerOnPath}; PATH=${environment.PATH || '(empty)'}`,
      );
    }
    assert.equal(result.status, 0, 'keyless Compose rendering must preserve unrelated profiles');
    return JSON.parse(result.stdout);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

test('keyless quant Compose retains other profiles and has no credential default', () => {
  const source = fs.readFileSync(composePath, 'utf8');
  const line = source.split('\n').find((item) => /^\s+SOVEREIGN_ROUTER_KEY:/.test(item));
  assert.equal(line?.trim(), 'SOVEREIGN_ROUTER_KEY: ${SOVEREIGN_ROUTER_KEY:-}');

  for (const profile of [undefined, 'writer', 'paper', 'monitoring']) {
    const model = renderCompose(profile);
    assert.ok(model.services.web);
    assert.equal(model.services.quant, undefined);
  }

  const rootModel = renderCompose(undefined, path.join(root, 'docker-compose.yml'));
  assert.ok(rootModel.services.web);
  assert.equal(rootModel.services.quant, undefined);
});

test('actual keyless quant aliases reject startup before Node dispatch', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'quant-startup-'));
  const marker = path.join(scratch, 'node-dispatch');
  try {
    fs.writeFileSync(path.join(scratch, 'node'), [
      '#!/bin/sh',
      'touch "$QUANT_TEST_MARKER"',
      '',
    ].join('\n'), { mode: 0o700 });
    for (const profile of ['quant', 'research']) {
      const renderedCommand = renderCompose(profile).services.quant.command;
      assert.match(renderedCommand[2], /^: "\$\$\{SOVEREIGN_ROUTER_KEY:\?/);
      // Compose keeps doubled dollars in config JSON and unescapes them for container execution.
      const command = renderedCommand.map((argument) => argument.replaceAll('$$', '$'));
      assert.deepEqual(command.slice(0, 2), ['/bin/sh', '-c']);
      fs.rmSync(marker, { force: true });
      const result = spawnSync(command[0], command.slice(1), {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...cleanEnvironment(scratch),
          PATH: `${scratch}:${process.env.PATH}`,
          QUANT_TEST_MARKER: marker,
        },
        timeout: 3000,
      });

      assert.ifError(result.error);
      assert.notEqual(result.status, 0);
      assert.equal(fs.existsSync(marker), false);
      assert.match(result.stderr, /SOVEREIGN_ROUTER_KEY is required/);
    }
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});
