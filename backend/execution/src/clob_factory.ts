import * as crypto from 'node:crypto';
import { assertValidPrivateKey } from './polymarket/index.ts';
import { createRequire as __createRequire } from "node:module";
const require = __createRequire(import.meta.url);

const { resolvePolymarketClientSettings } = require('../brokers/polymarket_env.ts');

export interface ClobClientOptions {
  withCreds?:      boolean;
  host?:           string;
  privateKey?:     string;
  creds?:          { key: string; secret: string; passphrase: string } | null;
  /** 0 = EOA, 1 = POLY_PROXY, 2 = POLY_GNOSIS_SAFE, 3 = POLY_1271. */
  signatureType?:  number;
  /** Deposit/proxy wallet that actually holds collateral and owns orders. */
  funderAddress?:  string;
}

function resolveAccountIdentity(opts: ClobClientOptions): { signatureType?: number; funderAddress?: string } {
  const settings = resolvePolymarketClientSettings(process.env, opts);
  const funderAddress = opts.funderAddress ?? settings.funderAddress;
  const signatureType = opts.signatureType ?? settings.signatureType;
  return { ...(signatureType !== undefined ? { signatureType } : {}), ...(funderAddress ? { funderAddress } : {}) };
}

export async function createClobClient(opts: ClobClientOptions = {}): Promise<any> {
  // CLOB V2 (live since 2026-04-28): the legacy @polymarket/clob-client line can no
  // longer place orders ("invalid order version"); @polymarket/clob-client-v2 is required.
  const { ClobClient } = await import('@polymarket/clob-client-v2');
  const settings = resolvePolymarketClientSettings(process.env, opts);
  const host = settings.host;
  const pk   = settings.privateKey;

  // retryOnError: single quick retry on transient transport errors — this host's
  // egress to Cloudflare/CLOB flaps with connect EACCES on a seconds timescale.
  if (!pk) return new ClobClient({ host, chain: 137, retryOnError: true });
  assertValidPrivateKey(pk);

  const { Wallet } = await import('ethers');
  const signer = new Wallet(pk);
  const creds  = opts.withCreds
    ? (opts.creds ?? settings.creds ?? undefined)
    : undefined;

  const { signatureType, funderAddress } = resolveAccountIdentity(opts);
  return new ClobClient({ host, chain: 137, signer: signer as any, creds: creds as any, signatureType: signatureType as any, ...(funderAddress ? { funderAddress } : {}), retryOnError: true });
}

/**
 * The address that owns orders/trades/collateral for the active account:
 * funder/deposit wallet if configured, otherwise the signing EOA.
 */
export async function resolveOwnerAddress(privateKey: string, funderAddress?: string): Promise<string> {
  const funder = funderAddress ?? resolvePolymarketClientSettings(process.env).funderAddress;
  if (funder) return funder;
  assertValidPrivateKey(privateKey);
  const { Wallet } = await import('ethers');
  return new Wallet(privateKey).address;
}

// ─── Authenticated GET for Polymarket account-data requests ───────────────────
//
// The SDK hardcodes POLY_ADDRESS = signer.getAddress() (the EOA) in every L2
// request. For deposit-wallet / POLY_1271 users the funded account is the
// funderAddress, so the request needs the funderAddress in query params, but
// the L2 auth header still must be signed by the signer EOA.
//
// Fix: build L2 headers manually with POLY_ADDRESS = signer EOA, then use
// axios (already installed by the SDK) so the transport matches the SDK exactly.

function buildHmacSignature(secret: string, ts: number, method: string, path: string): string {
  const message = `${ts}GET${path}`;
  const key = Buffer.from(secret, 'base64');
  const sig = crypto.createHmac('sha256', key).update(message).digest('base64');
  return sig.replace(/\+/g, '-').replace(/\//g, '_');
}

function buildL2Headers(address: string, creds: { key: string; secret: string; passphrase: string }, requestPath: string): Record<string, string> {
  const ts  = Math.floor(Date.now() / 1000);
  const sig = buildHmacSignature(creds.secret, ts, 'GET', requestPath);
  return {
    'POLY_ADDRESS':    address,
    'POLY_SIGNATURE':  sig,
    'POLY_TIMESTAMP':  `${ts}`,
    'POLY_API_KEY':    creds.key,
    'POLY_PASSPHRASE': creds.passphrase,
    'User-Agent':      '@polymarket/clob-client',
    'Accept':          '*/*',
  };
}

/**
 * Authenticated GET via axios (same transport as the SDK),
 * but with POLY_ADDRESS = funderAddress (deposit wallet) instead of the signer EOA.
 */
export async function polymarketGet(path: string, queryParams: Record<string, string> = {}, opts: {
  privateKey?: string;
  creds?: { key: string; secret: string; passphrase: string };
  funderAddress?: string;
  signatureType?: number;
  host?: string;
} = {}): Promise<any> {
  const settings = resolvePolymarketClientSettings(process.env, opts);
  const host  = settings.host;
  const creds = opts.creds ?? settings.creds ?? {
    key: '',
    secret: '',
    passphrase: '',
  };

  const { signatureType, funderAddress } = resolveAccountIdentity(opts);

  const pk = opts.privateKey ?? settings.privateKey ?? '';
  assertValidPrivateKey(pk);
  const { Wallet } = await import('ethers');
  const signerAddress = new Wallet(pk).address;

  // Use the same axios the SDK installs — identical transport/SSL behaviour.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const axios = require('axios') as any;
  const url   = `${host}${path}`;
  const headers = buildL2Headers(signerAddress, creds as { key: string; secret: string; passphrase: string }, path);
  const params = signatureType === undefined
    ? queryParams
    : { ...queryParams, signature_type: String(signatureType) };

  const resp = await axios.get(url, { headers, params });
  return resp.data;
}
