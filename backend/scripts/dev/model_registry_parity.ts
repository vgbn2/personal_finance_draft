const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

export interface ModelCandidate {
  name: string;
  family: string;
  status: string;
  description: string;
}

export interface ModelRegistryReport {
  ok: boolean;
  js_count: number;
  cpp_count: number;
  families: string[];
  only_in_js: string[];
  only_in_cpp: string[];
}

const { modelCandidates } = require('../../research/analytics/ML_models/models.ts') as {
  modelCandidates: ModelCandidate[];
};

const REPO_ROOT = path.resolve(__dirname, '../../..');
const CPP_REGISTRY_PATH = path.join(REPO_ROOT, 'backend', 'cpp_core', 'src', 'machine_learning', 'model_registry.cpp');

function parseCppModelRegistry(source: string = fs.readFileSync(CPP_REGISTRY_PATH, 'utf8')): ModelCandidate[] {
  const candidates: ModelCandidate[] = [];
  const rowPattern = /\{\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"([^"]+)"\s*,\s*"([^"]+)"\s*\}/g;
  let match: RegExpExecArray | null;
  while ((match = rowPattern.exec(source)) !== null) {
    candidates.push({
      name: match[1] ?? '',
      family: match[2] ?? '',
      status: match[3] ?? '',
      description: match[4] ?? '',
    });
  }
  return candidates;
}

function keyFor(candidate: ModelCandidate): string {
  return `${candidate.name}|${candidate.family}|${candidate.status}`;
}

function compareModelRegistries({
  jsCandidates = modelCandidates,
  cppCandidates = parseCppModelRegistry(),
}: {
  jsCandidates?: ModelCandidate[];
  cppCandidates?: ModelCandidate[];
} = {}): ModelRegistryReport {
  const jsKeys = new Set(jsCandidates.map(keyFor));
  const cppKeys = new Set(cppCandidates.map(keyFor));
  const onlyInJs = [...jsKeys].filter((key) => !cppKeys.has(key)).sort();
  const onlyInCpp = [...cppKeys].filter((key) => !jsKeys.has(key)).sort();
  const families = [...new Set([...jsCandidates, ...cppCandidates].map((candidate) => candidate.family))].sort();
  return {
    ok: onlyInJs.length === 0 && onlyInCpp.length === 0 && jsCandidates.length === cppCandidates.length,
    js_count: jsCandidates.length,
    cpp_count: cppCandidates.length,
    families,
    only_in_js: onlyInJs,
    only_in_cpp: onlyInCpp,
  };
}

if (require.main === module) {
  const report = compareModelRegistries();
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) {
    process.exitCode = 1;
  }
}

module.exports = {
  CPP_REGISTRY_PATH,
  compareModelRegistries,
  parseCppModelRegistry,
};
