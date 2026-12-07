const constants = require('./constants.ts') as Record<string, unknown>;
const familySections = require('./family_sections.ts') as Record<string, unknown>;
const validation = require('./validation.ts') as Record<string, unknown>;

module.exports = { ...constants, ...familySections, ...validation };
