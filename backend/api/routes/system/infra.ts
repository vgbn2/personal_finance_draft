import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
const { dockerImages, dockerPs, dockerLogs } = require('../../services/infra_service.ts') as {
  dockerImages: () => { error?: string; containerized?: boolean } & Record<string, unknown>;
  dockerPs: () => unknown;
  dockerLogs: (container: unknown, lines: unknown) => { error?: string } & Record<string, unknown>;
};

interface InfraPayload {
  error?: string;
}

const __routeExport = {
  path: '/api/system/infra',
  status: (payload: InfraPayload | null | undefined): number => (
    payload?.error && payload?.error !== 'docker_unavailable' ? 500 : 200
  ),
  handle: (query: Record<string, unknown> = {}): Record<string, unknown> => {
    const resource = typeof query.resource === 'string' && query.resource ? query.resource : 'images';

    if (resource === 'images') {
      const images = dockerImages();
      if (images && images.error) {
        return {
          ok: false,
          images: [],
          containers: [],
          error: images.error,
          containerized: images.containerized || false,
        };
      }
      return { ok: true, images, containers: dockerPs() };
    }
    if (resource === 'logs') {
      const logs = dockerLogs(query.container, query.lines);
      if (logs && logs.error) {
        return { ok: false, error: logs.error };
      }
      return { ok: true, logs };
    }
    return { error: `unknown resource: ${resource}` };
  },
};

const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export default __routeExport;
