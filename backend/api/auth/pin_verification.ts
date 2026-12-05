import crypto from 'node:crypto';

const PIN_SALT = 'sovereign-trade-pin-v1';

export function hashPin(pin: unknown): string {
  return crypto.scryptSync(String(pin), PIN_SALT, 32).toString('hex');
}

export function verifyPin(candidate: unknown, expected: string): boolean {
  if (!expected) return false;

  const hashA = Buffer.from(hashPin(candidate));
  const hashB = /^[0-9a-f]{64}$/.test(expected)
    ? Buffer.from(expected)
    : Buffer.from(hashPin(expected));

  return crypto.timingSafeEqual(hashA, hashB);
}
