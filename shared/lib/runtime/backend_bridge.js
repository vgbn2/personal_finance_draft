'use strict';

// CommonJS compatibility shim for shared/lib/runtime/backend_bridge.ts.
// Re-exports the canonical Node-24 TypeScript module so unmigrated CJS callers keep resolving without edits.
// Without this shim, existing require('.../runtime/backend_bridge.js') callers outside shared/ would fail to load.
module.exports = require('./backend_bridge.ts');
