'use strict';

// CommonJS compatibility shim for shared/lib/risk/options_greek_risk.ts.
// Re-exports the canonical Node-24 TypeScript module so unmigrated CJS callers keep resolving without edits.
// Without this shim, existing require('.../risk/options_greek_risk.js') callers outside shared/ would fail to load.
module.exports = require('./options_greek_risk.ts');
