import * as os from 'node:os';
import * as path from 'node:path';
import { REPO_ROOT } from '../../data/providers/common.ts';
import { STORAGE_DATA_DIR } from '../../services/runtime/paths.ts';

export const SYMBOL_REGEX = /^[A-Z0-9][A-Z0-9_.-]{0,19}$/i;
export const TIMEFRAME_REGEX = /^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|1w|1M|1mo)$/;
export const SIGNAL_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;
export const PROMOTION_ID_REGEX = /^[a-zA-Z0-9:_.-]{1,160}$/;
export const POSITION_ID_REGEX = /^[a-zA-Z0-9_-]{1,128}$/;

export function isValidSymbol(symbol: unknown): symbol is string {
  if (typeof symbol !== 'string') return false;
  return SYMBOL_REGEX.test(symbol.trim());
}

export function isValidTimeframe(tf: unknown): tf is string {
  if (typeof tf !== 'string') return false;
  return TIMEFRAME_REGEX.test(tf.trim());
}

export function isValidSignalId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  return SIGNAL_ID_REGEX.test(id.trim());
}

export function isValidPromotionId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  return PROMOTION_ID_REGEX.test(id.trim());
}

export function isValidPositionId(id: unknown): id is string {
  if (typeof id !== 'string') return false;
  return POSITION_ID_REGEX.test(id.trim());
}

export function isPathWithinAllowedRoots(
  targetPath: unknown,
  allowedRoots: readonly string[] = [REPO_ROOT, STORAGE_DATA_DIR, os.tmpdir()],
): boolean {
  if (typeof targetPath !== 'string' || !targetPath.trim()) return false;
  try {
    const trimmed = targetPath.trim();
    // What: Relative parent-traversal and temp-root boundary guard.
    // Does: Rejects relative '..' escapes before cwd resolution and forbids exact match against os.tmpdir() root.
    // Why: When running inside a /tmp worktree, relative '..' resolves to os.tmpdir() (/tmp) itself, which would wrongly bypass path confinement.
    const normalizedInput = path.normalize(trimmed);
    if (!path.isAbsolute(trimmed) && (normalizedInput === '..' || normalizedInput.startsWith(`..${path.sep}`))) {
      return false;
    }
    const resolvedTarget = path.resolve(trimmed);
    const resolvedTmpRoot = path.resolve(os.tmpdir());
    if (resolvedTarget === resolvedTmpRoot) {
      return false;
    }
    return allowedRoots.some((root) => {
      const resolvedRoot = path.resolve(root);
      return resolvedTarget === resolvedRoot || resolvedTarget.startsWith(resolvedRoot + path.sep);
    });
  } catch (_err) {
    return false;
  }
}

export function sanitizeSymbol(symbol: unknown): string | null {
  if (!isValidSymbol(symbol)) return null;
  return String(symbol).trim().toUpperCase();
}
