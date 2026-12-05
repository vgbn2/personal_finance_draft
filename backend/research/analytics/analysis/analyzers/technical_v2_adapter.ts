'use strict';

import type { ValidationResult } from '../../../../../shared/contracts/analysis/validation.ts';
import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);


const { validateFactorResult, isTimestamp } = require('../../../../../shared/contracts/analysis/index.ts') as {
  validateFactorResult: (input: unknown) => ValidationResult;
  isTimestamp: (value: unknown) => value is string;
};

interface TimeframeDetailInput {
  bias?: unknown;
  bars?: unknown;
  last_bar_at?: unknown;
  valid_until?: unknown;
}

interface TechnicalV2RowInput {
  complete?: unknown;
  bias?: unknown;
  score?: unknown;
  confidence?: unknown;
  data_as_of?: unknown;
  valid_until?: unknown;
  timeframe_details?: unknown;
  tfs?: unknown;
  symbol?: unknown;
  aligned?: unknown;
  confidence_kind?: unknown;
}

interface RejectionResult {
  ok: false;
  error: {
    code: string;
    message: string;
    [key: string]: unknown;
  };
}

function rejection(code: string, message: string, details: Record<string, unknown> = {}): RejectionResult {
  return { ok: false, error: { code, message, ...details } };
}

function adaptTechnicalV2Row(row: TechnicalV2RowInput | null | undefined, { now = Date.now() }: { now?: number } = {}) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return rejection('invalid_v2_row', 'schema-v2 technical row must be an object');
  }
  if (row.complete !== true) {
    return rejection('incomplete_v2_row', 'schema-v2 technical row is not marked complete');
  }
  if (typeof row.bias !== 'string' || !['long', 'short', 'neutral'].includes(row.bias)) {
    return rejection('invalid_direction', 'schema-v2 bias must be long, short, or neutral');
  }
  if (typeof row.score !== 'number' || !Number.isFinite(row.score) || row.score < -1 || row.score > 1) {
    return rejection('invalid_score', 'schema-v2 score must be a finite number from -1 to 1');
  }
  if (typeof row.confidence !== 'number' || !Number.isFinite(row.confidence) || row.confidence < 0 || row.confidence > 1) {
    return rejection('invalid_strength', 'schema-v2 confidence must be a finite number from 0 to 1');
  }
  if (!isTimestamp(row.data_as_of) || !isTimestamp(row.valid_until)) {
    return rejection('invalid_timing', 'schema-v2 row requires valid data_as_of and valid_until timestamps');
  }
  if (Date.parse(row.valid_until) < now) {
    return rejection('stale_v2_row', 'schema-v2 technical row has expired', { valid_until: row.valid_until });
  }

  const details = row.timeframe_details as Record<string, TimeframeDetailInput | undefined> | null | undefined;
  const tfs = row.tfs as Record<string, unknown> | null | undefined;
  const timeframes = tfs && typeof tfs === 'object' && !Array.isArray(tfs)
    ? Object.keys(tfs)
    : [];
  if (!details || typeof details !== 'object' || Array.isArray(details) || timeframes.length === 0) {
    return rejection('incomplete_timeframes', 'schema-v2 row requires timeframe direction and timing details');
  }

  const evidenceIds: string[] = [];
  for (const timeframe of timeframes) {
    const direction = tfs?.[timeframe];
    const detail = details[timeframe];
    if (typeof direction !== 'string' || !['long', 'short', 'neutral'].includes(direction)
      || !detail || detail.bias !== direction
      || typeof detail.bars !== 'number' || !Number.isInteger(detail.bars) || detail.bars < 20
      || !isTimestamp(detail.last_bar_at) || !isTimestamp(detail.valid_until)
      || Date.parse(detail.valid_until) < now) {
      return rejection('incomplete_timeframe', `schema-v2 timeframe ${timeframe} is incomplete or stale`, { timeframe });
    }
    evidenceIds.push(`technical-v2:${typeof row.symbol === 'string' && row.symbol ? row.symbol : 'unknown'}:${timeframe}:${detail.last_bar_at}`);
  }

  const factorResult = {
    domain: 'technical',
    score: row.score,
    strength: row.confidence,
    coverage: evidenceIds.length / timeframes.length,
    quality: 'verified',
    data_as_of: row.data_as_of,
    valid_until: row.valid_until,
    evidence_ids: evidenceIds,
    drivers: [
      `schema-v2 direction=${row.bias}`,
      `schema-v2 aligned=${row.aligned === true}`,
      `schema-v2 timeframes=${timeframes.join(',')}`,
    ],
  };
  const validation = validateFactorResult(factorResult);
  if (!validation.ok) {
    return rejection('invalid_factor_result', 'adapted technical factor failed schema-v3 validation', {
      validation_errors: validation.errors,
    });
  }

  return {
    ok: true as const,
    direction: row.bias,
    factor_result: factorResult,
    source: {
      schema_version: 2,
      symbol: typeof row.symbol === 'string' && row.symbol ? row.symbol : null,
      confidence_kind: typeof row.confidence_kind === 'string' && row.confidence_kind ? row.confidence_kind : null,
    },
  };
}

export { adaptTechnicalV2Row };
