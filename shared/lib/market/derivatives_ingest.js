'use strict';
// Backward-compatibility re-export shim for derivatives ingestion.
// Delegates to shared/lib/data/derivatives_ingest so existing market-domain test imports keep resolving.
// Without this shim, tests importing shared/lib/market/derivatives_ingest.js would fail to load.
module.exports = require('../data/derivatives_ingest');
