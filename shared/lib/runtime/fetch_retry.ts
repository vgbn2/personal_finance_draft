const RETRYABLE_CODES = new Set([
  'EACCES',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

export interface RetryOptions {
  attempts?: number;
  baseDelayMs?: number;
  retryOn429?: boolean;
  timeoutMs?: number;
}

function isRetryableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; name?: unknown; cause?: { code?: unknown; name?: unknown } };
  const code = (e.code || (e.cause && e.cause.code) || '') as string;
  if (RETRYABLE_CODES.has(code)) return true;
  if (typeof code === 'string' && code.startsWith('UND_ERR_')) return true;
  if (e.name === 'TimeoutError' || (e.cause && e.cause.name === 'TimeoutError')) return true;
  return false;
}

function isRetryableStatus(status: unknown): boolean {
  return typeof status === 'number' && status >= 500;
}

async function fetchWithRetry(url: string | URL, options: RequestInit = {}, retry: RetryOptions = {}): Promise<Response> {
  const attempts = typeof retry.attempts === 'number' && retry.attempts >= 1
    ? Math.floor(retry.attempts)
    : 3;
  const baseDelayMs = typeof retry.baseDelayMs === 'number' && retry.baseDelayMs >= 0
    ? retry.baseDelayMs
    : 300;
  const retryOn429 = retry.retryOn429 === true;
  const timeoutMs = typeof retry.timeoutMs === 'number' && retry.timeoutMs > 0
    ? retry.timeoutMs
    : null;

  let lastError: unknown = null;
  let lastResponse: Response | undefined;

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }

    try {
      const fetchOpts = (timeoutMs && !options.signal)
        ? { ...options, signal: AbortSignal.timeout(timeoutMs) }
        : options;
      const response = await fetch(url, fetchOpts);

      if (response.status === 429 && retryOn429) {
        if (attempt < attempts - 1) {
          const retryAfterRaw = response.headers && response.headers.get
            ? Number(response.headers.get('retry-after')) * 1000
            : 0;
          const retryAfterMs = Number.isFinite(retryAfterRaw) && retryAfterRaw > 0 ? retryAfterRaw : 0;
          const backoffMs = baseDelayMs * Math.pow(2, attempt);
          const waitMs = Math.max(backoffMs, retryAfterMs);
          if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
          lastResponse = response;
          lastError = null;
          continue;
        }
        return response;
      }

      if (response.status >= 400 && response.status < 500) {
        return response;
      }

      if (isRetryableStatus(response.status)) {
        lastResponse = response;
        lastError = null;
        continue;
      }

      return response;
    } catch (err) {
      if (!isRetryableError(err)) {
        throw err;
      }
      lastError = err;
      lastResponse = undefined;
    }
  }

  if (lastError) throw lastError;
  return lastResponse as Response;
}

async function retryTransient<T>(fn: () => Promise<T>, retry: { attempts?: number; baseDelayMs?: number } = {}): Promise<T> {
  const attempts = typeof retry.attempts === 'number' && retry.attempts >= 1
    ? Math.floor(retry.attempts)
    : 3;
  const baseDelayMs = typeof retry.baseDelayMs === 'number' && retry.baseDelayMs >= 0
    ? retry.baseDelayMs
    : 300;

  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) {
      const delay = baseDelayMs * Math.pow(2, attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }

    try {
      return await fn();
    } catch (err) {
      const e = err as { response?: { status?: number }; name?: string } | null | undefined;
      if (e && e.response && typeof e.response.status === 'number') {
        const status = e.response.status;
        if (isRetryableStatus(status)) {
          lastError = err;
          continue;
        }
        throw err;
      }

      if (isRetryableError(err)) {
        lastError = err;
        continue;
      }

      if (err && (err instanceof AggregateError || e?.name === 'AggregateError')) {
        lastError = err;
        continue;
      }

      throw err;
    }
  }

  throw lastError;
}

module.exports = { fetchWithRetry, retryTransient };
