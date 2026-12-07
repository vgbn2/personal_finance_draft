'use strict';

// What: CommonJS runtime resolver fallback for emitted TypeScript builds (`builds/ts/`).
// Does: Wraps Node's `Module._resolveFilename` once so `.ts`/`.mts`/`.cts` CJS `require()` targets retry `.js`/`.mjs`/`.cjs` when running compiled `.js` output.
// Why: TypeScript's `rewriteRelativeImportExtensions` rewrites static `import` statements but leaves `require('./...ts')` untouched, which otherwise fails with MODULE_NOT_FOUND in emitted JS tests/builds.
interface PatchedModuleConstructor {
  _resolveFilename: (request: string, parent: unknown, isMain: boolean, options: unknown) => string;
  _sovereignEmittedTsResolvePatched?: boolean;
}

function installEmittedTsResolveHook(): void {
  const Module = require('node:module') as PatchedModuleConstructor;
  if (Module._sovereignEmittedTsResolvePatched) return;
  Module._sovereignEmittedTsResolvePatched = true;
  const originalResolveFilename = Module._resolveFilename;
  Module._resolveFilename = function resolveWithEmittedFallback(
    this: unknown,
    request: string,
    parent: unknown,
    isMain: boolean,
    options: unknown,
  ): string {
    try {
      return originalResolveFilename.call(this, request, parent, isMain, options);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null | undefined)?.code;
      if (code === 'MODULE_NOT_FOUND' && /\.(?:ts|mts|cts)$/.test(request)) {
        const rewritten = request.replace(/\.([mc]?)ts$/, '.$1js');
        try {
          return originalResolveFilename.call(this, rewritten, parent, isMain, options);
        } catch (retryErr) {
          if ((retryErr as NodeJS.ErrnoException | null | undefined)?.code === 'MODULE_NOT_FOUND') {
            throw err;
          }
          throw retryErr;
        }
      }
      throw err;
    }
  };
}

installEmittedTsResolveHook();

module.exports = { installEmittedTsResolveHook };
