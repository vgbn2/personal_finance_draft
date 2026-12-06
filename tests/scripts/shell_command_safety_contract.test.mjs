import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SCAN_ROOTS = ['backend', 'frontend', 'tools'];
const SOURCE_EXTENSIONS = new Set(['.ts', '.js', '.mjs', '.cjs']);
const EXCLUDED_DIRS = new Set(['node_modules', 'build', 'dist', 'tests']);

// What: Recursive source file collector for production directories.
// Does: Walks `backend/`, `frontend/`, and `tools/` collecting `.ts`/`.js`/`.mjs`/`.cjs` files while skipping `node_modules/`, `build/`, `dist/`, and `tests/`.
// Why: Keeps the shell-safety contract scoped to shipped production code without false positives from test fixtures or build artifacts.
function collectProductionSourceFiles() {
  const files = [];

  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        walk(fullPath);
      } else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        files.push(fullPath);
      }
    }
  }

  for (const root of SCAN_ROOTS) {
    walk(path.join(REPO_ROOT, root));
  }
  return files.sort();
}

function relativeRepoPath(filePath) {
  return path.relative(REPO_ROOT, filePath).split(path.sep).join('/');
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

test('legacy CodeQL #45 file tools/operational/update_system.js is absent', () => {
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, 'tools', 'operational', 'update_system.js')),
    false,
    'tools/operational/update_system.js must remain absent on refactor/v2',
  );
});

// What: Repository-wide child_process shell-safety contract across production source files.
// Does: Scans production `.ts`/`.js`/`.mjs`/`.cjs` files for `shell: true`, conditional `shell: process.platform`, `child_process` `exec`/`execSync` calls, and `powershell.exe -Command` or `cmd.exe /c` wrappers.
// Why: Prevents regression of CodeQL `js/shell-command-injection-from-environment` vulnerabilities in runtime, CLI, and tooling modules.
test('production code contains zero shell: true, conditional shell, child_process exec/execSync, or shell wrappers', () => {
  const files = collectProductionSourceFiles();
  assert.ok(files.length > 0, 'Expected production source files under backend/, frontend/, tools/');

  const shellTrueViolations = [];
  const conditionalShellViolations = [];
  const execViolations = [];
  const shellWrapperViolations = [];

  const childProcessExecImportPattern =
    /(?:import\s*\{[^}]*\b(?:exec|execSync)\b[^}]*\}\s*from\s*['"](?:node:)?child_process['"]|(?:const|let|var)\s*\{[^}]*\b(?:exec|execSync)\b[^}]*\}\s*=\s*require\s*\(\s*['"](?:node:)?child_process['"]\s*\))/;
  const bareExecCallPattern = /(?<![.\w$])exec\s*\(/;
  const memberChildProcessExecPattern = /\bchild_?[pP]rocess\s*\.\s*exec\s*\(/;
  const execSyncCallPattern = /\bexecSync\s*\(/;
  const powershellWrapperPattern = /powershell\.exe[^\n;]*-Command/i;
  const cmdWrapperPattern = /cmd\.exe[^\n;]*\/c\b/i;

  for (const filePath of files) {
    const rel = relativeRepoPath(filePath);
    const source = fs.readFileSync(filePath, 'utf8');
    const lines = source.split(/\r?\n/);

    if (childProcessExecImportPattern.test(source)) {
      execViolations.push(`${rel}: imports exec/execSync from child_process`);
    }

    lines.forEach((line, idx) => {
      const lineNo = idx + 1;
      if (/\bshell\s*:\s*true\b/.test(line)) {
        shellTrueViolations.push(`${rel}:${lineNo}: ${line.trim()}`);
      }
      if (/\bshell\s*:\s*process\.platform\b/.test(line) || /\bshell\s*:[^,}\n]*\?/.test(line)) {
        conditionalShellViolations.push(`${rel}:${lineNo}: ${line.trim()}`);
      }
      if (execSyncCallPattern.test(line) || memberChildProcessExecPattern.test(line)) {
        execViolations.push(`${rel}:${lineNo}: ${line.trim()}`);
      } else if (bareExecCallPattern.test(line) && !/^\s*(?:\/\/|\*)/.test(line)) {
        execViolations.push(`${rel}:${lineNo}: ${line.trim()}`);
      }
      if (powershellWrapperPattern.test(line) || cmdWrapperPattern.test(line)) {
        shellWrapperViolations.push(`${rel}:${lineNo}: ${line.trim()}`);
      }
    });
  }

  assert.deepEqual(shellTrueViolations, [], `Forbidden shell: true found:\n${shellTrueViolations.join('\n')}`);
  assert.deepEqual(
    conditionalShellViolations,
    [],
    `Forbidden conditional shell option found:\n${conditionalShellViolations.join('\n')}`,
  );
  assert.deepEqual(execViolations, [], `Forbidden child_process exec/execSync found:\n${execViolations.join('\n')}`);
  assert.deepEqual(
    shellWrapperViolations,
    [],
    `Forbidden powershell.exe -Command or cmd.exe /c wrapper found:\n${shellWrapperViolations.join('\n')}`,
  );
});

test('update.ts and backend_bridge.ts explicitly enforce shell: false without shell wrappers', () => {
  const updatePath = path.join(REPO_ROOT, 'frontend', 'cli', 'commands', 'operational', 'update.ts');
  const updateCode = stripComments(fs.readFileSync(updatePath, 'utf8'));
  const updateSpawnCount = (updateCode.match(/\bspawnSync\s*\(/g) || []).length;
  const updateShellFalseCount = (updateCode.match(/\bshell\s*:\s*false\b/g) || []).length;
  assert.equal(updateSpawnCount, 2, 'update.ts should retain exactly 2 spawnSync call sites');
  assert.equal(updateShellFalseCount, 2, 'Every spawnSync call in update.ts must specify shell: false');

  const bridgePath = path.join(REPO_ROOT, 'backend', 'services', 'runtime', 'backend_bridge.ts');
  const bridgeSource = fs.readFileSync(bridgePath, 'utf8');
  const bridgeCode = stripComments(bridgeSource);
  assert.ok(/\bshell\s*:\s*false\b/.test(bridgeCode), 'backend_bridge.ts must enforce shell: false');
  assert.equal(/powershell\.exe/i.test(bridgeSource), false, 'backend_bridge.ts must not reference powershell.exe');
  assert.equal(/cmd\.exe/i.test(bridgeSource), false, 'backend_bridge.ts must not reference cmd.exe');

  const gatewayFnMatch = bridgeCode.match(/function buildTradeGatewayLaunch[\s\S]*?\n\}/);
  assert.ok(gatewayFnMatch, 'buildTradeGatewayLaunch must exist in backend_bridge.ts');
  const gatewayFnBody = gatewayFnMatch[0];
  const returnCount = (gatewayFnBody.match(/\breturn\s*\{/g) || []).length;
  const gatewayShellFalseCount = (gatewayFnBody.match(/\bshell\s*:\s*false\b/g) || []).length;
  assert.equal(returnCount, 3, 'buildTradeGatewayLaunch should have 3 launch return branches (dist, tsx cli.mjs, bootstrap)');
  assert.equal(gatewayShellFalseCount, 3, 'Every buildTradeGatewayLaunch return branch must set shell: false');
  assert.match(gatewayFnBody, /'tsx',\s*'dist',\s*'cli\.mjs'/);
  assert.match(gatewayFnBody, /command:\s*process\.execPath/);
});
