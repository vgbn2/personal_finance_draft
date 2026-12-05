const SIZING_MODES = Object.freeze([
  'units',
  'notional',
  'risk_budget',
  'contracts',
  'lots',
] as const);

export interface SizingIntent {
  mode?: string;
  value?: unknown;
  stopPrice?: unknown;
  currency?: string;
  [key: string]: unknown;
}

export interface InstrumentContract {
  instrumentId?: string;
  assetClass?: string;
  quantityStep?: unknown;
  contractMultiplier?: unknown;
  unitsPerLot?: unknown;
  maxQuantity?: unknown;
  minQuantity?: unknown;
  minNotional?: unknown;
  quoteCurrency?: string;
  metadataSource?: string;
  observedAt?: string;
}

function finitePositive(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function finiteNonNegative(value: unknown): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function decimalPlaces(value: number): number {
  const text = String(value).toLowerCase();
  if (text.includes('e-')) return Number(text.split('e-')[1]) || 0;
  return text.includes('.') ? (text.split('.')[1]?.length ?? 0) : 0;
}

function roundDownToStep(value: unknown, step: unknown): number {
  const numericValue = finitePositive(value);
  const numericStep = finitePositive(step);
  if (numericValue === null || numericStep === null) return 0;
  const precision = Math.min(12, Math.max(decimalPlaces(numericStep), 0));
  const ratio = Number((numericValue / numericStep).toFixed(10));
  const steps = Math.floor(ratio);
  return Number((steps * numericStep).toFixed(precision));
}

function stableDecimal(value: number, precision = 9): number {
  return Number(Number(value).toFixed(precision));
}

function reject(code: string, reason: string, requestedIntent: SizingIntent | null, details: Record<string, unknown> = {}) {
  return {
    ok: false as const,
    code,
    reason,
    requested_intent: requestedIntent || null,
    ...details,
  };
}

function normalizeSizingIntent({
  intent,
  instrument,
  referencePrice,
  availableNotional,
  portfolioEquity,
  minEquityFraction = 0.007,
  minNotionalFloor = 150.0,
}: {
  intent?: SizingIntent | null;
  instrument?: InstrumentContract | null;
  referencePrice?: unknown;
  availableNotional?: unknown;
  portfolioEquity?: unknown;
  minEquityFraction?: number;
  minNotionalFloor?: number;
}) {
  const requestedIntent = intent && typeof intent === 'object' ? { ...intent } : null;
  const mode = String(requestedIntent?.mode || '').trim().toLowerCase();
  const requestedValue = finitePositive(requestedIntent?.value);
  if (!(SIZING_MODES as readonly string[]).includes(mode)) {
    return reject('unsupported_sizing_mode', `unsupported sizing mode: ${mode || 'missing'}`, requestedIntent);
  }
  if (requestedValue === null) {
    return reject('invalid_sizing_value', 'sizing value must be a positive finite number', requestedIntent);
  }

  const price = finitePositive(referencePrice);
  if (price === null) {
    return reject('invalid_reference_price', 'reference price must be a positive finite number', requestedIntent);
  }

  const quantityStep = finitePositive(instrument?.quantityStep);
  const contractMultiplier = finitePositive(instrument?.contractMultiplier);
  if (quantityStep === null || contractMultiplier === null) {
    return reject(
      'incomplete_instrument_contract',
      'instrument quantity step and contract multiplier are required',
      requestedIntent,
    );
  }

  let exposureMultiplier = contractMultiplier;
  const unitsPerLot = finitePositive(instrument?.unitsPerLot);
  if (mode === 'lots') {
    if (unitsPerLot === null) {
      return reject(
        'missing_units_per_lot',
        'lot sizing requires a positive units-per-lot contract',
        requestedIntent,
      );
    }
    exposureMultiplier *= unitsPerLot;
  } else if (
    unitsPerLot !== null
    && (instrument?.assetClass === 'fx' || instrument?.assetClass === 'commodities' || String(instrument?.instrumentId).match(/^[A-Z]{6}$/))
  ) {
    exposureMultiplier *= unitsPerLot;
  }

  let rawQuantity: number;
  if (mode === 'notional') {
    rawQuantity = requestedValue / (price * exposureMultiplier);
  } else if (mode === 'risk_budget') {
    const stopPrice = finiteNonNegative(requestedIntent?.stopPrice);
    if (stopPrice === null || Math.abs(price - stopPrice) < 1e-8) {
      return reject(
        'invalid_stop_price',
        'risk-budget sizing requires a valid stop price with sufficient distance from the reference price',
        requestedIntent,
      );
    }
    rawQuantity = requestedValue / (Math.abs(price - stopPrice) * exposureMultiplier);
  } else {
    rawQuantity = requestedValue;
  }

  const bindingCaps: string[] = [];
  const available = finitePositive(availableNotional);
  if (available !== null) {
    const cashQuantity = available / (price * exposureMultiplier);
    if (cashQuantity < rawQuantity) bindingCaps.push('available_notional');
    rawQuantity = Math.min(rawQuantity, cashQuantity);
  }
  const maxQuantity = finitePositive(instrument?.maxQuantity);
  if (maxQuantity !== null && maxQuantity < rawQuantity) {
    bindingCaps.push('max_quantity');
    rawQuantity = maxQuantity;
  }

  const quantity = roundDownToStep(rawQuantity, quantityStep);
  if (quantity <= 0) {
    return reject(
      'below_quantity_step',
      'sizing result is below the instrument quantity step',
      requestedIntent,
      { raw_quantity: rawQuantity, quantity_step: quantityStep },
    );
  }

  const minQuantity = finitePositive(instrument?.minQuantity);
  if (minQuantity !== null && quantity < minQuantity) {
    return reject(
      'below_minimum_quantity',
      `normalized quantity ${quantity} is below the instrument minimum ${minQuantity}`,
      requestedIntent,
      { quantity, min_quantity: minQuantity, quantity_step: quantityStep },
    );
  }

  const projectedNotional = stableDecimal(quantity * price * exposureMultiplier);
  const staticMinNotional = finitePositive(instrument?.minNotional);
  const numericEquity = finitePositive(portfolioEquity);
  let effectiveMinNotional = staticMinNotional;
  if (numericEquity !== null) {
    const dynamicFloor = Math.max(minNotionalFloor, numericEquity * minEquityFraction);
    effectiveMinNotional = staticMinNotional !== null ? Math.max(staticMinNotional, dynamicFloor) : dynamicFloor;
  }

  if (effectiveMinNotional !== null && projectedNotional < effectiveMinNotional) {
    return reject(
      'below_minimum_notional',
      `projected notional ${projectedNotional} is below the minimum notional threshold ${effectiveMinNotional}`,
      requestedIntent,
      { quantity, projected_notional: projectedNotional, min_notional: effectiveMinNotional },
    );
  }

  const requestedNotional = mode === 'notional' ? requestedValue : null;
  return {
    ok: true as const,
    requested_intent: requestedIntent,
    reference_price: price,
    raw_quantity: rawQuantity,
    quantity,
    quantity_step: quantityStep,
    contract_multiplier: contractMultiplier,
    units_per_lot: mode === 'lots' ? Number(instrument?.unitsPerLot) : null,
    projected_notional: projectedNotional,
    requested_notional: requestedNotional,
    residual_notional: requestedNotional === null
      ? null
      : stableDecimal(Math.max(0, requestedNotional - projectedNotional)),
    binding_caps: bindingCaps,
    rounding: 'down_to_quantity_step',
    instrument: {
      instrument_id: instrument?.instrumentId || null,
      asset_class: instrument?.assetClass || null,
      quote_currency: instrument?.quoteCurrency || requestedIntent?.currency || null,
      metadata_source: instrument?.metadataSource || null,
      observed_at: instrument?.observedAt || null,
    },
  };
}

export { SIZING_MODES, normalizeSizingIntent, roundDownToStep };
export default { SIZING_MODES, normalizeSizingIntent, roundDownToStep };
