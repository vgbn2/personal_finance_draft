const NETWORK_CODES = new Set([
  'EACCES',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETUNREACH',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'ENOTFOUND',
]);

interface ErrorLike {
  message?: unknown;
  code?: unknown;
  cause?: unknown;
}

function flattenErrorMessages(error: unknown): string {
  const messages: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && depth < 3; depth += 1) {
    const e = current as ErrorLike;
    if (typeof e.message === 'string' && e.message.trim()) {
      messages.push(e.message.trim());
    }
    current = e.cause || null;
  }
  return messages.join(' | ');
}

function flattenErrorCodes(error: unknown): string[] {
  const codes: string[] = [];
  let current: unknown = error;
  for (let depth = 0; current && depth < 3; depth += 1) {
    const e = current as ErrorLike;
    if (typeof e.code === 'string' && e.code.trim()) {
      codes.push(e.code.trim().toUpperCase());
    }
    current = e.cause || null;
  }
  return codes;
}

function isLikelySupabaseNetworkError(error: unknown): boolean {
  if (!error) return false;
  const codes = flattenErrorCodes(error);
  if (codes.some((code) => NETWORK_CODES.has(code))) return true;

  const message = flattenErrorMessages(error).toLowerCase();
  return (
    message.includes('fetch failed') ||
    message.includes('network') ||
    message.includes('getaddrinfo') ||
    message.includes('request failed')
  );
}

function classifySupabaseError(error: unknown, action = 'reach Supabase'): string {
  if (isLikelySupabaseNetworkError(error)) {
    return `Unable to ${action}. Check network access, the Supabase URL, and the publishable key.`;
  }
  const e = error as ErrorLike | null | undefined;
  const message = e && typeof e.message === 'string' && e.message.trim()
    ? e.message.trim()
    : 'Unknown Supabase error';
  return message;
}

module.exports = {
  classifySupabaseError,
  isLikelySupabaseNetworkError,
};
