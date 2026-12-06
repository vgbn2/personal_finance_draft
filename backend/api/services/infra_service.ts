import { spawnSync } from 'node:child_process';

export type DockerErrorResult = {
  error: string;
  containerized?: boolean;
};

export function dockerImages(): Array<Record<string, unknown>> | DockerErrorResult {
  try {
    const res = spawnSync('docker', ['images', '--format', '{{json .}}'], {
      timeout: 8000,
      encoding: 'utf8',
      shell: false,
    });
    if (res.error) {
      const code = (res.error as NodeJS.ErrnoException).code;
      return {
        error: code === 'ENOENT' ? 'docker_unavailable' : res.error.message,
        containerized: code === 'ENOENT',
      };
    }
    const raw = res.stdout || '';
    return raw.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

export function dockerPs(): Array<Record<string, unknown>> {
  try {
    const res = spawnSync('docker', ['ps', '--format', '{{json .}}'], {
      timeout: 8000,
      encoding: 'utf8',
      shell: false,
    });
    if (res.error) return [];
    const raw = res.stdout || '';
    return raw.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

export function dockerLogs(container: unknown, lines: unknown = 100): string[] | DockerErrorResult {
  if (!container || typeof container !== 'string' || !/^[\w._-]+$/.test(container)) {
    return { error: 'invalid container name' };
  }
  const parsedLines = Number(lines);
  const lineCount = Number.isInteger(parsedLines) && parsedLines > 0
    ? String(Math.min(parsedLines, 5000))
    : '100';

  try {
    const res = spawnSync('docker', ['logs', '--tail', lineCount, container], {
      timeout: 10000,
      encoding: 'utf8',
      shell: false,
    });
    if (res.error) {
      const code = (res.error as NodeJS.ErrnoException).code;
      return {
        error: code === 'ENOENT' ? 'docker_unavailable' : res.error.message,
      };
    }
    const out = (res.stdout || '') + (res.stderr || '');
    return out.split('\n').filter(Boolean);
  } catch (e: unknown) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}
