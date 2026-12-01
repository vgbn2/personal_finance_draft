export interface SubPosition {
  sub_id: string;
  strategy_id: string;
  source: 'bot' | 'manual';
  quantity: number;
  averagePrice: number;
  marketValue: number;
  unrealizedPl: number;
  confidence?: number | null;
  timeframe?: string | null;
  signature?: string | null;
  submittedAt?: string | null;
}

export interface Position {
  symbol: string;
  quantity: number;
  qty_available?: number;
  averagePrice: number;
  marketValue: number;
  unrealizedPl: number;
  asset_type?: string;
  asset_id?: string;
  side?: string;
  submittedAt?: string;
  subPositions?: SubPosition[];
}

export interface TradeOrder {
  orderId?: string;
  instrumentId: string;
  quantity: number;
  side: 'buy' | 'sell';
  type: 'market' | 'limit';
  price?: number;
  tickSizeOverride?: string;
  clientOrderId?: string;
  strategyId?: string;
  strategy?: string;
  broker?: string;
  providerPaper?: boolean;
  source?: 'bot' | 'manual';
  timeframe?: string;
  confidence?: number;
  submittedAt?: string;
  signature?: string;
  stopLoss?: number;
  takeProfit?: number;
  sl?: number;
  tp?: number;
  status?: string;
  error?: string;
  unitsPerLot?: number;
  timestamp?: Date | string;
  accountNamespace?: string;
  allocations?: OrderAllocation[];
  filledQty?: number;
  filledAvgPrice?: number | null;
}

export interface OrderAllocation {
  strategyId: string;
  quantity: number;
  filled_qty?: number;
}

export interface RiskContext {
  accountEquity: number;
  currentDrawdown: number;
  openPositionsCount: number;
  maxDrawdownLimit?: number;
  notionalUsd?: number;
}

export interface BrokerAdapter {
  placeOrder(order: TradeOrder): Promise<{ orderId: string; status: string }>;
  cancelOrder(orderId: string): Promise<boolean>;
  modifyOrder?(orderId: string, modification: { sl?: number; tp?: number; price?: number }): Promise<boolean>;
  getPortfolioBalance(): Promise<Record<string, number>>;
  getPositions(): Promise<Position[]>;
  getQuote?(symbol: string): Promise<number>;
  getOrder?(orderId: string): Promise<{
    orderId: string;
    symbol: string;
    side: string;
    status: string;
    quantity: number;
    filledQty: number;
    filledAvgPrice: number | null;
  }>;
  getAccountNamespace?(): Promise<string>;
}

export interface Mt5RegistrationMessage {
  type: 'REGISTER';
  terminalId: string;
  account: number;
  server: string;
  company?: string;
  marginMode: 'RETAIL_HEDGING' | 'RETAIL_NETTING' | 'EXCHANGE';
  currency: string;
  leverage: number;
  tradeAllowed: boolean;
}

export interface Mt5OrderSubmitMessage {
  type: 'ORDER_SUBMIT';
  nonce: string;
  clientOrderId?: string;
  symbol: string;
  side: 'buy' | 'sell';
  orderType: 'market' | 'limit';
  quantity: number;
  price?: number;
  sl?: number;
  tp?: number;
  magic: string;
  comment?: string;
}

export interface Mt5OrderResultMessage {
  type: 'ORDER_RESULT';
  nonce: string;
  ok: boolean;
  ticket?: number;
  deal?: number;
  symbol?: string;
  volume?: number;
  fillPrice?: number;
  retcode: number;
  retcodeDescription?: string;
  error?: string;
  timestamp: string;
}

export interface Mt5PositionModifyMessage {
  type: 'POSITION_MODIFY';
  nonce: string;
  ticket: number;
  sl?: number;
  tp?: number;
  price?: number;
}

export interface Mt5PositionModifyResultMessage {
  type: 'MODIFY_RESULT';
  nonce: string;
  ok: boolean;
  ticket: number;
  retcode: number;
  sl?: number;
  tp?: number;
  error?: string;
}
