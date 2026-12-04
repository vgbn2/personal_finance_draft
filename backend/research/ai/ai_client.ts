
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const http = require('node:http') as typeof import('node:http');

const ROUTER_CANDIDATES = [
  process.env.SOVEREIGN_ROUTER_URL,
  'http://192.168.4.103:20128/v1',
  'http://100.120.66.1:20128/v1',
].filter((u): u is string => Boolean(u));

const ROUTER_KEY = process.env.SOVEREIGN_ROUTER_KEY || '';
const ROUTER_MODEL = process.env.SOVEREIGN_ROUTER_MODEL || 'ag/gemini-3.8-flash';
const ROUTER_FALLBACK_MODELS = String(process.env.SOVEREIGN_ROUTER_FALLBACK_MODELS || '')
  .split(',')
  .map((model) => model.trim())
  .filter((model) => Boolean(model) && model !== ROUTER_MODEL);

const OLLAMA_BASE = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'qwen-sovereign';

let cachedWorkingRouterUrl: string | null = null;
let lastRouterProbeAt = 0;
const PROBE_TTL_MS = 60000;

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

function postJson(urlStr: string, body: unknown): Promise<{ status: number | undefined; body: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const url = new URL(urlStr);
    const req = http.request({
      hostname: url.hostname,
      port: url.port || 80,
      path: url.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    req.setTimeout(30000, () => { req.destroy(new Error('timeout')); });
    req.write(payload);
    req.end();
  });
}

async function findWorkingRouterUrl(): Promise<string | null> {
  if (!ROUTER_KEY) return null;
  const now = Date.now();
  if (cachedWorkingRouterUrl && (now - lastRouterProbeAt) < PROBE_TTL_MS) {
    return cachedWorkingRouterUrl;
  }

  for (const url of ROUTER_CANDIDATES) {
    try {
      const res = await fetch(`${url}/models`, {
        headers: { Authorization: `Bearer ${ROUTER_KEY}` },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) {
        cachedWorkingRouterUrl = url;
        lastRouterProbeAt = now;
        return url;
      }
    } catch {
      // try next candidate
    }
  }

  return cachedWorkingRouterUrl || null;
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
  model: string,
  messages: ChatMessage[],
  started: number,
): Promise<{ text: string; source: string; usage: AiUsage | null } | null> {
  try {
    const res = await fetch(`${routerUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${ROUTER_KEY}`,
      },
      body: JSON.stringify({
        model,
        messages,
        stream: false,
        temperature: 0.7,
      }),
      signal: AbortSignal.timeout(Number(process.env.SOVEREIGN_ROUTER_TIMEOUT_MS) || 45000),
    });

    if (!res.ok) {
      reportAiFailure('router', 'http_error', started, res.status);
      await res.body?.cancel();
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

async function askRouter(prompt: string, systemPrompt: string, allowFallback: boolean, started: number) {
  if (!ROUTER_KEY) {
    reportAiFailure('router', 'missing_key', started);
    return null;
  }
  const routerUrl = await findWorkingRouterUrl();
  if (!routerUrl) {
    reportAiFailure('router', 'unavailable', started);
    return null;
  }
  const messages: ChatMessage[] = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  messages.push({ role: 'user', content: prompt });
  const models = allowFallback ? [ROUTER_MODEL, ...ROUTER_FALLBACK_MODELS] : [ROUTER_MODEL];
  for (const model of models) {
    const result = await requestRouterChat(routerUrl, model, messages, started);
    if (result) return result;
  }
  return null;
}

async function ask(prompt: string, systemPrompt = '', { allowFallback = true }: { allowFallback?: boolean } = {}) {
  const started = Date.now();
  const routerResult = await askRouter(prompt, systemPrompt, allowFallback, started);
  if (routerResult) return routerResult;
  if (!allowFallback) return null;

  try {
    const messages: ChatMessage[] = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'user', content: prompt });

    const res = await postJson(`${OLLAMA_BASE}/api/chat`, {
      model: OLLAMA_MODEL,
      messages,
      stream: false,
      options: { temperature: 0.3 },
    });

    if (res.status === 200) {
      const body = res.body as { message?: { content?: string }; prompt_eval_count?: number; eval_count?: number } | null;
      const text = body?.message?.content;
      const usage = (body?.prompt_eval_count || body?.eval_count) ? {
        prompt_tokens: body.prompt_eval_count || 0,
        completion_tokens: body.eval_count || 0,
        total_tokens: (body.prompt_eval_count || 0) + (body.eval_count || 0),
      } : null;
      if (text) return { text, source: `ollama:${OLLAMA_MODEL}`, usage };
    }
  } catch {
    // offline
  }

  return null;
}

async function isAvailable(): Promise<boolean> {
  const routerUrl = await findWorkingRouterUrl();
  if (routerUrl) {
    try {
      const res = await fetch(`${routerUrl}/models`, {
        headers: { Authorization: `Bearer ${ROUTER_KEY}` },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) return true;
    } catch { /* ignore */ }
  }

  try {
    const res = await postJson(`${OLLAMA_BASE}/api/chat`, {
      model: OLLAMA_MODEL,
      messages: [{ role: 'user', content: 'ping' }],
      stream: false,
      options: { num_predict: 1 },
    });
    return res.status === 200;
  } catch {
    return false;
  }
}

async function synthesizeStrategyWithAi(options: { family?: string } = {}) {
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

  const started = Date.now();
  const response = await ask(userPrompt, systemPrompt, { allowFallback: false });
  if (!response?.text) return null;

  if (response.usage) {
    const u = response.usage as AiUsage;
    const pTokens = u.prompt_tokens ?? u.input_tokens ?? 0;
    const cTokens = u.completion_tokens ?? u.output_tokens ?? 0;
    const tTokens = u.total_tokens ?? (pTokens + cTokens);
    console.log(`[AI-TOKENS] model=${response.source} prompt=${pTokens} completion=${cTokens} total=${tTokens}`);
  }

  try {
    let clean = response.text.trim();
    const jsonMatch = clean.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
    if (jsonMatch && jsonMatch[1]) clean = jsonMatch[1].trim();
    const parsed = JSON.parse(clean) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      reportAiFailure('strategy', 'strategy_shape_invalid', started);
      return null;
    }

    return {
      ...parsed,
      source: response.source,
      usage: response.usage || null,
    };
  } catch {
    reportAiFailure('strategy', 'strategy_json_invalid', started);
    return null;
  }
}

export { ask, isAvailable, synthesizeStrategyWithAi, ROUTER_MODEL };
