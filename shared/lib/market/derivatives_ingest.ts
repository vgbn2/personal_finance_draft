/**
 * What is it? Backward-compatibility re-export shim for derivatives ingestion.
 * What does it do? Delegates to `shared/lib/data/derivatives_ingest` so market-domain imports keep resolving.
 * Why is it needed? Without this shim, consumers referencing `shared/lib/market/derivatives_ingest` would fail to load.
 */
module.exports = require('../data/derivatives_ingest.ts');
