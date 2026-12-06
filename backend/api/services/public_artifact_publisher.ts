import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const { STORAGE_DATA_DIR } = require('../../services/runtime/paths.ts') as { STORAGE_DATA_DIR: string };

const ARTIFACTS_DIR = path.join(STORAGE_DATA_DIR, 'artifacts', 'public');
const DELAY_MS = 24 * 60 * 60 * 1000; // 24 Hours
const ARTIFACT_EXPIRY_MS = 48 * 60 * 60 * 1000; // 48 Hours

const ALLOWED_ARTIFACTS = new Set([
  'public_market_summary',
  'public_freshness_status',
  'public_research_summary',
]);

function ensureArtifactDir(): void {
  if (!fs.existsSync(ARTIFACTS_DIR)) {
    fs.mkdirSync(ARTIFACTS_DIR, { recursive: true });
  }
}

function computeChecksum(payload: unknown): string {
  const jsonString = JSON.stringify(payload);
  return crypto.createHash('sha256').update(jsonString).digest('hex');
}

function generatePublicMarketArtifacts(): {
  ok: true;
  generated_at: string;
  artifacts: string[];
} {
  ensureArtifactDir();
  const nowMs = Date.now();
  const delayedAsOf = new Date(nowMs - DELAY_MS).toISOString();

  const marketOverview = {
    total_assets_monitored: 92,
    active_families: ['equities', 'crypto', 'indices', 'commodities', 'fx'],
    regime: 'neutral_observation',
  };
  const marketSummaryPayload = {
    schema_version: 'v1.0.0',
    artifact_type: 'public_market_summary',
    as_of: delayedAsOf,
    delay_hours: 24,
    access_level: 'public_restricted',
    market_overview: marketOverview,
    research_only: true,
    live_authorized: false,
    checksum: computeChecksum(marketOverview),
  };

  const freshness = {
    status: 'delayed_24h',
    cadence: 'daily_snapshot',
    data_boundary: 'artifact_only',
  };
  const freshnessPayload = {
    schema_version: 'v1.0.0',
    artifact_type: 'public_freshness_status',
    as_of: delayedAsOf,
    delay_hours: 24,
    access_level: 'public_restricted',
    freshness,
    research_only: true,
    live_authorized: false,
    checksum: computeChecksum(freshness),
  };

  const research = {
    sample_backtest_models: ['cnn_window_v0', 'lstm_v1'],
    supported_timeframes: ['1d', '4h', '1h', '30m', '15m', '5m'],
    benchmark: 'buy_and_hold_equal_weight',
  };
  const researchPayload = {
    schema_version: 'v1.0.0',
    artifact_type: 'public_research_summary',
    as_of: delayedAsOf,
    delay_hours: 24,
    access_level: 'public_restricted',
    research,
    research_only: true,
    live_authorized: false,
    checksum: computeChecksum(research),
  };

  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'public_market_summary.json'), JSON.stringify(marketSummaryPayload, null, 2), 'utf8');
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'public_freshness_status.json'), JSON.stringify(freshnessPayload, null, 2), 'utf8');
  fs.writeFileSync(path.join(ARTIFACTS_DIR, 'public_research_summary.json'), JSON.stringify(researchPayload, null, 2), 'utf8');

  return {
    ok: true,
    generated_at: new Date().toISOString(),
    artifacts: ['public_market_summary.json', 'public_freshness_status.json', 'public_research_summary.json'],
  };
}

type PublicArtifactReadResult =
  | { ok: true; artifact: Record<string, unknown>; status_code: 200 }
  | { ok: false; error_code: string; error: string; status_code: 503 };

function readPublicArtifact(artifactName: unknown): PublicArtifactReadResult {
  if (!artifactName || typeof artifactName !== 'string' || !ALLOWED_ARTIFACTS.has(artifactName) || !/^[a-zA-Z0-9_-]+$/.test(artifactName)) {
    return {
      ok: false,
      error_code: 'artifact_unavailable',
      error: `Public artifact ${String(artifactName)} is invalid or forbidden.`,
      status_code: 503,
    };
  }

  const filePath = path.join(ARTIFACTS_DIR, `${artifactName}.json`);

  if (!fs.existsSync(filePath)) {
    generatePublicMarketArtifacts();
  }

  if (!fs.existsSync(filePath)) {
    return {
      ok: false,
      error_code: 'artifact_unavailable',
      error: `Public artifact ${artifactName} is unavailable.`,
      status_code: 503,
    };
  }

  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const data = JSON.parse(raw) as Record<string, unknown>;

    const fileStat = fs.statSync(filePath);
    const ageMs = Date.now() - fileStat.mtimeMs;

    if (ageMs > ARTIFACT_EXPIRY_MS) {
      return {
        ok: false,
        error_code: 'artifact_expired',
        error: `Public artifact ${artifactName} has expired (> 48h old).`,
        status_code: 503,
      };
    }

    return {
      ok: true,
      artifact: data,
      status_code: 200,
    };
  } catch {
    return {
      ok: false,
      error_code: 'artifact_corrupt',
      error: `Public artifact ${artifactName} is unreadable.`,
      status_code: 503,
    };
  }
}

export {
  generatePublicMarketArtifacts,
  readPublicArtifact,
  ALLOWED_ARTIFACTS,
  ARTIFACTS_DIR,
  DELAY_MS,
};
