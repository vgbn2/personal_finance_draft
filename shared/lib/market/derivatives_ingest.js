'use strict';
// Derivatives ingestion module re-export shim.
// Forwards exports from shared/lib/data/derivatives_ingest to preserve legacy import paths.
// Why it is needed: Prevents module resolution errors across older scripts and CLI runners that import from market/derivatives_ingest.
module.exports = require('../data/derivatives_ingest');
