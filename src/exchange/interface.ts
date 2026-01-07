import type {
  ExchangeCredentials,
  OrderRequest,
  OrderResult,
  Position,
  AccountBalance,
  MarginMode,
} from '../core/types.js';

/**
 * Abstract exchange interface
 *
 * Implement this interface to add support for new exchanges.
 * The bot will interact with exchanges only through this interface,
 * making it easy to swap exchanges without changing business logic.
 */
export interface IExchange {
  /**
   * Exchange name identifier
   */
  readonly name: string;

  /**
   * Initialize connection to exchange
   */
  connect(): Promise<void>;

  /**
   * Check if connected and authenticated
   */
  isConnected(): boolean;

  // ============================================================================
  // Account Operations
  // ============================================================================

  /**
   * Get account balance
   */
  getBalance(): Promise<AccountBalance>;

  /**
   * Set leverage for a symbol
   */
  setLeverage(symbol: string, leverage: number): Promise<void>;

  /**
   * Set margin mode for a symbol
   */
  setMarginMode(symbol: string, mode: MarginMode): Promise<void>;

  // ============================================================================
  // Order Operations
  // ============================================================================

  /**
   * Place a new order
   */
  placeOrder(order: OrderRequest): Promise<OrderResult>;

  /**
   * Cancel an order by ID
   */
  cancelOrder(orderId: string, symbol: string): Promise<boolean>;

  /**
   * Cancel all open orders for a symbol
   */
  cancelAllOrders(symbol: string): Promise<number>;

  /**
   * Get order status
   */
  getOrder(orderId: string, symbol: string): Promise<OrderResult | null>;

  /**
   * Get all open orders
   */
  getOpenOrders(symbol?: string): Promise<OrderResult[]>;

  // ============================================================================
  // Position Operations
  // ============================================================================

  /**
   * Get all open positions
   */
  getPositions(): Promise<Position[]>;

  /**
   * Get position for a specific symbol
   */
  getPosition(symbol: string): Promise<Position | null>;

  /**
   * Close a position (market order in opposite direction)
   */
  closePosition(symbol: string, quantity?: number): Promise<OrderResult>;

  /**
   * Update stop loss for a position (cancels existing, places new)
   */
  updateStopLoss(symbol: string, stopLoss: number): Promise<boolean>;

  /**
   * Update take profit for a position (cancels existing, places new)
   */
  updateTakeProfit(symbol: string, takeProfit: number): Promise<boolean>;

  /**
   * Place stop loss order for an existing position
   */
  placeStopLossOrder(symbol: string, stopPrice: number): Promise<boolean>;

  /**
   * Place take profit order for an existing position
   */
  placeTakeProfitOrder(symbol: string, takeProfitPrice: number): Promise<boolean>;

  // ============================================================================
  // Market Data
  // ============================================================================

  /**
   * Get current price for a symbol
   */
  getCurrentPrice(symbol: string): Promise<number>;

  /**
   * Get ticker info (bid, ask, last, etc.)
   */
  getTicker(symbol: string): Promise<{
    bid: number;
    ask: number;
    last: number;
    volume: number;
  }>;
}

/**
 * Factory function type for creating exchange instances
 */
export type ExchangeFactory = (credentials: ExchangeCredentials) => IExchange;
