import { existsSync } from 'node:fs';
import { createRequire as __createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from '../../services/runtime/paths.ts';

const require = __createRequire(import.meta.url);

// What: Environment-aware module path resolver for cross-package repo helpers.
// Does: Resolves compiled `.js` paths (`builds/ts/`, `dist/`, root) first when running from compiled JS, or `.ts` first when running from TypeScript source.
// Why: Static `path.join(REPO_ROOT, '...ts')` bypasses `tsc` extension rewriting and fails in compiled `dist/mcp/index.js` on Node builds without `node_use_amaro`.
export function resolveRepoModulePath(
  relNoExt: string,
  options: { repoRoot?: string; compiled?: boolean } = {},
): string {
  const repoRoot = options.repoRoot || REPO_ROOT;
  const isCompiled = options.compiled ?? (path.extname(fileURLToPath(import.meta.url)) === '.js');
  const candidates = isCompiled
    ? [
        path.join(repoRoot, 'builds', 'ts', `${relNoExt}.js`),
        path.join(repoRoot, 'dist', `${relNoExt}.js`),
        path.join(repoRoot, `${relNoExt}.js`),
        path.join(repoRoot, `${relNoExt}.ts`),
      ]
    : [
        path.join(repoRoot, `${relNoExt}.ts`),
        path.join(repoRoot, 'builds', 'ts', `${relNoExt}.js`),
        path.join(repoRoot, 'dist', `${relNoExt}.js`),
        path.join(repoRoot, `${relNoExt}.js`),
      ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[0] ?? path.join(repoRoot, `${relNoExt}.${isCompiled ? 'js' : 'ts'}`);
}

// What: Cross-runtime CommonJS module loader backed by `resolveRepoModulePath`.
// Does: Requires the resolved repo module path synchronously using `createRequire`.
// Why: Allows MCP tools and access-control helpers to run identically from source `.ts` and compiled `dist/mcp/`.
export function loadRepoModule<T = any>(relNoExt: string): T {
  return require(resolveRepoModulePath(relNoExt)) as T;
}
