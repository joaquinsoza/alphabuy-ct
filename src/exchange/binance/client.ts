import ccxt, { type Order, type Position as CCXTPosition } from 'ccxt';
import type { IExchange } from '../interface.js';
import type {
  ExchangeCredentials,
  OrderRequest,
  OrderResult,
  Position,
  AccountBalance,
  MarginMode,
  OrderSide,
} from '../../core/types.js';
import { createLogger } from '../../core/logger.js';

const logger = createLogger('binance-exchange');

/**
 * Binance Futures implementation
 *
 * Uses CCXT library for API communication.
 * Configured for USDT-M Futures (linear perpetuals).
 */
export class BinanceExchange implements IExchange {
  readonly name = 'binance';
  private client: ccxt.binanceusdm;
  private connected = false;
  private testnet: boolean;

  constructor(credentials: ExchangeCredentials) {
    this.testnet = credentials.testnet ?? false;

    this.client = new ccxt.binanceusdm({
      apiKey: credentials.apiKey,
      secret: credentials.apiSecret,
      enableRateLimit: true,
      options: {
        defaultType: 'future',
        adjustForTimeDifference: true,
      },
    });

    // IMPORTANT: setSandboxMode must be called immediately after instantiation
    if (this.testnet) {
      this.client.setSandboxMode(true);
    }

    logger.info({ testnet: this.testnet }, 'Binance client initialized');
  }

  async connect(): Promise<void> {
    try {
      // Load markets and verify connection
      await this.client.loadMarkets();
      // Test authentication by fetching balance
      await this.client.fetchBalance();
      this.connected = true;
      logger.info({ testnet: this.testnet }, 'Connected to Binance Futures');
    } catch (error) {
      logger.error({ error }, 'Failed to connect to Binance');
      throw error;
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  // ============================================================================
  // Account Operations
  // ============================================================================

  async getBalance(): Promise<AccountBalance> {
    const balance = await this.client.fetchBalance();
    const usdt = balance.USDT ?? balance.total?.USDT;

    return {
      currency: 'USDT',
      available: balance.free?.USDT ?? 0,
      total: typeof usdt === 'number' ? usdt : (balance.total?.USDT ?? 0),
      unrealizedPnl: balance.info?.totalUnrealizedProfit
        ? parseFloat(balance.info.totalUnrealizedProfit)
        : 0,
    };
  }

  async setLeverage(symbol: string, leverage: number): Promise<void> {
    try {
      await this.client.setLeverage(leverage, symbol);
      logger.debug({ symbol, leverage }, 'Leverage set');
    } catch (error) {
      // Binance may return error if leverage is already set
      logger.warn({ symbol, leverage, error }, 'Failed to set leverage (may already be set)');
    }
  }

  async setMarginMode(symbol: string, mode: MarginMode): Promise<void> {
    try {
      const binanceMode = mode === 'isolated' ? 'ISOLATED' : 'CROSSED';
      await this.client.setMarginMode(binanceMode, symbol);
      logger.debug({ symbol, mode }, 'Margin mode set');
    } catch (error) {
      // Binance may return error if mode is already set
      logger.warn({ symbol, mode, error }, 'Failed to set margin mode (may already be set)');
    }
  }

  // ============================================================================
  // Order Operations
  // ============================================================================

  async placeOrder(order: OrderRequest): Promise<OrderResult> {
    const {
      symbol,
      side,
      type,
      quantity,
      price,
      stopLoss,
      takeProfit,
      leverage,
      marginMode,
    } = order;

    // Set leverage and margin mode if specified
    if (leverage) {
      await this.setLeverage(symbol, leverage);
    }
    if (marginMode) {
      await this.setMarginMode(symbol, marginMode);
    }

    logger.info({ symbol, side, type, quantity, price }, 'Placing order');

    // Place main order
    const ccxtOrder = await this.client.createOrder(
      symbol,
      type,
      side,
      quantity,
      price,
      {
        reduceOnly: false,
      }
    );

    // Place stop loss if specified
    if (stopLoss) {
      await this.placeStopLoss(symbol, side, quantity, stopLoss);
    }

    // Place take profit if specified
    if (takeProfit) {
      await this.placeTakeProfit(symbol, side, quantity, takeProfit);
    }

    return this.mapOrderResult(ccxtOrder);
  }

  private async placeStopLoss(
    symbol: string,
    side: OrderSide,
    quantity: number,
    stopPrice: number
  ): Promise<void> {
    const closeSide = side === 'buy' ? 'sell' : 'buy';

    try {
      await this.client.createOrder(
        symbol,
        'STOP_MARKET',
        closeSide,
        quantity,
        undefined,
        {
          stopPrice,
          reduceOnly: true,
          closePosition: true,
        }
      );
      logger.debug({ symbol, stopPrice }, 'Stop loss placed');
    } catch (error) {
      logger.error({ symbol, stopPrice, error }, 'Failed to place stop loss');
      throw error;
    }
  }

  private async placeTakeProfit(
    symbol: string,
    side: OrderSide,
    quantity: number,
    takeProfitPrice: number
  ): Promise<void> {
    const closeSide = side === 'buy' ? 'sell' : 'buy';

    try {
      await this.client.createOrder(
        symbol,
        'TAKE_PROFIT_MARKET',
        closeSide,
        quantity,
        undefined,
        {
          stopPrice: takeProfitPrice,
          reduceOnly: true,
          closePosition: true,
        }
      );
      logger.debug({ symbol, takeProfitPrice }, 'Take profit placed');
    } catch (error) {
      logger.error({ symbol, takeProfitPrice, error }, 'Failed to place take profit');
      throw error;
    }
  }

  async cancelOrder(orderId: string, symbol: string): Promise<boolean> {
    try {
      await this.client.cancelOrder(orderId, symbol);
      logger.debug({ orderId, symbol }, 'Order cancelled');
      return true;
    } catch (error) {
      logger.error({ orderId, symbol, error }, 'Failed to cancel order');
      return false;
    }
  }

  async cancelAllOrders(symbol: string): Promise<number> {
    try {
      const orders = await this.client.cancelAllOrders(symbol);
      const count = Array.isArray(orders) ? orders.length : 0;
      logger.debug({ symbol, count }, 'All orders cancelled');
      return count;
    } catch (error) {
      logger.error({ symbol, error }, 'Failed to cancel all orders');
      return 0;
    }
  }

  async getOrder(orderId: string, symbol: string): Promise<OrderResult | null> {
    try {
      const order = await this.client.fetchOrder(orderId, symbol);
      return this.mapOrderResult(order);
    } catch (error) {
      logger.error({ orderId, symbol, error }, 'Failed to fetch order');
      return null;
    }
  }

  async getOpenOrders(symbol?: string): Promise<OrderResult[]> {
    const orders = await this.client.fetchOpenOrders(symbol);
    return orders.map((o) => this.mapOrderResult(o));
  }

  // ============================================================================
  // Position Operations
  // ============================================================================

  async getPositions(): Promise<Position[]> {
    const positions = await this.client.fetchPositions();
    return positions
      .filter((p) => parseFloat(String(p.contracts ?? 0)) > 0)
      .map((p) => this.mapPosition(p));
  }

  async getPosition(symbol: string): Promise<Position | null> {
    const positions = await this.client.fetchPositions([symbol]);
    const position = positions.find(
      (p) => p.symbol === symbol && parseFloat(String(p.contracts ?? 0)) > 0
    );
    return position ? this.mapPosition(position) : null;
  }

  async closePosition(symbol: string, quantity?: number): Promise<OrderResult> {
    const position = await this.getPosition(symbol);

    if (!position) {
      throw new Error(`No open position for ${symbol}`);
    }

    const closeQuantity = quantity ?? position.quantity;
    const closeSide = position.side === 'long' ? 'sell' : 'buy';

    const order = await this.client.createOrder(
      symbol,
      'market',
      closeSide,
      closeQuantity,
      undefined,
      { reduceOnly: true }
    );

    logger.info({ symbol, quantity: closeQuantity }, 'Position closed');
    return this.mapOrderResult(order);
  }

  async updateStopLoss(symbol: string, stopLoss: number): Promise<boolean> {
    try {
      // Cancel existing stop orders
      const openOrders = await this.getOpenOrders(symbol);
      const stopOrders = openOrders.filter(
        (o) => o.type === 'limit' && o.status === 'new'
      );

      for (const order of stopOrders) {
        await this.cancelOrder(order.orderId, symbol);
      }

      // Get current position to determine side and quantity
      const position = await this.getPosition(symbol);
      if (!position) {
        logger.warn({ symbol }, 'No position found to update SL');
        return false;
      }

      // Place new stop loss
      const closeSide = position.side === 'long' ? 'sell' : 'buy';
      await this.client.createOrder(
        symbol,
        'STOP_MARKET',
        closeSide,
        position.quantity,
        undefined,
        {
          stopPrice: stopLoss,
          reduceOnly: true,
          closePosition: true,
        }
      );

      logger.info({ symbol, stopLoss }, 'Stop loss updated');
      return true;
    } catch (error) {
      logger.error({ symbol, stopLoss, error }, 'Failed to update stop loss');
      return false;
    }
  }

  async updateTakeProfit(symbol: string, takeProfit: number): Promise<boolean> {
    try {
      const position = await this.getPosition(symbol);
      if (!position) {
        logger.warn({ symbol }, 'No position found to update TP');
        return false;
      }

      const closeSide = position.side === 'long' ? 'sell' : 'buy';
      await this.client.createOrder(
        symbol,
        'TAKE_PROFIT_MARKET',
        closeSide,
        position.quantity,
        undefined,
        {
          stopPrice: takeProfit,
          reduceOnly: true,
          closePosition: true,
        }
      );

      logger.info({ symbol, takeProfit }, 'Take profit updated');
      return true;
    } catch (error) {
      logger.error({ symbol, takeProfit, error }, 'Failed to update take profit');
      return false;
    }
  }

  // ============================================================================
  // Market Data
  // ============================================================================

  async getCurrentPrice(symbol: string): Promise<number> {
    const ticker = await this.client.fetchTicker(symbol);
    return ticker.last ?? 0;
  }

  async getTicker(symbol: string): Promise<{
    bid: number;
    ask: number;
    last: number;
    volume: number;
  }> {
    const ticker = await this.client.fetchTicker(symbol);
    return {
      bid: ticker.bid ?? 0,
      ask: ticker.ask ?? 0,
      last: ticker.last ?? 0,
      volume: ticker.baseVolume ?? 0,
    };
  }

  // ============================================================================
  // Mapping Helpers
  // ============================================================================

  private mapOrderResult(order: Order): OrderResult {
    return {
      orderId: String(order.id),
      symbol: order.symbol,
      side: order.side as OrderSide,
      type: order.type as 'limit' | 'market',
      status: this.mapOrderStatus(order.status),
      price: order.price ?? 0,
      quantity: order.amount,
      filledQuantity: order.filled ?? 0,
      avgFillPrice: order.average,
      timestamp: order.timestamp ? new Date(order.timestamp) : new Date(),
    };
  }

  private mapOrderStatus(
    status: string | undefined
  ): OrderResult['status'] {
    switch (status) {
      case 'open':
        return 'new';
      case 'closed':
        return 'filled';
      case 'canceled':
        return 'canceled';
      case 'expired':
        return 'canceled';
      case 'rejected':
        return 'rejected';
      default:
        return 'new';
    }
  }

  private mapPosition(pos: CCXTPosition): Position {
    return {
      id: pos.id ?? `${pos.symbol}-${pos.side}`,
      symbol: pos.symbol ?? '',
      side: pos.side === 'short' ? 'short' : 'long',
      entryPrice: pos.entryPrice ?? 0,
      quantity: Math.abs(pos.contracts ?? 0),
      currentPrice: pos.markPrice ?? undefined,
      unrealizedPnl: pos.unrealizedPnl ?? undefined,
      leverage: pos.leverage ?? 1,
      marginMode: pos.marginMode === 'cross' ? 'cross' : 'isolated',
      stopLoss: pos.stopLossPrice ?? undefined,
      takeProfit: pos.takeProfitPrice ?? undefined,
      liquidationPrice: pos.liquidationPrice ?? undefined,
    };
  }
}

/**
 * Factory function to create Binance exchange instance
 */
export function createBinanceExchange(credentials: ExchangeCredentials): IExchange {
  return new BinanceExchange(credentials);
}
