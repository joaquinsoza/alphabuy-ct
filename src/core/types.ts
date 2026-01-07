/**
 * Core types shared across all modules
 */

// ============================================================================
// Signal Types (from Telegram)
// ============================================================================

export type SignalStatus = 'created' | 'executed' | 'direct';
export type OrderSide = 'buy' | 'sell';
export type OrderType = 'limit' | 'market';
export type LotSize = 'bajo' | 'medio' | 'alto';

export interface TradingSignal {
  type: 'order';
  status: SignalStatus;
  side: OrderSide;
  orderType: OrderType;
  instrument: string;
  price: number;
  stopLossLevels: number[];
  takeProfit?: number;
  lotSize?: LotSize;
  rawMessage: string;
  timestamp: Date;
  messageId: number;
}

export interface StopLossUpdate {
  type: 'sl_update';
  instrument: string;
  newStopLoss: number;
  rawMessage: string;
  timestamp: Date;
  messageId: number;
}

export interface PositionClose {
  type: 'close';
  instrument: string;
  closePrice: number;
  rawMessage: string;
  timestamp: Date;
  messageId: number;
}

export interface PendingOrdersSummary {
  type: 'pending_summary';
  orders: Array<{
    side: OrderSide;
    orderType: OrderType;
    instrument: string;
    price: number;
    stopLoss: number;
  }>;
  rawMessage: string;
  timestamp: Date;
  messageId: number;
}

export interface UnknownMessage {
  type: 'unknown';
  rawMessage: string;
  timestamp: Date;
  messageId: number;
}

export type ParsedMessage =
  | TradingSignal
  | StopLossUpdate
  | PositionClose
  | PendingOrdersSummary
  | UnknownMessage;

// ============================================================================
// Exchange Types
// ============================================================================

export type ExchangeName = 'binance' | 'bybit';
export type MarginMode = 'isolated' | 'cross';
export type PositionSide = 'long' | 'short';

export interface ExchangeCredentials {
  apiKey: string;
  apiSecret: string;
  testnet?: boolean;
}

export interface OrderRequest {
  symbol: string;
  side: OrderSide;
  type: OrderType;
  quantity: number;
  price?: number;
  stopLoss?: number;
  takeProfit?: number;
  leverage?: number;
  marginMode?: MarginMode;
}

export interface OrderResult {
  orderId: string;
  symbol: string;
  side: OrderSide;
  type: OrderType;
  status: 'new' | 'filled' | 'partially_filled' | 'canceled' | 'rejected';
  price: number;
  quantity: number;
  filledQuantity: number;
  avgFillPrice?: number;
  timestamp: Date;
}

export interface Position {
  id: string;
  symbol: string;
  side: PositionSide;
  entryPrice: number;
  quantity: number;
  currentPrice?: number;
  unrealizedPnl?: number;
  leverage: number;
  marginMode: MarginMode;
  stopLoss?: number;
  takeProfit?: number;
  liquidationPrice?: number;
}

export interface AccountBalance {
  currency: string;
  available: number;
  total: number;
  unrealizedPnl: number;
}

// ============================================================================
// Internal Position Tracking
// ============================================================================

export type InternalPositionStatus =
  | 'pending'      // Limit order placed, not filled
  | 'active'       // Order filled, position open
  | 'closed'       // Position closed
  | 'cancelled';   // Order cancelled

export interface TrackedPosition {
  id: string;
  signalMessageId: number;
  exchangeOrderId?: string;
  symbol: string;
  side: OrderSide;
  status: InternalPositionStatus;
  entryPrice: number;
  currentStopLoss: number;
  originalStopLossLevels: number[];
  takeProfit?: number;
  quantity: number;
  lotSize?: LotSize;
  leverage: number;
  marginUsed: number;
  createdAt: Date;
  filledAt?: Date;
  closedAt?: Date;
  closePrice?: number;
  realizedPnl?: number;
  notes?: string;
}

// ============================================================================
// Risk Management
// ============================================================================

export interface RiskCalculation {
  positionSize: number;
  marginRequired: number;
  riskAmount: number;
  riskPercent: number;
  rewardRatio?: number;
  liquidationPrice: number;
}

export interface RiskConfig {
  maxRiskPerTradePercent: number;
  maxOpenPositions: number;
  defaultLeverage: number;
  maxLeverage: number;
  lotSizeRiskMultipliers: Record<LotSize, number>;
  preferredSlIndex: number;
  /** Max price distance (%) to accept for direct/market entries. Default 0.5% */
  maxEntryPriceDistancePercent: number;
}

// ============================================================================
// Notifications
// ============================================================================

export type NotificationType =
  | 'signal_received'
  | 'order_placed'
  | 'order_filled'
  | 'sl_updated'
  | 'position_closed'
  | 'error'
  | 'daily_summary';

export interface Notification {
  type: NotificationType;
  title: string;
  message: string;
  data?: Record<string, unknown>;
  timestamp: Date;
}

// ============================================================================
// Configuration
// ============================================================================

export interface AppConfig {
  telegram: {
    apiId: number;
    apiHash: string;
    phone: string;
    botToken: string;
    chatId: string;
    channelId: string;
  };
  exchange: {
    name: ExchangeName;
    credentials: ExchangeCredentials;
  };
  risk: RiskConfig;
  database: {
    url: string;
  };
  logLevel: string;
}
