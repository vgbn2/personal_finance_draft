import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after } from 'node:test';

const root = fs.mkdtempSync('/tmp/opencode/public-artifact-test-');
after(() => fs.rmSync(root, { recursive: true, force: true }));
const files = [
  'backend/api/services/public_artifact_publisher.ts',
  'backend/api/routes/public/public_market_summary.ts',
  'backend/api/routes/public/public_freshness.ts',
  'backend/api/routes/public/public_research_summary.ts',
  'backend/services/runtime/paths.ts',
  'backend/services/runtime/config_loader.ts',
  'backend/data/providers/common.ts',
];

for (const file of files) {
  const destination = path.join(root, file);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(new URL(`../../../${file}`, import.meta.url), destination);
}

export async function loadArtifactModule<T>(file: string): Promise<T> {
  return import(pathToFileURL(path.join(root, file)).href) as Promise<T>;
}

export function assertIsolatedArtifactDir(directory: string): void {
  const expected = path.join(root, 'storage', 'data', 'artifacts', 'public');
  if (directory !== expected || fs.realpathSync(root) !== root) {
    throw new Error('Public artifact test storage is not isolated');
  }
}
