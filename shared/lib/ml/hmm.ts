'use strict';

// 2-state Gaussian HMM via Baum-Welch EM + Viterbi decoding.
// States: trending (low vol, directional drift) vs choppy (high vol, mean-reverting).
// Input: array of log-returns. Operates in log-space throughout for numerical stability.

const LOG_ZERO = -Infinity;
const EPS = 1e-300;

type Pair = [number, number];
type Matrix2 = [Pair, Pair];
type StateIdx = 0 | 1;

export interface HmmOptions {
  maxIter?: number;
  maxBars?: number;
}

export interface HmmResult {
  label: 'trending' | 'choppy';
  trendingProb: number;
  choppyProb: number;
  mu: number[];
  sigma: number[];
  trendSigma: number;
  choppSigma: number;
  recentBars: number;
}

function logGaussian(x: number, mu: number, sigma: number): number {
  const z = (x - mu) / sigma;
  return -0.5 * z * z - Math.log(sigma) - 0.9189385332; // -0.5*ln(2π)
}

function logSumExp(a: number, b: number): number {
  if (!isFinite(a)) return b;
  if (!isFinite(b)) return a;
  const m = a > b ? a : b;
  return m + Math.log(Math.exp(a - m) + Math.exp(b - m));
}

function logSumExpArr(arr: number[]): number {
  return arr.reduce((acc, v) => logSumExp(acc, v), LOG_ZERO);
}

/**
 * Fit a 2-state Gaussian HMM on a returns series.
 * Returns null when series is too short (<20 bars).
 * @param {number[]} returns  - log-return series
 * @param {number}   maxIter  - EM iteration cap
 * @param {number}   maxBars  - use only the most recent N bars (avoids O(n) blow-up on 1m data)
 */
function fitHmm(returns: number[], { maxIter = 60, maxBars = 400 }: HmmOptions = {}): HmmResult | null {
  const obs = returns.length > maxBars ? returns.slice(-maxBars) : returns;
  const T = obs.length;
  if (T < 20) return null;

  const allMu = obs.reduce((a, b) => a + b, 0) / T;
  const allSd = Math.sqrt(obs.reduce((s, v) => s + (v - allMu) ** 2, 0) / T) || 0.01;

  // State 0 = trending (smaller σ, positive drift); state 1 = choppy (larger σ, near-zero drift)
  const mu: Pair    = [allMu + allSd * 0.3, allMu - allSd * 0.1];
  const sigma: Pair = [allSd * 0.7,          allSd * 1.4];
  const pi: Pair    = [0.5, 0.5];
  const A: Matrix2  = [[0.93, 0.07], [0.12, 0.88]];

  let prevLL = LOG_ZERO;
  let logGamma: Pair[] | null = null; // kept outside loop so Viterbi posterior can read last EM step

  for (let iter = 0; iter < maxIter; iter++) {
    // ── Forward ──────────────────────────────────────────────────────────────
    const logAlpha: Pair[] = Array.from({ length: T }, (): Pair => [0.0, 0.0]);
    const obs0 = obs[0] ?? 0;
    const alpha0 = logAlpha[0];
    if (alpha0) {
      for (const j of [0, 1] as const) {
        alpha0[j] = Math.log(pi[j] + EPS) + logGaussian(obs0, mu[j], sigma[j]);
      }
    }
    for (let t = 1; t < T; t++) {
      const prevAlpha = logAlpha[t - 1];
      const curAlpha = logAlpha[t];
      const obsT = obs[t] ?? 0;
      if (!prevAlpha || !curAlpha) continue;
      for (const j of [0, 1] as const) {
        const sum = logSumExp(
          prevAlpha[0] + Math.log(A[0][j] + EPS),
          prevAlpha[1] + Math.log(A[1][j] + EPS),
        );
        curAlpha[j] = sum + logGaussian(obsT, mu[j], sigma[j]);
      }
    }
    const lastAlpha = logAlpha[T - 1] ?? [0, 0];
    const logLik = logSumExp(lastAlpha[0], lastAlpha[1]);

    // ── Backward ─────────────────────────────────────────────────────────────
    const logBeta: Pair[] = Array.from({ length: T }, (): Pair => [0.0, 0.0]);
    for (let t = T - 2; t >= 0; t--) {
      const curBeta = logBeta[t];
      const nextBeta = logBeta[t + 1];
      const obsNext = obs[t + 1] ?? 0;
      if (!curBeta || !nextBeta) continue;
      for (const i of [0, 1] as const) {
        curBeta[i] = logSumExp(
          Math.log(A[i][0] + EPS) + logGaussian(obsNext, mu[0], sigma[0]) + nextBeta[0],
          Math.log(A[i][1] + EPS) + logGaussian(obsNext, mu[1], sigma[1]) + nextBeta[1],
        );
      }
    }

    // ── Gamma (state posteriors) ──────────────────────────────────────────────
    logGamma = Array.from({ length: T }, (): Pair => [0.0, 0.0]);
    for (let t = 0; t < T; t++) {
      const a = logAlpha[t];
      const b = logBeta[t];
      const g = logGamma[t];
      if (!a || !b || !g) continue;
      const norm = logSumExp(a[0] + b[0], a[1] + b[1]);
      g[0] = a[0] + b[0] - norm;
      g[1] = a[1] + b[1] - norm;
    }

    // ── Update π ──────────────────────────────────────────────────────────────
    const gamma0 = logGamma[0];
    if (gamma0) {
      pi[0] = Math.exp(gamma0[0]);
      pi[1] = Math.exp(gamma0[1]);
    }

    // ── Update A ──────────────────────────────────────────────────────────────
    for (const i of [0, 1] as const) {
      const gammaRowSum = logSumExpArr(
        Array.from({ length: T - 1 }, (_, t) => logGamma?.[t]?.[i] ?? LOG_ZERO),
      );
      for (const j of [0, 1] as const) {
        const xiSum = logSumExpArr(Array.from({ length: T - 1 }, (_, t) =>
          (logAlpha[t]?.[i] ?? LOG_ZERO) + Math.log(A[i][j] + EPS)
          + logGaussian(obs[t + 1] ?? 0, mu[j], sigma[j]) + (logBeta[t + 1]?.[j] ?? LOG_ZERO) - logLik
        ));
        A[i][j] = Math.exp(xiSum - gammaRowSum);
      }
    }

    // ── Update μ, σ ───────────────────────────────────────────────────────────
    for (const j of [0, 1] as const) {
      const w = Array.from({ length: T }, (_, t) => Math.exp(logGamma?.[t]?.[j] ?? LOG_ZERO));
      const wSum = w.reduce((a, b) => a + b, 0) + EPS;
      const newMu = obs.reduce((s, r, t) => s + (w[t] ?? 0) * r, 0) / wSum;
      const variance = obs.reduce((s, r, t) => s + (w[t] ?? 0) * (r - newMu) ** 2, 0) / wSum;
      mu[j]    = newMu;
      sigma[j] = Math.sqrt(variance) || 0.0005;
    }

    if (Math.abs(logLik - prevLL) < 1e-5) break;
    prevLL = logLik;
  }

  // ── Viterbi ──────────────────────────────────────────────────────────────────
  const logDelta: Pair[] = [[0.0, 0.0]];
  const psi: Array<[StateIdx, StateIdx]> = [[0, 0]];
  const delta0 = logDelta[0];
  const obs0 = obs[0] ?? 0;
  if (delta0) {
    for (const j of [0, 1] as const) {
      delta0[j] = Math.log(pi[j] + EPS) + logGaussian(obs0, mu[j], sigma[j]);
    }
  }

  for (let t = 1; t < T; t++) {
    const curDelta: Pair = [0.0, 0.0];
    const curPsi: [StateIdx, StateIdx] = [0, 0];
    logDelta.push(curDelta);
    psi.push(curPsi);
    const prevDelta = logDelta[t - 1] ?? [0, 0];
    const obsT = obs[t] ?? 0;
    for (const j of [0, 1] as const) {
      const v0 = prevDelta[0] + Math.log(A[0][j] + EPS);
      const v1 = prevDelta[1] + Math.log(A[1][j] + EPS);
      const best: StateIdx = v0 > v1 ? 0 : 1;
      curDelta[j] = (best === 0 ? v0 : v1) + logGaussian(obsT, mu[j], sigma[j]);
      curPsi[j]   = best;
    }
  }

  const path = new Array<StateIdx>(T);
  const lastDelta = logDelta[T - 1] ?? [0, 0];
  path[T - 1] = lastDelta[0] > lastDelta[1] ? 0 : 1;
  for (let t = T - 2; t >= 0; t--) {
    const nextState = path[t + 1] ?? 0;
    path[t] = psi[t + 1]?.[nextState] ?? 0;
  }

  // Last-step posteriors
  const lastGamma = logGamma?.[T - 1] ?? [0, 0];
  const raw: Pair = [Math.exp(lastGamma[0]), Math.exp(lastGamma[1])];
  const norm2 = raw[0] + raw[1] || 1;
  const prob: Pair = [raw[0] / norm2, raw[1] / norm2];

  // Label: lower σ state = trending, higher σ = choppy
  const trendState: StateIdx = sigma[0] < sigma[1] ? 0 : 1;
  const choppState: StateIdx = trendState === 0 ? 1 : 0;
  const curState   = path[T - 1];
  const label      = curState === trendState ? 'trending' : 'choppy';

  return {
    label,
    trendingProb:  +prob[trendState].toFixed(3),
    choppyProb:    +prob[choppState].toFixed(3),
    mu:            mu.map(v => +v.toFixed(5)),
    sigma:         sigma.map(v => +v.toFixed(5)),
    trendSigma:    +sigma[trendState].toFixed(5),
    choppSigma:    +sigma[choppState].toFixed(5),
    recentBars:    T,
  };
}

/**
 * Permutation entropy (normalized to [0,1]).
 * 0 = perfectly orderly/trending, 1 = maximally random/choppy.
 * @param {number[]} series  - price or return series
 * @param {number}   order   - embedding dimension (3–5 typical)
 */
function permutationEntropy(series: number[], order = 3): number | null {
  if (series.length < order + 1) return null;
  const factorial = (n: number): number => n <= 1 ? 1 : n * factorial(n - 1);
  const maxH = Math.log(factorial(order));
  const counts: Record<string, number> = {};
  const N = series.length - order + 1;
  for (let i = 0; i < N; i++) {
    const w = series.slice(i, i + order);
    const perm = Array.from({ length: order }, (_, k) => k)
      .sort((a, b) => (w[a] ?? 0) - (w[b] ?? 0))
      .join(',');
    counts[perm] = (counts[perm] || 0) + 1;
  }
  const H = -Object.values(counts).reduce((s, c) => {
    const p = c / N;
    return s + p * Math.log(p);
  }, 0);
  return +(H / maxH).toFixed(3);
}

module.exports = { fitHmm, permutationEntropy };
