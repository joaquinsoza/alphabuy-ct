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
  private client: InstanceType<typeof ccxt.binanceusdm>;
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
    const free = balance.free as Record<string, number> | undefined;
    const total = balance.total as Record<string, number> | undefined;
    const info = balance.info as Record<string, string> | undefined;

    return {
      currency: 'USDT',
      available: free?.['USDT'] ?? 0,
      total: total?.['USDT'] ?? 0,
      unrealizedPnl: info?.['totalUnrealizedProfit']
        ? parseFloat(info['totalUnrealizedProfit'])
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

    // Round quantity and price to exchange precision
    const roundedQuantity = parseFloat(this.client.amountToPrecision(symbol, quantity));
    const roundedPrice = price ? parseFloat(this.client.priceToPrecision(symbol, price)) : undefined;

    // Check minimum order size
    const market = this.client.market(symbol);
    const minAmount = market.limits?.amount?.min ?? 0;
    // Binance Futures minimum notional is ~100-200 USDT depending on symbol
    // Use 185 USDT as safe default (user confirmed BTC requires ~182 USDT)
    const minCost = market.limits?.cost?.min ?? 185;

    logger.info({
      symbol,
      originalQuantity: quantity,
      roundedQuantity,
      minAmount,
      minCost,
      precision: market.precision,
    }, 'Order size validation');

    // Fetch current price for validation (needed for both market orders and notional check)
    const ticker = await this.client.fetchTicker(symbol);
    const currentPrice = ticker.last ?? 0;
    const estimatedPrice = roundedPrice ?? currentPrice;

    // Calculate the minimum quantity needed to meet notional requirement
    const minQuantityForNotional = minCost / currentPrice;
    const effectiveMinQuantity = Math.max(minAmount, minQuantityForNotional);

    if (roundedQuantity < effectiveMinQuantity) {
      const base = symbol.split('/')[0];
      throw new Error(
        `Quantity ${roundedQuantity} ${base} ($${(roundedQuantity * currentPrice).toFixed(2)}) is below minimum. ` +
        `Need at least ${effectiveMinQuantity.toFixed(6)} ${base} ($${minCost.toFixed(0)}) for ${symbol}.`
      );
    }

    // Check notional value (order value in USDT)
    const orderCost = roundedQuantity * estimatedPrice;

    logger.info({
      symbol,
      side,
      type,
      quantity: roundedQuantity,
      price: roundedPrice,
      orderValue: orderCost.toFixed(2),
      originalQuantity: quantity,
    }, 'Placing order');

    // Build order params
    const orderParams: Record<string, unknown> = {
      reduceOnly: false,
    };

    // Position-attached SL/TP (stopLossPrice/takeProfitPrice) only works for MARKET orders
    // For LIMIT orders, we place SL/TP separately after the order fills
    if (type === 'market') {
      if (stopLoss) {
        orderParams.stopLossPrice = parseFloat(this.client.priceToPrecision(symbol, stopLoss));
        logger.info({ symbol, stopLossPrice: orderParams.stopLossPrice }, 'Attaching stop loss to market order');
      }
      if (takeProfit) {
        orderParams.takeProfitPrice = parseFloat(this.client.priceToPrecision(symbol, takeProfit));
        logger.info({ symbol, takeProfitPrice: orderParams.takeProfitPrice }, 'Attaching take profit to market order');
      }
    } else {
      logger.info({ symbol, stopLoss, takeProfit }, 'Limit order - SL/TP will be placed after fill');
    }

    // Place main order (with SL/TP attached only for market orders)
    const ccxtOrder = await this.client.createOrder(
      symbol,
      type,
      side,
      roundedQuantity,
      roundedPrice,
      orderParams
    );

    return this.mapOrderResult(ccxtOrder);
  }

  private async placeStopLoss(
    symbol: string,
    side: OrderSide,
    quantity: number,
    stopPrice: number,
    useClosePosition: boolean = true
  ): Promise<void> {
    const closeSide = side === 'buy' ? 'sell' : 'buy';

    // Round stop price and quantity to exchange precision
    const roundedStopPrice = parseFloat(this.client.priceToPrecision(symbol, stopPrice));
    const roundedQuantity = parseFloat(this.client.amountToPrecision(symbol, quantity));

    try {
      // For market orders (position exists): use reduceOnly + closePosition
      // For limit orders (no position yet): conditional order without reduceOnly
      const params: Record<string, unknown> = {
        stopPrice: roundedStopPrice,
      };

      if (useClosePosition) {
        // Position exists - use reduceOnly and closePosition
        params.reduceOnly = true;
        params.closePosition = true;
      }
      // For limit orders: no reduceOnly, just a conditional stop order

      await this.client.createOrder(
        symbol,
        'STOP_MARKET',
        closeSide,
        roundedQuantity,
        undefined,
        params
      );
      logger.info({ symbol, stopPrice: roundedStopPrice, useClosePosition }, 'Stop loss placed');
    } catch (error) {
      logger.error({ symbol, stopPrice: roundedStopPrice, error }, 'Failed to place stop loss');
      throw error;
    }
  }

  private async placeTakeProfit(
    symbol: string,
    side: OrderSide,
    quantity: number,
    takeProfitPrice: number,
    useClosePosition: boolean = true
  ): Promise<void> {
    const closeSide = side === 'buy' ? 'sell' : 'buy';

    // Round take profit price and quantity to exchange precision
    const roundedTpPrice = parseFloat(this.client.priceToPrecision(symbol, takeProfitPrice));
    const roundedQuantity = parseFloat(this.client.amountToPrecision(symbol, quantity));

    try {
      // For market orders (position exists): use reduceOnly + closePosition
      // For limit orders (no position yet): conditional order without reduceOnly
      const params: Record<string, unknown> = {
        stopPrice: roundedTpPrice,
      };

      if (useClosePosition) {
        // Position exists - use reduceOnly and closePosition
        params.reduceOnly = true;
        params.closePosition = true;
      }
      // For limit orders: no reduceOnly, just a conditional TP order

      await this.client.createOrder(
        symbol,
        'TAKE_PROFIT_MARKET',
        closeSide,
        roundedQuantity,
        undefined,
        params
      );
      logger.info({ symbol, takeProfitPrice: roundedTpPrice, useClosePosition }, 'Take profit placed');
    } catch (error) {
      logger.error({ symbol, takeProfitPrice: roundedTpPrice, error }, 'Failed to place take profit');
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
    return orders.map((o: Order) => this.mapOrderResult(o));
  }

  // ============================================================================
  // Position Operations
  // ============================================================================

  async getPositions(): Promise<Position[]> {
    const positions = await this.client.fetchPositions();
    return positions
      .filter((p: CCXTPosition) => parseFloat(String(p.contracts ?? 0)) > 0)
      .map((p: CCXTPosition) => this.mapPosition(p));
  }

  async getPosition(symbol: string): Promise<Position | null> {
    const positions = await this.client.fetchPositions([symbol]);
    const position = positions.find(
      (p: CCXTPosition) => p.symbol === symbol && parseFloat(String(p.contracts ?? 0)) > 0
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
      // Get current position to determine side and quantity
      const position = await this.getPosition(symbol);
      if (!position) {
        logger.warn({ symbol }, 'No position found to update SL');
        return false;
      }

      // Get current price for validation
      const currentPrice = await this.getCurrentPrice(symbol);

      // Round stop price to exchange precision
      const roundedStopPrice = parseFloat(this.client.priceToPrecision(symbol, stopLoss));
      const closeSide = position.side === 'long' ? 'sell' : 'buy';

      // Validate: For LONG, SL must be BELOW current price. For SHORT, SL must be ABOVE.
      const isValidSL = position.side === 'long'
        ? roundedStopPrice < currentPrice
        : roundedStopPrice > currentPrice;

      logger.info({
        symbol,
        newStopLoss: roundedStopPrice,
        currentPrice,
        positionSide: position.side,
        closeSide,
        isValidSL,
        quantity: position.quantity,
      }, 'Attempting to update stop loss');

      if (!isValidSL) {
        logger.error({
          symbol,
          stopLoss: roundedStopPrice,
          currentPrice,
          positionSide: position.side,
        }, 'Invalid SL: For LONG, SL must be below current price. For SHORT, SL must be above.');
        return false;
      }

      // NOTE: We don't cancel existing orders here because cancelAllOrders would
      // also cancel pending limit orders for this symbol. Multiple STOP_MARKET
      // orders are allowed - old ones become invalid when position closes.

      // Place new stop loss as STOP_MARKET (closePosition implies reduceOnly)
      await this.client.createOrder(
        symbol,
        'STOP_MARKET',
        closeSide,
        position.quantity,
        undefined,
        {
          stopPrice: roundedStopPrice,
          closePosition: true,
        }
      );

      logger.info({ symbol, stopLoss: roundedStopPrice, side: closeSide }, 'Stop loss updated');
      return true;
    } catch (error: unknown) {
      // Extract detailed error info from CCXT
      const ccxtError = error as { message?: string; name?: string; info?: unknown };
      logger.error({
        symbol,
        stopLoss,
        errorName: ccxtError.name,
        errorMessage: ccxtError.message,
        errorInfo: ccxtError.info,
      }, 'Failed to update stop loss');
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

      // Cancel all orders first (to remove existing TP)
      await this.client.cancelAllOrders(symbol);

      const roundedTpPrice = parseFloat(this.client.priceToPrecision(symbol, takeProfit));
      const closeSide = position.side === 'long' ? 'sell' : 'buy';

      await this.client.createOrder(
        symbol,
        'TAKE_PROFIT_MARKET',
        closeSide,
        position.quantity,
        undefined,
        {
          stopPrice: roundedTpPrice,
          reduceOnly: true,
          closePosition: true,
        }
      );

      logger.info({ symbol, takeProfit: roundedTpPrice }, 'Take profit updated');
      return true;
    } catch (error) {
      logger.error({ symbol, takeProfit, error }, 'Failed to update take profit');
      return false;
    }
  }

  async placeStopLossOrder(symbol: string, stopPrice: number): Promise<boolean> {
    try {
      const position = await this.getPosition(symbol);
      if (!position) {
        logger.warn({ symbol }, 'No position found to place SL');
        return false;
      }

      const roundedStopPrice = parseFloat(this.client.priceToPrecision(symbol, stopPrice));
      const closeSide = position.side === 'long' ? 'sell' : 'buy';

      // Get current price for validation logging
      const currentPrice = await this.getCurrentPrice(symbol);

      // Validate SL price: LONG needs SL below current, SHORT needs SL above current
      const isValidSL = position.side === 'long'
        ? roundedStopPrice < currentPrice
        : roundedStopPrice > currentPrice;

      logger.info({
        symbol,
        stopPrice: roundedStopPrice,
        currentPrice,
        positionSide: position.side,
        closeSide,
        quantity: position.quantity,
        isValidSL,
      }, 'Attempting to place STOP_MARKET order');

      if (!isValidSL) {
        logger.error({
          symbol,
          stopPrice: roundedStopPrice,
          currentPrice,
          positionSide: position.side,
          reason: position.side === 'long'
            ? `LONG position requires SL (${roundedStopPrice}) < current price (${currentPrice})`
            : `SHORT position requires SL (${roundedStopPrice}) > current price (${currentPrice})`,
        }, 'Invalid stop loss price - would trigger immediately');
        return false;
      }

      await this.client.createOrder(
        symbol,
        'STOP_MARKET',
        closeSide,
        position.quantity,
        undefined,
        {
          stopPrice: roundedStopPrice,
          reduceOnly: true,
          closePosition: true,
        }
      );

      logger.info({ symbol, stopPrice: roundedStopPrice, side: closeSide }, 'Stop loss order placed');
      return true;
    } catch (error: unknown) {
      // Extract detailed error info from CCXT
      const ccxtError = error as { message?: string; name?: string; info?: unknown };
      logger.error({
        symbol,
        stopPrice,
        errorName: ccxtError.name,
        errorMessage: ccxtError.message,
        errorInfo: ccxtError.info,
      }, 'Failed to place stop loss order');
      return false;
    }
  }

  async placeTakeProfitOrder(symbol: string, takeProfitPrice: number): Promise<boolean> {
    try {
      const position = await this.getPosition(symbol);
      if (!position) {
        logger.warn({ symbol }, 'No position found to place TP');
        return false;
      }

      const roundedTpPrice = parseFloat(this.client.priceToPrecision(symbol, takeProfitPrice));
      const closeSide = position.side === 'long' ? 'sell' : 'buy';

      await this.client.createOrder(
        symbol,
        'TAKE_PROFIT_MARKET',
        closeSide,
        position.quantity,
        undefined,
        {
          stopPrice: roundedTpPrice,
          reduceOnly: true,
          closePosition: true,
        }
      );

      logger.info({ symbol, takeProfitPrice: roundedTpPrice, side: closeSide }, 'Take profit order placed');
      return true;
    } catch (error) {
      logger.error({ symbol, takeProfitPrice, error }, 'Failed to place take profit order');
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
