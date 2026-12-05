'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

type TypeScriptApi = typeof import('typescript');
let tsInstance: TypeScriptApi | undefined;
function getTs(): TypeScriptApi {
  if (!tsInstance) {
    tsInstance = require('typescript');
  }
  return tsInstance as TypeScriptApi;
}

// Node 24+ native TypeScript type-stripping guard.
// Skips registering a custom typescript.transpileModule hook when Node natively supports .ts execution.
// Without this guard, Node 24 worktrees without the typescript package installed crash when requiring .ts modules.
const hasNativeTsStrip = Boolean(process.features && process.features.typescript);

if (!hasNativeTsStrip && !require.extensions['.ts']) {
  require.extensions['.ts'] = function(module, filename) {
    const ts = getTs();
    const content = fs.readFileSync(filename, 'utf8');
    const compiled = ts.transpileModule(content, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        esModuleInterop: true,
      },
    });
    (module as NodeModule & { _compile(code: string, filename: string): void })._compile(compiled.outputText, filename);
  };
}

if (!Module._sovereignTsResolvePatched) {
  Module._sovereignTsResolvePatched = true;
  const originalResolve = Module._resolveFilename;
  Module._resolveFilename = function(request: string, parent: NodeModule | undefined, isMain: boolean, options: unknown) {
    try {
      return originalResolve.call(this, request, parent, isMain, options);
    } catch (err) {
      const error = err as NodeJS.ErrnoException;
      if (error.code === 'MODULE_NOT_FOUND' && parent && parent.filename) {
        const dir = path.dirname(parent.filename);
        const resolvedPath = path.resolve(dir, request);
        if (fs.existsSync(resolvedPath + '.ts')) {
          return resolvedPath + '.ts';
        }
        if (fs.existsSync(path.join(resolvedPath, 'index.ts'))) {
          return path.join(resolvedPath, 'index.ts');
        }
      }
      throw error;
    }
  };
}
