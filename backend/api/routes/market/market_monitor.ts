import { createRequire as __createRequire } from 'node:module';
const require = __createRequire(import.meta.url);
interface MarketMonitorService {
  query: (query: Record<string, unknown>) => Record<string, unknown>;
}

const {
  createDefaultMarketMonitorService,
} = require('../../../data/ingestion/streaming/monitor_service.ts') as {
  createDefaultMarketMonitorService: () => MarketMonitorService;
};

const defaultService = createDefaultMarketMonitorService();

interface MonitorPayload {
  ok?: boolean;
  error_code?: string;
}

function createMarketMonitorRoute(service: MarketMonitorService = defaultService) {
  return {
    path: '/api/market/monitor',
    status(payload: MonitorPayload | null | undefined): number {
      if (payload && payload.ok === true) return 200;
      return payload && String(payload.error_code || '').startsWith('invalid_') ? 400 : 503;
    },
    handle(query: Record<string, unknown> = {}): Record<string, unknown> {
      return service.query(query);
    },
  };
}

const __routeExport = Object.assign(createMarketMonitorRoute(), { createMarketMonitorRoute });
const __routePath = __routeExport.path;
export { __routePath as path };
export const status = __routeExport.status;
export const handle = __routeExport.handle;
export { createMarketMonitorRoute };
export default __routeExport;
