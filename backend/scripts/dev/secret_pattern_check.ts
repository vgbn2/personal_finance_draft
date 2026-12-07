const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { execFileSync } = require('node:child_process') as typeof import('node:child_process');

export interface SecretPattern {
  name: string;
  regex: RegExp;
}

export interface SecretViolation {
  file: string;
  line: number;
  pattern: string;
  excerpt: string;
}

const TEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.json', '.md', '.yml', '.yaml',
  '.toml', '.sh', '.ps1', '.py', '.rs', '.c', '.cpp', '.hpp', '.h', '.txt',
  '.sql', '.env',
]);

const SECRET_ASSIGNMENT_PATTERNS: SecretPattern[] = [
  {
    name: 'sensitive-env-assignment',
    regex: /^(?:export\s+)?(?:[A-Z0-9_]*?(?:PRIVATE_KEY|SECRET|PASS(?:PHRASE)?|API_KEY|SERVICE_ROLE_KEY|PUBLISHABLE_KEY|ACCESS_TOKEN|TOKEN))\s*=\s*(?!["']?(?:\[redacted\]|YOUR_|PLACEHOLDER|REPLACE_ME|changeme|example|TODO|<|undefined|null|none))(.+)$/i,
  },
  {
    name: 'ethereum-private-key',
    regex: /\b0x[a-fA-F0-9]{64}\b/,
  },
  {
    name: 'github-token',
    regex: /\b(?:ghp|github_pat)_[A-Za-z0-9_]{20,}\b/,
  },
  {
    name: 'openai-or-llm-key',
    regex: /\bsk-[A-Za-z0-9]{20,}\b/,
  },
];

function isTextLike(file: string): boolean {
  if (file.startsWith('storage/data/cache/')) return false;
  if (file.startsWith('tests/fixtures/')) return false;
  if (file.includes('node_modules/')) return false;
  if (file.includes('/target/')) return false;
  if (file.includes('\\target\\')) return false;
  if (file.includes('.test.js') || file.includes('.test.ts') || file.includes('.test.mjs') || file.includes('.test.cjs')) return false;
  if (file.startsWith('docs/')) return false;
  if (file.includes('SKILL.md')) return false;
  const ext = path.extname(file).toLowerCase();
  return TEXT_EXTENSIONS.has(ext) || path.basename(file) === 'package.json' || path.basename(file) === 'Cargo.lock';
}

function listTrackedFiles(options: { cwd?: string } = {}): string[] {
  const cwd = options.cwd || process.cwd();
  const sourceManifest = path.join(cwd, '.sovereign-source-files');
  try {
    const output = execFileSync('git', ['ls-files'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return output.split(/\r?\n/).filter(Boolean);
  } catch {
    if (!fs.existsSync(sourceManifest)) {
      throw new Error('tracked source inventory unavailable: git metadata and .sovereign-source-files are both missing');
    }
    return fs.readFileSync(sourceManifest, 'utf8').split(/\r?\n/).filter(Boolean);
  }
}

function scanFile(file: string): SecretViolation[] {
  const content = fs.readFileSync(file, 'utf8');
  const lines = content.split(/\r?\n/);
  const violations: SecretViolation[] = [];
  lines.forEach((line, idx) => {
    for (const pattern of SECRET_ASSIGNMENT_PATTERNS) {
      pattern.regex.lastIndex = 0;
      const match = pattern.regex.exec(line);
      if (match) {
        violations.push({
          file,
          line: idx + 1,
          pattern: pattern.name,
          excerpt: line.trim(),
        });
        break;
      }
    }
  });
  return violations;
}

function main(): void {
  const files = listTrackedFiles().filter(isTextLike);
  const violations: SecretViolation[] = [];
  for (const file of files) {
    try {
      violations.push(...scanFile(file));
    } catch {
      // Ignore unreadable or non-UTF-8 files that slipped through filtering.
    }
  }

  if (violations.length === 0) {
    console.log(JSON.stringify({ ok: true, scanned_files: files.length, violations: 0 }));
    return;
  }

  console.error(JSON.stringify({ ok: false, scanned_files: files.length, violations }, null, 2));
  process.exitCode = 1;
}

if (require.main === module) {
  main();
}

module.exports = {
  isTextLike,
  listTrackedFiles,
  scanFile,
};
