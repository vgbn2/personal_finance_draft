type PublicArtifactResponse = { status_code?: number; ok?: boolean } | null | undefined;

const publicResearchSummaryRoute = {
  path: '/api/public/research-summary',
  status(res: PublicArtifactResponse): number {
    if (res && res.status_code) return res.status_code;
    if (res && res.ok) return 200;
    return 503;
  },
  async handle(): Promise<unknown> {
    const { readPublicArtifact } = (await import('../../services/public_artifact_publisher.ts')) as unknown as {
      readPublicArtifact: (name: string) => unknown;
    };
    return readPublicArtifact('public_research_summary');
  },
};

export default publicResearchSummaryRoute;
