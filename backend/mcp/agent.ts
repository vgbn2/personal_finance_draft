
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
import { fileURLToPath as __fileURLToPath } from 'node:url';
import * as __pathMod from 'node:path';
const __filename = __fileURLToPath(import.meta.url);
const __dirname = __pathMod.dirname(__filename);
const { spawnSync } = require('node:child_process') as typeof import('node:child_process');
const path = require('node:path') as typeof import('node:path');
const { ask } = require('../research/ai/ai_client.ts') as {
  ask: (prompt: string, systemPrompt?: string) => Promise<{ text: string; source: string } | null>;
};
const { buildChildEnvironment } = require('../services/runtime/environment_manifest.ts') as {
  buildChildEnvironment: (env: NodeJS.ProcessEnv, surface: string, opts: Record<string, unknown>) => NodeJS.ProcessEnv;
};
const { classifyMcpCliCapability } = require('../services/runtime/backend_bridge.ts') as {
  classifyMcpCliCapability: (args: string[]) => string;
};

const ROOT = path.resolve(__dirname, '..', '..');
const CLI_PATH = path.join(ROOT, 'frontend', 'cli', 'sovereign_cli.ts');

const TOOLS = {
  status: { description: 'Get system status', args: {} },
  backtest: { description: 'Run a backtest command', args: { strategy: 'strategy name or path' } },
  trade: { description: 'Run a trade command', args: { action: 'trade subcommand' } },
  backfill: { description: 'Run a backfill command', args: { symbol: 'symbol or universe' } },
} as const;

interface CliRunResult {
  status: number;
  stdout: string;
  stderr: string;
  error: string | null;
  ok?: boolean;
  summary?: string;
  message?: string;
}

function runCli(args: string[]): CliRunResult {
  const capability = classifyMcpCliCapability(args);
  if (capability === 'account_read' || capability === 'execution') {
    return {
      status: 1,
      stdout: JSON.stringify({
        ok: false,
        error: 'environment_surface_denied',
        surface: 'mcp',
        required_capability: capability,
      }),
      stderr: '',
      error: 'environment_surface_denied',
    };
  }
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: buildChildEnvironment(process.env, 'mcp', {
      overrides: {
        SOVEREIGN_SKIP_DOTENV: '1',
        SOVEREIGN_SKIP_LOCAL_ENV: '1',
      },
    }),
  });

  return {
    status: result.status ?? 1,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error ? String(result.error.message || result.error) : null,
  };
}

function slimResult(toolName: string, result: CliRunResult | null | undefined) {
  if (!result || typeof result !== 'object') return result;
  if (toolName === 'status') {
    return {
      status: result.status,
      ok: result.ok,
      summary: result.summary || result.message || null,
    };
  }
  return {
    status: result.status,
    stdout: String(result.stdout || '').slice(0, 1200),
    stderr: String(result.stderr || '').slice(0, 400),
  };
}

function executeTool(toolName: string, args: Record<string, unknown> = {}): CliRunResult {
  switch (toolName) {
    case 'status':
      return runCli(['status', '--json']);
    case 'backtest':
      return runCli(['backtest', '--json', ...(args.strategy ? ['--strategy', String(args.strategy)] : [])]);
    case 'trade':
      return runCli(['trade', ...(args.action ? [String(args.action)] : [])]);
    case 'backfill':
      return runCli(['backfill', ...(args.symbol ? [String(args.symbol)] : [])]);
    default:
      return { status: 1, stdout: '', stderr: `Unsupported tool: ${toolName}`, error: 'unsupported_tool' };
  }
}

function extractToolCall(text: string): { toolName: string; args: Record<string, unknown> } | null {
  const match = String(text || '').match(/\[TOOL_CALL\]([\s\S]*?)\[\/TOOL_CALL\]/);
  if (!match || !match[1]) return null;
  try {
    const payload = JSON.parse(match[1]) as Record<string, unknown>;
    const toolName = (payload.tool || payload.name || payload.command) as string | undefined;
    return toolName
      ? { toolName, args: (payload.args || payload.parameters || {}) as Record<string, unknown> }
      : null;
  } catch {
    return null;
  }
}

async function agentLoop(query: string, options: { systemPrompt?: string } = {}) {
  const systemPrompt = options.systemPrompt || [
    'You are the local trading assistant for Sovereign.',
    'If you need to call a tool, emit one [TOOL_CALL]{"tool":"name","args":{...}}[/TOOL_CALL] block.',
    'Keep the final answer concise and grounded in the tool output.',
  ].join(' ');

  let prompt = String(query || '').trim();
  if (!prompt) {
    return { status: 'error', error: 'empty_query' };
  }

  for (let iteration = 0; iteration < 5; iteration += 1) {
    const response = await ask(prompt, systemPrompt);
    if (!response) {
      return { status: 'error', error: 'AI agent backend unavailable' };
    }

    const toolCall = extractToolCall(response.text);
    if (!toolCall) {
      return { status: 'ok', text: response.text, source: response.source };
    }

    const toolResult = executeTool(toolCall.toolName, toolCall.args);
    const slim = slimResult(toolCall.toolName, toolResult);
    prompt = `Tool ${toolCall.toolName} returned: ${JSON.stringify(slim)}\nRespond to the user with the result.`;
  }

  return { status: 'ok', text: 'Agent loop stopped after 5 iterations.', source: 'local-agent' };
}

export { TOOLS, agentLoop, executeTool, runCli, slimResult };
