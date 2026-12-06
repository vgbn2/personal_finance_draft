const http = require('node:http');

// Router endpoints to try in order of proximity (LAN, Tailscale, or env override)
const ROUTER_CANDIDATES = [
  process.env.SOVEREIGN_ROUTER_URL,
  'http://192.168.4.103:20128/v1',
  'http://100.120.66.1:20128/v1',
].filter(Boolean);

// 1. Router credential and model configuration resolved exclusively from environment.
// 2. Leaves ROUTER_KEY empty when unset instead of embedding a fallback literal.
// 3. Prevents accidental use or exposure of hardcoded credentials (#111).
const ROUTER_KEY = process.env.SOVEREIGN_ROUTER_KEY || '';
const ROUTER_MODEL = process.env.SOVEREIGN_ROUTER_MODEL || 'ag/gemini-3.8-flash';
const ROUTER_FALLBACK_MODELS = String(process.env.SOVEREIGN_ROUTER_FALLBACK_MODELS || '')
  .split(',')
  .map((model) => model.trim())
  .filter((model) => model && model !== ROUTER_MODEL);

const OLLAMA_BASE = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'qwen-sovereign';

let cachedWorkingRouterUrl = null;
let lastRouterProbeAt = 0;
const PROBE_TTL_MS = 60000;

function postJson(urlStr, body) {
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

async function findWorkingRouterUrl() {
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

function reportAiFailure(stage, reason, started, status) {
  // 1. Safe structured AI failure logger.
  // 2. Emits stage, category, elapsed_ms, and optional HTTP status without payloads or keys.
  // 3. Gives causal diagnostics for 401/429/503/timeout failures without leaking credentials.
  console.error('[AI-FAILURE] ' + JSON.stringify({
    stage,
    reason,
    elapsed_ms: Date.now() - started,
    ...(status === undefined ? {} : { status }),
  }));
}

async function requestRouterChat(routerUrl, model, messages, started) {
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

    const data = await res.json();
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text === 'string' && text.trim()) {
      return { text: text.trim(), source: `router:${model}`, usage: data.usage || null };
    }
    reportAiFailure('router', 'empty_response', started);
    return null;
  } catch (error) {
    const reason = error.name === 'TimeoutError'
      ? 'timeout'
      : (error.name === 'SyntaxError' ? 'response_json_invalid' : 'transport_error');
    reportAiFailure('router', reason, started);
    return null;
  }
}

async function askRouter(prompt, systemPrompt, allowFallback, started) {
  if (!ROUTER_KEY) {
    reportAiFailure('router', 'missing_key', started);
    return null;
  }
  const routerUrl = await findWorkingRouterUrl();
  if (!routerUrl) {
    reportAiFailure('router', 'unavailable', started);
    return null;
  }
  const messages = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  messages.push({ role: 'user', content: prompt });
  const models = allowFallback ? [ROUTER_MODEL, ...ROUTER_FALLBACK_MODELS] : [ROUTER_MODEL];
  for (const model of models) {
    const result = await requestRouterChat(routerUrl, model, messages, started);
    if (result) return result;
  }
  return null;
}

/**
 * Ask the configured model; general callers retain fallback while strategy callers may disable it.
 * Returns { text, source, usage } or null if unavailable.
 */
async function ask(prompt, systemPrompt = '', { allowFallback = true } = {}) {
  const started = Date.now();
  const routerResult = await askRouter(prompt, systemPrompt, allowFallback, started);
  if (routerResult) return routerResult;
  if (!allowFallback) return null;

  // 2. Fall back to local Ollama if configured
  try {
    const messages = [];
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    messages.push({ role: 'user', content: prompt });

    const res = await postJson(`${OLLAMA_BASE}/api/chat`, {
      model: OLLAMA_MODEL,
      messages,
      stream: false,
      options: { temperature: 0.3 },
    });

    if (res.status === 200) {
      const text = res.body?.message?.content;
      const usage = (res.body?.prompt_eval_count || res.body?.eval_count) ? {
        prompt_tokens: res.body.prompt_eval_count || 0,
        completion_tokens: res.body.eval_count || 0,
        total_tokens: (res.body.prompt_eval_count || 0) + (res.body.eval_count || 0),
      } : null;
      if (text) return { text, source: `ollama:${OLLAMA_MODEL}`, usage };
    }
  } catch {
    // offline
  }

  return null;
}

async function isAvailable() {
  const routerUrl = await findWorkingRouterUrl();
  if (routerUrl) {
    try {
      const res = await fetch(`${routerUrl}/models`, {
        headers: { Authorization: `Bearer ${ROUTER_KEY}` },
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) return true;
    } catch {}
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

/**
 * Synthesize a strategy hypothesis and declarative specification using the AI Agent.
 * Adheres to workspace/OVERNIGHT_GOAL.md Prompt Contract.
 */
async function synthesizeStrategyWithAi(options = {}) {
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
    const pTokens = response.usage.prompt_tokens ?? response.usage.input_tokens ?? 0;
    const cTokens = response.usage.completion_tokens ?? response.usage.output_tokens ?? 0;
    const tTokens = response.usage.total_tokens ?? (pTokens + cTokens);
    console.log(`[AI-TOKENS] model=${response.source} prompt=${pTokens} completion=${cTokens} total=${tTokens}`);
  }

  try {
    let clean = response.text.trim();
    const jsonMatch = clean.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
    if (jsonMatch) clean = jsonMatch[1].trim();
    const parsed = JSON.parse(clean);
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

module.exports = {
  ask,
  isAvailable,
  synthesizeStrategyWithAi,
  ROUTER_MODEL,
};
