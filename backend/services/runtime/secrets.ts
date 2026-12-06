'use strict';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const { REPO_ROOT } = require('./paths.ts') as { REPO_ROOT: string };
const { ENV_PATH } = require('./env.ts') as { ENV_PATH: string };
const { parseEnvLine, serializeEnvValue, redactValue } = require('../../execution/brokers/common.ts') as {
  parseEnvLine: (line: string) => { key: string; value: string } | null;
  serializeEnvValue: (val: unknown) => string;
  redactValue: (val: string) => string;
};

const DEFAULT_TEMPLATE_PATH = path.join(REPO_ROOT, '.env.example');

export type SecretRule = 'port' | 'boolean' | 'url' | 'number';

export interface EnvSchema {
  allowedKeys: Set<string>;
  rules: Map<string, SecretRule>;
}

export type SecretValidationResult = { ok: true } | { ok: false; error: string };

/**
 * Load and parse the schema of allowed keys and rules from .env.example
 */
function loadEnvSchema(templatePath: string = DEFAULT_TEMPLATE_PATH): EnvSchema {
  if (!fs.existsSync(templatePath)) {
    throw new Error(`Template file not found at: ${templatePath}`);
  }

  const content = fs.readFileSync(templatePath, 'utf8');
  const allowedKeys = new Set<string>();
  const rules = new Map<string, SecretRule>();

  for (const line of content.split(/\r?\n/)) {
    const match = line.match(/^\s*#?\s*([A-Z0-9_]+)=/);
    if (!match || !match[1]) continue;
    const key = match[1];
    allowedKeys.add(key);

    if (key.includes('PORT')) {
      rules.set(key, 'port');
    } else if (
      key.includes('_DISABLE_') ||
      key.includes('_ENABLE_') ||
      key.endsWith('_ENABLED') ||
      key === 'SOVEREIGN_DISABLE_MT5_AUTO_PATH'
    ) {
      rules.set(key, 'boolean');
    } else if (
      key.endsWith('_URL') ||
      key.endsWith('_BASE_URL') ||
      key === 'SOVEREIGN_SUPABASE_URL'
    ) {
      rules.set(key, 'url');
    } else if (
      key.endsWith('_TIMEOUT_MS') ||
      key.endsWith('_INTERVAL_SECS') ||
      key.endsWith('_RETENTION_DAYS') ||
      key.endsWith('_MAX_ARCHIVE_BYTES') ||
      key.endsWith('_MAX_ROWS_PER_TOKEN') ||
      key.endsWith('_MAX_TOKENS') ||
      key.endsWith('_MAX_COUNT') ||
      key.endsWith('_TRADE_PAGE_CAP') ||
      key.endsWith('_MIN_FREE_GB') ||
      key.endsWith('_MIN_FREE_PERCENT') ||
      key.endsWith('_MAX_AGE_MIN') ||
      key.endsWith('_MAX_BODY_BYTES')
    ) {
      rules.set(key, 'number');
    }
  }

  return { allowedKeys, rules };
}

/**
 * Validate a single key-value pair against the schema
 */
function validateSecretKey(key: string, value: unknown, schema: EnvSchema): SecretValidationResult {
  if (!schema.allowedKeys.has(key)) {
    return {
      ok: false,
      error: `Key '${key}' is not defined in .env.example template`,
    };
  }

  const rule = schema.rules.get(key);
  const strVal = String(value ?? '').trim();

  if (strVal === '') {
    return { ok: true };
  }

  if (strVal.includes('\0')) {
    return {
      ok: false,
      error: `Key '${key}' contains forbidden null byte character`,
    };
  }

  if (rule === 'port') {
    if (!/^\d+$/.test(strVal)) {
      return {
        ok: false,
        error: `Key '${key}' must be a valid port number (1-65535), received: '${strVal}'`,
      };
    }
    const portNum = Number(strVal);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return {
        ok: false,
        error: `Key '${key}' must be a valid port number (1-65535), received: '${strVal}'`,
      };
    }
  } else if (rule === 'boolean') {
    const lower = strVal.toLowerCase();
    if (!['true', 'false', '1', '0'].includes(lower)) {
      return {
        ok: false,
        error: `Key '${key}' must be a boolean flag ('true', 'false', '1', '0'), received: '${strVal}'`,
      };
    }
  } else if (rule === 'url') {
    try {
      const parsed = new URL(strVal);
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) {
        return {
          ok: false,
          error: `Key '${key}' must have a valid protocol (http, https, ws, wss), received: '${strVal}'`,
        };
      }
    } catch {
      return {
        ok: false,
        error: `Key '${key}' must be a valid URL, received: '${strVal}'`,
      };
    }
  } else if (rule === 'number') {
    const num = Number(strVal);
    if (Number.isNaN(num) || num < 0) {
      return {
        ok: false,
        error: `Key '${key}' must be a non-negative number, received: '${strVal}'`,
      };
    }
  }

  return { ok: true };
}

/**
 * Validate an entire batch of secrets atomically
 */
function validateSecretsBatch(entries: Array<[string, unknown]>, schema: EnvSchema): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  for (const [key, val] of entries) {
    const res = validateSecretKey(key, val, schema);
    if (!res.ok) {
      errors.push(res.error);
    }
  }
  return {
    ok: errors.length === 0,
    errors,
  };
}

/**
 * Parse batch input from JSON or .env text format
 */
function parseBatchInput(rawText: unknown): Array<[string, unknown]> {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .map((item): [string, unknown] | null => {
            if (Array.isArray(item) && item[0]) return [String(item[0]), item[1]];
            if (item && typeof item === 'object') {
              const obj = item as Record<string, unknown>;
              const k = obj.key || obj.name;
              if (k) return [String(k), obj.value];
            }
            return null;
          })
          .filter((item): item is [string, unknown] => item !== null && Boolean(item[0]));
      } else if (parsed && typeof parsed === 'object') {
        return Object.entries(parsed as Record<string, unknown>);
      }
    } catch {
      // Not JSON, fall back to dotenv parsing
    }
  }

  const entries: Array<[string, unknown]> = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const parsed = parseEnvLine(line);
    if (parsed) {
      entries.push([parsed.key, parsed.value]);
    }
  }
  return entries;
}

/**
 * Read secrets from target file and return key-value pairs (with redacted values)
 */
function listSecrets(envPath: string = ENV_PATH): Array<{ key: string; value: string; set: boolean }> {
  if (!fs.existsSync(envPath)) {
    return [];
  }

  const content = fs.readFileSync(envPath, 'utf8');
  const items: Array<{ key: string; value: string; set: boolean }> = [];
  for (const line of content.split(/\r?\n/)) {
    const parsed = parseEnvLine(line);
    if (parsed) {
      items.push({
        key: parsed.key,
        value: redactValue(parsed.value),
        set: parsed.value.trim().length > 0,
      });
    }
  }
  return items;
}

/**
 * Atomically write secrets to target file with POSIX 0600 permissions
 */
function writeSecrets(
  entries: Array<[string, unknown]>,
  envPath: string = ENV_PATH,
): { ok: true; env_path: string; updated: string[]; added: string[]; mode: string } {
  const wanted = new Map(entries.map(([k, v]) => [k, String(v ?? '')]));
  const existingLines = fs.existsSync(envPath)
    ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/)
    : [];

  const seen = new Set<string>();
  const rewritten = existingLines.map((line) => {
    const parsed = parseEnvLine(line);
    if (!parsed || !wanted.has(parsed.key)) return line;
    seen.add(parsed.key);
    return `${parsed.key}=${serializeEnvValue(wanted.get(parsed.key))}`;
  });

  const additions: string[] = [];
  for (const [key, value] of wanted.entries()) {
    if (seen.has(key)) continue;
    additions.push(`${key}=${serializeEnvValue(value)}`);
  }

  const output = rewritten.slice();
  if (additions.length) {
    if (output.length && output[output.length - 1] !== '') output.push('');
    output.push(...additions);
  }
  if (!output.length) output.push('');

  const targetDir = path.dirname(envPath);
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });

  const tempPath = `${envPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tempPath, `${output.join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(tempPath, 0o600);
  fs.renameSync(tempPath, envPath);
  fs.chmodSync(envPath, 0o600);

  for (const [key, value] of wanted.entries()) {
    process.env[key] = String(value);
  }

  return {
    ok: true,
    env_path: envPath,
    updated: [...seen],
    added: additions.map((line) => line.split('=')[0] ?? ''),
    mode: '0600',
  };
}

const VAULT_MAGIC = Buffer.from('SOVV\x01', 'binary');
const VAULT_SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };

function deriveVaultKeyAsync(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, 32, VAULT_SCRYPT_PARAMS, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

async function encryptSecretsVault(
  plaintext: string,
  password: string,
  vaultPath: string,
): Promise<{ ok: true; vault_path: string; bytes: number }> {
  if (typeof password !== 'string' || password.length < 8) {
    throw new Error('ERR_VAULT_WEAK_PASSWORD: Vault password must be at least 8 characters');
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await deriveVaultKeyAsync(password, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(VAULT_MAGIC);
  const encrypted = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const payload = Buffer.concat([VAULT_MAGIC, salt, iv, tag, encrypted]);

  fs.mkdirSync(path.dirname(vaultPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${vaultPath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, payload, { mode: 0o600 });
  fs.chmodSync(tmpPath, 0o600);
  fs.renameSync(tmpPath, vaultPath);
  fs.chmodSync(vaultPath, 0o600);
  return { ok: true, vault_path: vaultPath, bytes: payload.length };
}

async function decryptSecretsVault(password: string, vaultPath: string): Promise<string> {
  const buf = fs.readFileSync(vaultPath);
  if (buf.length < 49 || !buf.subarray(0, 5).equals(VAULT_MAGIC)) {
    throw new Error('ERR_INVALID_VAULT_HEADER');
  }
  const salt = buf.subarray(5, 21);
  const iv = buf.subarray(21, 33);
  const tag = buf.subarray(33, 49);
  const ciphertext = buf.subarray(49);
  const key = await deriveVaultKeyAsync(password, salt);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(VAULT_MAGIC);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

export { DEFAULT_TEMPLATE_PATH, loadEnvSchema, validateSecretKey, validateSecretsBatch, parseBatchInput, listSecrets, writeSecrets, encryptSecretsVault, decryptSecretsVault };
