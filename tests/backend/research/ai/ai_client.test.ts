const assert = require('node:assert/strict');
const http = require('node:http');
const { afterEach, describe, it } = require('node:test');
const {
  ask,
  isAvailable,
  resetRouterCache,
  resolveAiConfig,
  synthesizeStrategyWithAi,
} = require('../../../../backend/research/ai/ai_client.ts');

function startMockServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Expected TCP address');
      }
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((resClose) => server.close(() => resClose())),
      });
    });
  });
}

describe('ai_client hardening & offline contract', () => {
  const savedEnv = { ...process.env };
  const activeServers: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    resetRouterCache();
    for (const key of Object.keys(process.env)) {
      if (!(key in savedEnv)) delete process.env[key];
    }
    Object.assign(process.env, savedEnv);
    while (activeServers.length > 0) {
      const srv = activeServers.pop();
      if (srv) await srv.close();
    }
  });

  it('fails closed without hardcoded LAN or Tailscale router IPs when env is unset', () => {
    const cfg = resolveAiConfig({});
    assert.deepEqual(cfg.routerCandidates, []);
    assert.equal(cfg.routerKey, '');
    assert.equal(cfg.routerTimeoutMs, 45000);

    const trailingSlashCfg = resolveAiConfig({
      SOVEREIGN_ROUTER_URL: 'http://127.0.0.1:20128/v1///',
      SOVEREIGN_ROUTER_URLS: 'http://127.0.0.1:20128/v1/, http://127.0.0.1:20129/v1/',
      SOVEREIGN_ROUTER_TIMEOUT_MS: '-500',
    });
    assert.deepEqual(trailingSlashCfg.routerCandidates, [
      'http://127.0.0.1:20128/v1',
      'http://127.0.0.1:20129/v1',
    ]);
    assert.equal(trailingSlashCfg.routerTimeoutMs, 45000);
  });

  it('probes configured router, clears dead cache on failure, and falls back to Ollama', async () => {
    let routerOnline = true;
    const routerAuthHeaders: string[] = [];

    const router = await startMockServer((req, res) => {
      routerAuthHeaders.push(String(req.headers.authorization || ''));
      if (!routerOnline) {
        res.statusCode = 503;
        res.end('down');
        return;
      }
      if (req.url === '/v1/models') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [{ id: 'test-model' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          choices: [{ message: { content: '  router reply  ' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    activeServers.push(router);

    const ollamaCalls: string[] = [];
    const ollama = await startMockServer((req, res) => {
      ollamaCalls.push(`${req.method} ${req.url}`);
      if (req.url === '/api/tags') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ models: [{ name: 'qwen-sovereign' }] }));
        return;
      }
      if (req.url === '/api/chat') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          message: { content: '  ollama fallback reply  ' },
          prompt_eval_count: 3,
          eval_count: 4,
        }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    activeServers.push(ollama);

    process.env.SOVEREIGN_ROUTER_URL = `${router.url}/v1/`;
    process.env.SOVEREIGN_ROUTER_KEY = 'test-router-key';
    process.env.SOVEREIGN_ROUTER_MODEL = 'test-model';
    process.env.OLLAMA_BASE_URL = `${ollama.url}/`;
    process.env.SOVEREIGN_ROUTER_TIMEOUT_MS = '-10';

    const first = await ask('hello');
    assert.equal(first?.text, 'router reply');
    assert.equal(first?.source, 'router:test-model');
    assert.ok(routerAuthHeaders.every((h) => h === 'Bearer test-router-key'));
    assert.equal(ollamaCalls.length, 0);

    // Simulate router failure and verify dead router cache clears and falls back to Ollama.
    routerOnline = false;
    resetRouterCache();
    const second = await ask('hello again');
    assert.equal(second?.text, 'ollama fallback reply');
    assert.equal(second?.source, 'ollama:qwen-sovereign');
    assert.ok(ollamaCalls.includes('POST /api/chat'));
  });

  it('isAvailable checks Ollama via GET /api/tags without calling POST /api/chat', async () => {
    const seen: string[] = [];
    const ollama = await startMockServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url === '/api/tags') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ models: [] }));
        return;
      }
      res.statusCode = 500;
      res.end();
    });
    activeServers.push(ollama);

    delete process.env.SOVEREIGN_ROUTER_URL;
    delete process.env.SOVEREIGN_ROUTER_URLS;
    delete process.env.SOVEREIGN_ROUTER_KEY;
    process.env.OLLAMA_BASE_URL = ollama.url;

    const ok = await isAvailable();
    assert.equal(ok, true);
    assert.deepEqual(seen, ['GET /api/tags']);
  });

  it('synthesizeStrategyWithAi validates family & shape, extracts prose-wrapped JSON, and logs tokens to stderr', async () => {
    let replyPayload = '';
    const router = await startMockServer((req, res) => {
      if (req.url === '/v1/models') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ data: [] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          choices: [{ message: { content: replyPayload } }],
          usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
        }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    activeServers.push(router);

    process.env.SOVEREIGN_ROUTER_URL = `${router.url}/v1`;
    process.env.SOVEREIGN_ROUTER_KEY = 'test-router-key';

    const invalidFamily = await synthesizeStrategyWithAi({ family: 'not_a_real_family' });
    assert.equal(invalidFamily, null);

    replyPayload = 'Here is the strategy:\n```json\n{"family":"momentum","universe":["SPY"],"risk":{"risk_weight":0.1,"stop_loss_pct":0.02},"entry_signal":"close > ema20","exit_signal":"close < ema20"}\n```\nDone.';

    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const origLog = console.log;
    const origErr = console.error;
    console.log = (...args: unknown[]) => { stdoutChunks.push(args.map(String).join(' ')); };
    console.error = (...args: unknown[]) => { stderrChunks.push(args.map(String).join(' ')); };

    try {
      const valid = await synthesizeStrategyWithAi({ family: 'momentum' });
      assert.equal(valid?.family, 'momentum');
      assert.equal(stdoutChunks.length, 0, 'stdout must remain clean for JSON/MCP callers');
      assert.ok(stderrChunks.some((line) => line.includes('[AI-TOKENS]')));

      replyPayload = JSON.stringify({ family: 'momentum', universe: [] });
      const badShape = await synthesizeStrategyWithAi({ family: 'momentum' });
      assert.equal(badShape, null);
    } finally {
      console.log = origLog;
      console.error = origErr;
    }
  });
});
