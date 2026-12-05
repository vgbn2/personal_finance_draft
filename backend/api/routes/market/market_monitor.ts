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

module.exports = Object.assign(createMarketMonitorRoute(), {
  createMarketMonitorRoute,
});
