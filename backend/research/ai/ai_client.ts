const DEFAULT_ROUTER_MODEL = 'ag/gemini-3.8-flash';
const DEFAULT_OLLAMA_BASE = 'http://localhost:11434';
const DEFAULT_OLLAMA_MODEL = 'qwen-sovereign';
const DEFAULT_ROUTER_TIMEOUT_MS = 45000;
const PROBE_TTL_MS = 60000;

const CANONICAL_FAMILIES = new Set([
  'momentum',
  'mean_reversion',
  'breakout',
  'volatility',
  'microstructure',
  'event_drift',
  'stat_arb',
  'trend_following',
  'ml_alpha',
  'prediction',
]);

const ROUTER_MODEL = process.env.SOVEREIGN_ROUTER_MODEL || DEFAULT_ROUTER_MODEL;

let cachedWorkingRouterUrl: string | null = null;
let lastRouterProbeAt = 0;

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

interface AiUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
}

interface ResolvedAiConfig {
  routerCandidates: string[];
  routerKey: string;
  routerModel: string;
  routerFallbackModels: string[];
  routerTimeoutMs: number;
  ollamaBase: string;
  ollamaModel: string;
}

interface SynthesizedStrategy {
  family: string;
  universe: string[];
  risk: {
    risk_weight: number;
    stop_loss_pct: number;
    [key: string]: unknown;
  };
  entry_signal: string;
  exit_signal: string;
  source: string;
  usage: AiUsage | null;
  [key: string]: unknown;
}

function stripTrailingSlashes(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/**
 * Resolve runtime AI router and Ollama settings from the environment on each call.
 * Parses comma-separated SOVEREIGN_ROUTER_URLS + SOVEREIGN_ROUTER_URL with trailing slashes stripped.
 * Without dynamic resolution, late-loaded .env values or test overrides are ignored and unset routers would silently fall back to hardcoded LAN/Tailscale IPs.
 */
function resolveAiConfig(env: NodeJS.ProcessEnv = process.env): ResolvedAiConfig {
  const rawUrls: string[] = [];
  if (env.SOVEREIGN_ROUTER_URL) rawUrls.push(env.SOVEREIGN_ROUTER_URL);
  if (env.SOVEREIGN_ROUTER_URLS) {
    for (const part of String(env.SOVEREIGN_ROUTER_URLS).split(',')) {
      if (part.trim()) rawUrls.push(part);
    }
  }

  const seen = new Set<string>();
  const routerCandidates: string[] = [];
  for (const raw of rawUrls) {
    const clean = stripTrailingSlashes(raw);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      routerCandidates.push(clean);
    }
  }

  const routerModel = (env.SOVEREIGN_ROUTER_MODEL || DEFAULT_ROUTER_MODEL).trim() || DEFAULT_ROUTER_MODEL;
  const routerFallbackModels = String(env.SOVEREIGN_ROUTER_FALLBACK_MODELS || '')
    .split(',')
    .map((m) => m.trim())
    .filter((m) => Boolean(m) && m !== routerModel);

  const parsedTimeout = Number(env.SOVEREIGN_ROUTER_TIMEOUT_MS);
  const routerTimeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0
    ? parsedTimeout
    : DEFAULT_ROUTER_TIMEOUT_MS;

  const ollamaBase = stripTrailingSlashes(env.OLLAMA_BASE_URL || DEFAULT_OLLAMA_BASE) || DEFAULT_OLLAMA_BASE;
  const ollamaModel = (env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL).trim() || DEFAULT_OLLAMA_MODEL;

  return {
    routerCandidates,
    routerKey: String(env.SOVEREIGN_ROUTER_KEY || '').trim(),
    routerModel,
    routerFallbackModels,
    routerTimeoutMs,
    ollamaBase,
    ollamaModel,
  };
}

function resetRouterCache(): void {
  cachedWorkingRouterUrl = null;
  lastRouterProbeAt = 0;
}

async function cancelBodySafely(res: Response): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // ignore body cancellation errors on already-closed streams
  }
}

async function findWorkingRouterUrl(config: ResolvedAiConfig): Promise<string | null> {
  if (!config.routerKey || config.routerCandidates.length === 0) {
    resetRouterCache();
    return null;
  }

  const now = Date.now();
  if (
    cachedWorkingRouterUrl
    && config.routerCandidates.includes(cachedWorkingRouterUrl)
    && (now - lastRouterProbeAt) < PROBE_TTL_MS
  ) {
    return cachedWorkingRouterUrl;
  }

  for (const url of config.routerCandidates) {
    try {
      const res = await fetch(`${url}/models`, {
        headers: { Authorization: `Bearer ${config.routerKey}` },
        signal: AbortSignal.timeout(3000),
      });
      await cancelBodySafely(res);
      if (res.ok) {
        cachedWorkingRouterUrl = url;
        lastRouterProbeAt = now;
        return url;
      }
    } catch {
      // try next configured candidate
    }
  }

  // Explicitly clear stale cached URL when every probe fails so callers fall back immediately.
  // Prevents dead routers from remaining sticky after TTL expiry and burning full request timeouts.
  resetRouterCache();
  return null;
}

function reportAiFailure(stage: string, reason: string, started: number, status?: number): void {
  console.error('[AI-FAILURE] ' + JSON.stringify({
    stage,
    reason,
    elapsed_ms: Date.now() - started,
    ...(status === undefined ? {} : { status }),
  }));
}

async function requestRouterChat(
  routerUrl: string,
  routerKey: string,
  model: string,
  timeoutMs: number,
  messages: ChatMessage[],
  started: number,
): Promise<{ text: string; source: string; usage: AiUsage | null } | null> {
  try {
    const res = await fetch(`${routerUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${routerKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        temperature: 0.7,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      reportAiFailure('router', 'http_error', started, res.status);
      await cancelBodySafely(res);
      return null;
    }

    const data = await res.json() as { choices?: Array<{ message?: { content?: unknown } }>; usage?: AiUsage };
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text === 'string' && text.trim()) {
      return { text: text.trim(), source: `router:${model}`, usage: data.usage || null };
    }
    reportAiFailure('router', 'empty_response', started);
    return null;
  } catch (error) {
    const e = error as { name?: string } | null | undefined;
    const reason = e?.name === 'TimeoutError'
      ? 'timeout'
      : (e?.name === 'SyntaxError' ? 'response_json_invalid' : 'transport_error');
    reportAiFailure('router', reason, started);
    return null;
  }
}

async function askRouter(
  config: ResolvedAiConfig,
  prompt: string,
  systemPrompt: string,
  allowFallback: boolean,
  started: number,
) {
  if (!config.routerKey) {
    reportAiFailure('router', 'missing_key', started);
    return null;
  }
  const routerUrl = await findWorkingRouterUrl(config);
  if (!routerUrl) {
    reportAiFailure('router', 'unavailable', started);
    return null;
  }
  const messages: ChatMessage[] = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  messages.push({ role: 'user', content: prompt });
  const models = allowFallback ? [config.routerModel, ...config.routerFallbackModels] : [config.routerModel];
  for (const model of models) {
    const result = await requestRouterChat(routerUrl, config.routerKey, model, config.routerTimeoutMs, messages, started);
    if (result) return result;
  }
  return null;
}

async function ask(prompt: string, systemPrompt = '', { allowFallback = true }: { allowFallback?: boolean } = {}) {
  const started = Date.now();
  const config = resolveAiConfig();
  const routerResult = await askRouter(config, prompt, systemPrompt, allowFallback, started);
  if (routerResult) return routerResult;
  if (!allowFallback) return null;

  try {
    const messages: ChatMessage[] = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'user', content: prompt });

    const res = await fetch(`${config.ollamaBase}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: config.ollamaModel,
        messages,
        stream: false,
        options: { temperature: 0.3 },
      }),
      signal: AbortSignal.timeout(30000),
    });

    if (!res.ok) {
      reportAiFailure('ollama', 'http_error', started, res.status);
      await cancelBodySafely(res);
      return null;
    }

    const body = await res.json() as { message?: { content?: unknown }; prompt_eval_count?: number; eval_count?: number } | null;
    const text = typeof body?.message?.content === 'string' ? body.message.content.trim() : '';
    const usage = (body?.prompt_eval_count || body?.eval_count) ? {
      prompt_tokens: body.prompt_eval_count || 0,
      completion_tokens: body.eval_count || 0,
      total_tokens: (body.prompt_eval_count || 0) + (body.eval_count || 0),
    } : null;
    if (text) return { text, source: `ollama:${config.ollamaModel}`, usage };
    reportAiFailure('ollama', 'empty_response', started);
    return null;
  } catch (error) {
    const e = error as { name?: string } | null | undefined;
    const reason = e?.name === 'TimeoutError'
      ? 'timeout'
      : (e?.name === 'SyntaxError' ? 'response_json_invalid' : 'transport_error');
    reportAiFailure('ollama', reason, started);
    return null;
  }
}

async function isAvailable(): Promise<boolean> {
  const config = resolveAiConfig();
  const wasCached = Boolean(
    cachedWorkingRouterUrl
    && config.routerCandidates.includes(cachedWorkingRouterUrl)
    && (Date.now() - lastRouterProbeAt) < PROBE_TTL_MS,
  );
  const routerUrl = await findWorkingRouterUrl(config);
  if (routerUrl) {
    if (!wasCached) return true;
    try {
      const res = await fetch(`${routerUrl}/models`, {
        headers: { Authorization: `Bearer ${config.routerKey}` },
        signal: AbortSignal.timeout(3000),
      });
      await cancelBodySafely(res);
      if (res.ok) return true;
    } catch {
      // fall through to clear cache and probe Ollama
    }
    resetRouterCache();
  }

  try {
    const res = await fetch(`${config.ollamaBase}/api/tags`, {
      signal: AbortSignal.timeout(3000),
    });
    await cancelBodySafely(res);
    return res.ok;
  } catch {
    return false;
  }
}

function extractStrategyJson(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced && fenced[1]) return fenced[1].trim();
  return trimmed;
}

function isValidStrategyShape(parsed: Record<string, unknown>): parsed is Omit<SynthesizedStrategy, 'source' | 'usage'> {
  const family = typeof parsed.family === 'string' ? parsed.family.trim() : '';
  if (!CANONICAL_FAMILIES.has(family)) return false;
  if (!Array.isArray(parsed.universe) || parsed.universe.length === 0) return false;
  if (!parsed.universe.every((sym) => typeof sym === 'string' && sym.trim().length > 0)) return false;

  const risk = parsed.risk as Record<string, unknown> | null | undefined;
  if (!risk || typeof risk !== 'object' || Array.isArray(risk)) return false;
  if (typeof risk.risk_weight !== 'number' || !Number.isFinite(risk.risk_weight)) return false;
  if (typeof risk.stop_loss_pct !== 'number' || !Number.isFinite(risk.stop_loss_pct)) return false;

  if (typeof parsed.entry_signal !== 'string' || !parsed.entry_signal.trim()) return false;
  if (typeof parsed.exit_signal !== 'string' || !parsed.exit_signal.trim()) return false;
  return true;
}

async function synthesizeStrategyWithAi(options: { family?: string } = {}): Promise<SynthesizedStrategy | null> {
  const started = Date.now();
  if (options.family !== undefined) {
    if (typeof options.family !== 'string' || !CANONICAL_FAMILIES.has(options.family)) {
      reportAiFailure('strategy', 'invalid_family', started);
      return null;
    }
  }

  const systemPrompt = 'You are Sovereign autonomous quantitative strategy synthesizer. You design production-ready, non-overfit quantitative trading strategies following the Sovereign Strategy Taxonomy. All strategies must be declarative YAML, multi-asset, strictly causal (zero lookahead), and satisfy risk bounds: Sharpe >= 1.50, DD <= 20%, trades > 200.';

  const familyRequirement = options.family
    ? `1. Family: STRICTLY USE '${options.family}' (mandatory constraint).`
    : `1. Family: Pick one of [momentum, mean_reversion, breakout, volatility, microstructure, event_drift, stat_arb, trend_following, ml_alpha, prediction].`;

  const userPrompt = `Synthesize a strategy hypothesis and declarative quantitative specification.
Constraint Checklist:
${familyRequirement}
2. Universe: Dynamic multi-asset selection (no hardcoded single symbol, 2-5 liquid assets from SPY, QQQ, AAPL, MSFT, NVDA, BTCUSDT, ETHUSDT).
3. Indicators: Combine at least 2 distinct indicator families (e.g. Trend + Volatility, or Microstructure + Momentum).
4. Signals: Define explicit causal entry signal (Present: t <= T) and exit barrier rules (Future: t > T).
5. Sizing & Risk: Sizing risk_weight in [0.01, 0.25], stop_loss_pct <= 0.05, max_holding_days in [1, 30].

Output Format: Return strictly a single raw JSON object without markdown fences, matching:
{
  "hypothesis": "Theoretical or empirical market edge thesis (2-3 sentences)",
  "family": "one of the canonical families",
  "archetype": "descriptive_snake_case_archetype",
  "timeframe": "1h",
  "universe": ["SPY", "QQQ"],
  "model": "cnn_window_v0",
  "indicators": { "rsi": true, "bollinger": true, "atr": true, "vwap": true },
  "indicator_periods": { "rsi": 14, "atr": 14, "bollinger": 20 },
  "risk": { "risk_weight": 0.10, "stop_loss_pct": 0.03, "take_profit_pct": 0.06, "max_holding_days": 5, "signal_threshold": 0.60 },
  "entry_signal": "causal entry trigger condition",
  "exit_signal": "exit barrier or timeout condition"
}`;

  const response = await ask(userPrompt, systemPrompt, { allowFallback: false });
  if (!response?.text) return null;

  if (response.usage) {
    const u = response.usage as AiUsage;
    const pTokens = u.prompt_tokens ?? u.input_tokens ?? 0;
    const cTokens = u.completion_tokens ?? u.output_tokens ?? 0;
    const tTokens = u.total_tokens ?? (pTokens + cTokens);
    console.error(`[AI-TOKENS] model=${response.source} prompt=${pTokens} completion=${cTokens} total=${tTokens}`);
  }

  try {
    const clean = extractStrategyJson(response.text);
    const parsed = JSON.parse(clean) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !isValidStrategyShape(parsed)) {
      reportAiFailure('strategy', 'strategy_shape_invalid', started);
      return null;
    }

    return {
      ...parsed,
      source: response.source,
      usage: response.usage || null,
    } as SynthesizedStrategy;
  } catch {
    reportAiFailure('strategy', 'strategy_json_invalid', started);
    return null;
  }
}

export { ask, isAvailable, synthesizeStrategyWithAi, ROUTER_MODEL, resolveAiConfig, resetRouterCache };
export type { SynthesizedStrategy };
