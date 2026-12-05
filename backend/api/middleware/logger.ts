import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * What is it?
 *   HTTP request logging middleware for the Sovereign API server.
 * What does it do?
 *   Records request start time and emits method, URL, status code, and elapsed duration on response finish.
 * Why is it needed?
 *   Provides structured observability while isolating logger exceptions so they never crash the HTTP event loop.
 */
export function requestLogger(
  req: IncomingMessage,
  res: ServerResponse,
  next?: () => unknown,
): unknown {
  const startedAt = Date.now();

  res.on('finish', () => {
    try {
      const elapsedMs = Date.now() - startedAt;
      const url = req.url || '/';
      const isHealthCheck = url === '/health' || url.startsWith('/health?');
      const isDebug =
        process.env.SOVEREIGN_DEBUG === 'true' ||
        process.env.SOVEREIGN_LOG_HEALTH_CHECKS === 'true';

      if (isHealthCheck && res.statusCode < 400 && !isDebug) {
        return;
      }

      if (res.statusCode >= 400) {
        console.warn(`[web] [ERROR] ${req.method} ${url} -> ${res.statusCode} (${elapsedMs}ms)`);
      } else {
        console.log(`[web] ${req.method} ${url} -> ${res.statusCode} (${elapsedMs}ms)`);
      }
    } catch (err: unknown) {
      console.error('[web] [LOGGER ERROR]', err);
    }
  });

  if (typeof next === 'function') {
    return next();
  }
  return undefined;
}
