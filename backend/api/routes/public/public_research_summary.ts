import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readPublicArtifact } = require('../../services/public_artifact_publisher.ts') as {
  readPublicArtifact: (name: string) => unknown;
};

type PublicArtifactResponse = { status_code?: number; ok?: boolean } | null | undefined;

const publicResearchSummaryRoute = {
  path: '/api/public/research-summary',
  status(res: PublicArtifactResponse): number {
    if (res && res.status_code) return res.status_code;
    if (res && res.ok) return 200;
    return 503;
  },
  async handle(): Promise<unknown> {
    return readPublicArtifact('public_research_summary');
  },
};

export default publicResearchSummaryRoute;
