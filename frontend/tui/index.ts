'use strict';

const engine = require('./engine/index.ts') as Record<string, unknown>;
const intersection = require('./intersection.ts') as Record<string, unknown>;
const manifest = require('./manifest.ts') as unknown;

/**
 * TUI/CLI Hybrid Module
 *
 * This module exports the decoupled architecture for Sovereign Terminal.
 */
module.exports = {
  ...engine,
  ...intersection,
  MANIFEST: manifest,
  promptMultiSelect: engine['promptMultiSelect'],
};
