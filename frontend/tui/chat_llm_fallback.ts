'use strict';

interface FlagOptionObject {
  label?: string;
  value: string;
}

type FlagOption = string | FlagOptionObject;

interface FlagMeta {
  t: string;
  def?: string | boolean | number;
  opts?: FlagOption[] | (() => FlagOption[]);
  options?: FlagOption[] | (() => FlagOption[]);
  pickSymbol?: boolean;
  pickStrategy?: boolean;
}

interface ManifestCommand {
  id: string;
  desc?: string;
  flags?: Record<string, FlagMeta>;
}

interface ManifestCategory {
  cmds?: ManifestCommand[];
}

interface AiClientModule {
  ask: (text: string, systemPrompt: string) => Promise<{ text?: string } | null>;
}

interface DashboardExecModule {
  defaultFlagValues: (cmd: ManifestCommand) => Record<string, string | boolean | number | undefined>;
}

interface ChatParserModule {
  matchUniverse: (query: string, universe: string[]) => string;
  matchSelOption: (query: string, meta: FlagMeta) => string | null;
}

interface Universes {
  symbolUniverse?: string[];
  strategyUniverse?: string[];
}

type LlmResolutionResult =
  | { ok: false; reason: 'llm_unavailable' | 'llm_invalid_response' | 'llm_unknown_command' }
  | { ok: true; cmd: ManifestCommand; flagValues: Record<string, string | boolean | number | undefined>; source: 'llm' };

const { ask } = require('../../backend/research/ai/ai_client.ts') as AiClientModule;
const { defaultFlagValues } = require('./dashboard_exec.ts') as DashboardExecModule;
const { matchUniverse, matchSelOption } = require('./chat_parser.ts') as ChatParserModule;

function optionsSummary(meta: FlagMeta): string {
  let opts = meta.opts || meta.options;
  if (typeof opts === 'function') {
    try { opts = opts(); } catch { opts = []; }
  }
  if (meta.t !== 'sel' || !Array.isArray(opts) || opts.length > 8) return meta.t;
  const values = opts.map((o) => (o && typeof o === 'object') ? o.value : o);
  return `one of: ${values.join('|')}`;
}

function buildSystemPrompt(M: ManifestCategory[] | undefined): string {
  const lines: string[] = [
    'You resolve free-text requests into a single CLI command for a trading-platform dashboard.',
    'Output ONLY one JSON object, no prose, no markdown fences, of the exact shape:',
    '{"command_id":"<id from the list below, copied exactly>","flags":{"--flag-name":"value"}}',
    'Omit any flag you are not confident about. If nothing in the list matches, output {"command_id":null}.',
    '',
    'Commands:',
  ];
  for (const cat of M || []) {
    for (const cmd of cat.cmds || []) {
      const flagDescs = Object.entries(cmd.flags || {})
        .map(([key, meta]) => `${key}(${optionsSummary(meta)})`)
        .join(', ');
      lines.push(`- ${cmd.id}: ${cmd.desc || ''}${flagDescs ? ' | flags: ' + flagDescs : ''}`);
    }
  }
  return lines.join('\n');
}

function extractJson(text: string): Record<string, unknown> | null {
  if (!text) return null;
  const match = String(text).match(/\{[\s\S]*\}/);
  if (!match) return null;
  try {
    const parsed: unknown = JSON.parse(match[0]);
    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function findCommand(M: ManifestCategory[] | undefined, commandId: unknown): ManifestCommand | null {
  if (typeof commandId !== 'string' || !commandId) return null;
  for (const cat of M || []) {
    for (const cmd of cat.cmds || []) {
      if (cmd.id === commandId) return cmd;
    }
  }
  return null;
}

async function resolveWithLLM(
  text: string,
  M: ManifestCategory[],
  universes: Universes = {},
): Promise<LlmResolutionResult> {
  const { symbolUniverse = [], strategyUniverse = [] } = universes;
  const systemPrompt = buildSystemPrompt(M);

  const response = await ask(text, systemPrompt);
  if (!response || !response.text) return { ok: false, reason: 'llm_unavailable' };

  const parsed = extractJson(response.text);
  if (!parsed) return { ok: false, reason: 'llm_invalid_response' };

  const cmd = findCommand(M, parsed['command_id']);
  if (!cmd) return { ok: false, reason: 'llm_unknown_command' };

  const flagValues = defaultFlagValues(cmd);
  const rawFlagsValue = parsed['flags'];
  const rawFlags = (rawFlagsValue && typeof rawFlagsValue === 'object' && !Array.isArray(rawFlagsValue))
    ? rawFlagsValue as Record<string, unknown>
    : {};
  const cmdFlags = cmd.flags || {};

  for (const [key, value] of Object.entries(rawFlags)) {
    const meta = Object.prototype.hasOwnProperty.call(cmdFlags, key) ? cmdFlags[key] : undefined;
    if (!meta) continue;
    if (meta.t === 'yn') {
      flagValues[key] = Boolean(value);
      continue;
    }
    const strValue = String(value);
    flagValues[key] = meta.pickSymbol
      ? matchUniverse(strValue, symbolUniverse)
      : meta.pickStrategy
        ? matchUniverse(strValue, strategyUniverse)
        : meta.t === 'sel'
          ? (matchSelOption(strValue, meta) || strValue)
          : strValue;
  }

  return { ok: true, cmd, flagValues, source: 'llm' };
}

module.exports = { resolveWithLLM, buildSystemPrompt };
