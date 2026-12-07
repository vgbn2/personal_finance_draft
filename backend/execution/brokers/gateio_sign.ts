
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const crypto = require('crypto');

function sha512Hex(value: unknown): string {
  return crypto.createHash('sha512').update(String(value || ''), 'utf8').digest('hex');
}

function signGateIoRequest(
  method: string,
  requestPath: string,
  query?: string | null,
  body?: string | null,
  timestamp?: string | number,
  secret?: string | null,
): string {
  const canonical = [
    String(method).toUpperCase(),
    requestPath,
    query || '',
    sha512Hex(body || ''),
    String(timestamp),
  ].join('\n');
  return crypto.createHmac('sha512', secret || '').update(canonical, 'utf8').digest('hex');
}

export { signGateIoRequest, sha512Hex };
