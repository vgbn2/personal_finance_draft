'use strict';

// CommonJS compatibility shim for shared/lib/runtime/paths.ts.
// Re-exports the canonical Node-24 TypeScript module so unmigrated CJS callers keep resolving without edits.
// Without this shim, existing require('.../runtime/paths.js') callers outside shared/ would fail to load.
module.exports = require('./paths.ts');
