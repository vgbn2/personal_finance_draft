import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const { findBackendBinary, REPO_ROOT } = require('./paths.ts') as {
  findBackendBinary: () => string | null;
  REPO_ROOT: string;
};

export interface EnsureNativeCoreOptions {
  repoRoot?: string;
  silent?: boolean;
}

/**
 * What is it?
 *   On-demand CMake builder for the native C++20 Sovereign Core binary.
 * What does it do?
 *   Locates an existing sovereign_wealth executable or configures and compiles it via CMake when enabled.
 * Why is it needed?
 *   Provides deterministic native core discovery and isolated CMake fixture builds without manual setup steps.
 */
export function ensureNativeCore(options: EnsureNativeCoreOptions = {}): string | null {
  const silent = Boolean(options.silent);
  const repoRoot = options.repoRoot ? path.resolve(options.repoRoot) : REPO_ROOT;
  const isCustomRoot = Boolean(options.repoRoot && path.resolve(options.repoRoot) !== REPO_ROOT);
  const binaryName = process.platform === 'win32' ? 'sovereign_wealth.exe' : 'sovereign_wealth';
  const customBuildDir = path.join(repoRoot, 'builds', 'native');
  const customBinary = path.join(customBuildDir, binaryName);

  const existing = isCustomRoot
    ? (fs.existsSync(customBinary) ? customBinary : null)
    : findBackendBinary();
  if (existing) {
    if (!silent) {
      console.log(`[NATIVE-CORE] Native C++20 Sovereign Core binary ready: ${existing}`);
    }
    return existing;
  }

  if (process.env.SOVEREIGN_DISABLE_CPP === '1' || process.env.SOVEREIGN_DISABLE_CPP === 'true') {
    if (!silent) {
      console.log('[NATIVE-CORE] Native C++ engine disabled via SOVEREIGN_DISABLE_CPP.');
    }
    return null;
  }

  const cmakeCheck = spawnSync('cmake', ['--version'], { encoding: 'utf8' });
  if (cmakeCheck.status !== 0) {
    if (!silent) {
      console.warn('[NATIVE-CORE] CMake not found on PATH. Native C++ engine compilation skipped.');
    }
    return null;
  }

  if (!silent) {
    console.log('[NATIVE-CORE] Compiling native C++20 Sovereign Core engine (Release mode)...');
  }

  const buildDir = isCustomRoot ? customBuildDir : path.join(repoRoot, 'build', 'core');
  const rootCmake = path.join(repoRoot, 'CMakeLists.txt');
  const srcDir = fs.existsSync(rootCmake) ? repoRoot : path.join(repoRoot, 'backend', 'cpp_core');

  const configure = spawnSync(
    'cmake',
    ['-S', srcDir, '-B', buildDir, '-DCMAKE_BUILD_TYPE=Release', '-DSOVEREIGN_ENABLE_ONNX_RUNTIME=OFF'],
    { cwd: repoRoot, stdio: silent ? 'pipe' : 'inherit' },
  );
  if (configure.status !== 0) {
    if (!silent) {
      console.warn(`[NATIVE-CORE] CMake configure failed with exit code ${configure.status}.`);
    }
    return null;
  }

  const build = spawnSync(
    'cmake',
    ['--build', buildDir, '--config', 'Release', '--parallel'],
    { cwd: repoRoot, stdio: silent ? 'pipe' : 'inherit' },
  );
  if (build.status !== 0) {
    if (!silent) {
      console.warn(`[NATIVE-CORE] CMake build failed with exit code ${build.status}.`);
    }
    return null;
  }

  const newlyBuilt = isCustomRoot
    ? (fs.existsSync(customBinary) ? customBinary : null)
    : findBackendBinary();
  if (newlyBuilt && !silent) {
    console.log(`[NATIVE-CORE] Successfully built native C++ core: ${newlyBuilt}`);
  }
  return newlyBuilt;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  ensureNativeCore();
}

export default { ensureNativeCore };
