import crypto from 'crypto';
import type {
  ExchangeCredentials,
  OrderRequest,
  OrderResult,
  Position,
  AccountBalance,
  MarginMode,
} from '../../core/types.js';
import { createLogger } from '../../core/logger.js';

const logger = createLogger('binance-exchange');

/**
 * Binance Futures Raw API Response Types
 */
interface BinancePositionRisk {
  symbol: string;
  positionAmt: string;
  entryPrice: string;
  breakEvenPrice: string;
  markPrice: string;
  unRealizedProfit: string;
  liquidationPrice: string;
  leverage: string;
  maxNotionalValue: string;
  marginType: string;
  isolatedMargin: string;
  isAutoAddMargin: string;
  positionSide: string;
  notional: string;
  isolatedWallet: string;
  updateTime: number;
}

interface BinanceOrder {
  orderId: number;
  symbol: string;
  status: string;
  clientOrderId: string;
  price: string;
  avgPrice: string;
  origQty: string;
  executedQty: string;
  cumQuote: string;
  timeInForce: string;
  type: string;
  reduceOnly: boolean;
  closePosition: boolean;
  side: string;
  positionSide: string;
  stopPrice: string;
  workingType: string;
  priceProtect: boolean;
  origType: string;
  time: number;
  updateTime: number;
}

interface BinanceBalance {
  accountAlias: string,       // unique account code
  asset: string,  	          // asset name
  balance: string,            // wallet balance
  crossWalletBalance: string, // crossed wallet balance
  crossUnPnl: string,         // unrealized profit of crossed positions
  availableBalance: string,   // available balance
  maxWithdrawAmount: string,  // maximum amount for transfer out
  marginAvailable: boolean,   // whether the asset can be used as margin in Multi-Assets mode
  updateTime: number
}

/**
 * Binance Futures implementation using native API
 *
 * Phase 1: Only getPositions() and getOpenOrders() are implemented.
 * Other methods throw "Not implemented" and will be added incrementally.
 */
export class BinanceExchange {
  readonly name = 'binance';
  private apiKey: string;
  private apiSecret: string;
  private baseUrl: string;
  private connected = false;

  constructor(credentials: ExchangeCredentials) {
    this.apiKey = credentials.apiKey;
    this.apiSecret = credentials.apiSecret;

    // Use testnet or mainnet URL
    this.baseUrl = credentials.testnet
      ? 'https://demo-fapi.binance.com'
      : 'https://fapi.binance.com';

    logger.info({ testnet: credentials.testnet ?? false }, 'Binance client initialized');
  }

  // ============================================================================
  // API Signing Utilities
  // ============================================================================

  private sign(queryString: string): string {
    return crypto
      .createHmac('sha256', this.apiSecret)
      .update(queryString)
      .digest('hex');
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    endpoint: string,
    params: Record<string, string | number | boolean> = {},
    signed = true
  ): Promise<T> {
    const url = new URL(endpoint, this.baseUrl);

    if (signed) {
      params.timestamp = Date.now();
    }

    const queryString = Object.entries(params)
      .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
      .join('&');

    let fullQuery = queryString;
    if (signed) {
      const signature = this.sign(queryString);
      fullQuery = `${queryString}&signature=${signature}`;
    }

    if (method === 'GET' || method === 'DELETE') {
      url.search = fullQuery;
    }

    const options: RequestInit = {
      method,
      headers: {
        'X-MBX-APIKEY': this.apiKey,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
    };

    if (method === 'POST') {
      options.body = fullQuery;
    }

    const response = await fetch(url.toString(), options);
    const data = await response.json();

    if (!response.ok) {
      const errorData = data as { msg?: string; code?: number };
      logger.error({ endpoint, status: response.status, error: errorData }, 'API request failed');
      throw new Error(`Binance API error: ${errorData.msg || JSON.stringify(errorData)}`);
    }

    return data as T;
  }

  // ============================================================================
  // Connection
  // ============================================================================

  async connect(): Promise<void> {
    try {
      // Test connection by fetching account info
      await this.request('GET', '/fapi/v2/balance');
      this.connected = true;
      logger.info('Connected to Binance Futures');
    } catch (error) {
      logger.error({ error }, 'Failed to connect to Binance');
      throw error;
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  // ============================================================================
  // Account Operations (Phase 2+)
  // ============================================================================

  async getBalance(): Promise<AccountBalance> {
    const balances = await this.request<BinanceBalance[]>('GET', '/fapi/v3/balance');
    const usdt = balances.find((b) => b.asset === 'USDT');

    return {
      currency: 'USDT',
      available: parseFloat(usdt?.availableBalance ?? '0'),
      total: parseFloat(usdt?.balance ?? '0'),
      unrealizedPnl: parseFloat(usdt?.crossUnPnl ?? '0'),
    };
  }

  async setLeverage(symbol: string, leverage: number): Promise<void> {
    try {
      await this.request('POST', '/fapi/v1/leverage', {
        symbol: this.toApiSymbol(symbol),
        leverage,
      });
      logger.debug({ symbol, leverage }, 'Leverage set');
    } catch (error) {
      // Binance may return error if leverage is already set
      logger.warn({ symbol, leverage, error }, 'Failed to set leverage (may already be set)');
    }
  }

  async setMarginMode(symbol: string, mode: MarginMode): Promise<void> {
    try {
      await this.request('POST', '/fapi/v1/marginType', {
        symbol: this.toApiSymbol(symbol),
        marginType: mode === 'isolated' ? 'ISOLATED' : 'CROSSED',
      });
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
    const { symbol, side, type, quantity, price, stopLoss, takeProfit, leverage, marginMode } = order;

    // Set leverage and margin mode if specified
    if (leverage) {
      await this.setLeverage(symbol, leverage);
    }
    if (marginMode) {
      await this.setMarginMode(symbol, marginMode);
    }

    const apiSymbol = this.toApiSymbol(symbol);

    // Round quantity and price to Binance precision
    // TODO: Fetch actual precision from exchange info - for now use defaults
    // ETH: qty=3 decimals, price=2 decimals | BTC: qty=3 decimals, price=1 decimal
    const qtyPrecision = apiSymbol.startsWith('BTC') ? 3 : 3;
    const pricePrecision = apiSymbol.startsWith('BTC') ? 1 : 2;
    const roundedPrice = price ? Math.round(price * 10 ** pricePrecision) / 10 ** pricePrecision : undefined;

    // Binance minimum notional is 100 USDT for futures
    const MIN_NOTIONAL = 100;
    const effectivePrice = roundedPrice || price || 0;

    // Calculate rounded quantity, ensuring it meets minimum notional
    let roundedQty = Math.floor(quantity * 10 ** qtyPrecision) / 10 ** qtyPrecision;
    const notional = roundedQty * effectivePrice;

    if (notional < MIN_NOTIONAL && effectivePrice > 0) {
      // Increase quantity to meet minimum notional
      const minQty = Math.ceil((MIN_NOTIONAL / effectivePrice) * 10 ** qtyPrecision) / 10 ** qtyPrecision;
      logger.warn({
        symbol,
        originalQty: roundedQty,
        minQty,
        notional,
        minNotional: MIN_NOTIONAL,
      }, 'Quantity below minimum notional, adjusting to minimum');
      roundedQty = minQty;
    }

    // Build order params
    const params: Record<string, string | number | boolean> = {
      symbol: apiSymbol,
      side: side.toUpperCase(),
      type: type.toUpperCase(),
      quantity: roundedQty,
    };

    // Add price for limit orders
    if (type === 'limit' && roundedPrice) {
      params.price = roundedPrice;
      params.timeInForce = 'GTC';
    }

    logger.info({ symbol, side, type, quantity: roundedQty, price: roundedPrice }, 'Placing order');

    // Place main order
    const result = await this.request<{
      orderId: number;
      symbol: string;
      status: string;
      side: string;
      type: string;
      price: string;
      origQty: string;
      executedQty: string;
      avgPrice: string;
      time: number;
    }>('POST', '/fapi/v1/order', params);

    logger.info({ orderId: result.orderId, symbol: result.symbol }, 'Order placed');

    // Place SL/TP if specified (only for market orders where position exists immediately)
    if (type === 'market') {
      if (stopLoss) {
        await this.placeStopLossOrder(symbol, stopLoss);
      }
      if (takeProfit) {
        await this.placeTakeProfitOrder(symbol, takeProfit);
      }
    }

    return {
      orderId: String(result.orderId),
      symbol: this.toUnifiedSymbol(result.symbol),
      side: result.side.toLowerCase() as 'buy' | 'sell',
      type: result.type.toLowerCase() as 'limit' | 'market',
      status: this.mapOrderStatus(result.status),
      price: parseFloat(result.price) || price || 0,
      quantity: parseFloat(result.origQty),
      filledQuantity: parseFloat(result.executedQty),
      avgFillPrice: parseFloat(result.avgPrice) || undefined,
      timestamp: new Date(result.time),
    };
  }

  async cancelOrder(_orderId: string, _symbol: string): Promise<boolean> {
    throw new Error('Not implemented yet - Phase 2');
  }

  async cancelAllOrders(_symbol: string): Promise<number> {
    throw new Error('Not implemented yet - Phase 2');
  }

  async getOrder(_orderId: string, _symbol: string): Promise<OrderResult | null> {
    throw new Error('Not implemented yet - Phase 2');
  }

  // ============================================================================
  // Phase 1: getOpenOrders - IMPLEMENTED
  // ============================================================================

  async getOpenOrders(symbol?: string): Promise<OrderResult[]> {
    const orders = await this.fetchOpenOrdersInternal(symbol);
    // Strip rawType for public interface
    return orders.map(({ rawType: _, ...rest }) => rest);
  }

  /**
   * Internal method that returns orders with rawType for SL/TP detection
   */
  private async fetchOpenOrdersInternal(symbol?: string): Promise<(OrderResult & { rawType: string })[]> {
    const params: Record<string, string> = {};
    if (symbol) {
      // Convert unified format (ETH/USDT:USDT) to Binance format (ETHUSDT)
      params.symbol = this.toApiSymbol(symbol);
    }

    const orders = await this.request<BinanceOrder[]>('GET', '/fapi/v1/openOrders', params);

    logger.debug({ count: orders.length, symbol }, 'Fetched open orders');

    return orders.map((o) => this.mapOrder(o));
  }

  // ============================================================================
  // Phase 1: getPositions - IMPLEMENTED
  // ============================================================================

  async getPositions(): Promise<Position[]> {
    const positions = await this.request<BinancePositionRisk[]>('GET', '/fapi/v2/positionRisk');

    // Filter to only positions with non-zero amount
    const activePositions = positions.filter((p) => parseFloat(p.positionAmt) !== 0);

    logger.debug({ count: activePositions.length }, 'Fetched positions');

    // For each position, get its SL/TP from algo orders
    const results: Position[] = [];
    for (const pos of activePositions) {
      const symbol = this.toUnifiedSymbol(pos.symbol);
      const { stopLoss, takeProfit } = await this.getAlgoOrderPrices(pos.symbol);

      results.push(this.mapPosition(pos, stopLoss, takeProfit));
    }

    return results;
  }

  async getPosition(symbol: string): Promise<Position | null> {
    const apiSymbol = this.toApiSymbol(symbol);
    const positions = await this.request<BinancePositionRisk[]>(
      'GET',
      '/fapi/v2/positionRisk',
      { symbol: apiSymbol }
    );

    const position = positions.find((p) => parseFloat(p.positionAmt) !== 0);
    if (!position) return null;

    const { stopLoss, takeProfit } = await this.getAlgoOrderPrices(apiSymbol);

    return this.mapPosition(position, stopLoss, takeProfit);
  }

  /**
   * Get SL/TP prices from algo orders for a symbol
   */
  private async getAlgoOrderPrices(apiSymbol: string): Promise<{ stopLoss?: number; takeProfit?: number }> {
    try {
      const algoOrders = await this.request<Array<{
        algoId: number;
        symbol: string;
        side: string;
        orderType: string;
        triggerPrice: string;
        algoStatus: string;
      }>>('GET', '/fapi/v1/openAlgoOrders', { symbol: apiSymbol });

      const slOrder = algoOrders.find((o) => o.orderType === 'STOP_MARKET' && o.algoStatus === 'NEW');
      const tpOrder = algoOrders.find((o) => o.orderType === 'TAKE_PROFIT_MARKET' && o.algoStatus === 'NEW');

      return {
        stopLoss: slOrder ? parseFloat(slOrder.triggerPrice) : undefined,
        takeProfit: tpOrder ? parseFloat(tpOrder.triggerPrice) : undefined,
      };
    } catch (error) {
      logger.warn({ apiSymbol, error }, 'Failed to fetch algo orders for position');
      return {};
    }
  }

  // ============================================================================
  // Position Operations (Phase 2+)
  // ============================================================================

  async closePosition(_symbol: string, _quantity?: number): Promise<OrderResult> {
    throw new Error('Not implemented yet - Phase 2');
  }

  async updateStopLoss(_symbol: string, _stopLoss: number): Promise<boolean> {
    throw new Error('Not implemented yet - Phase 2');
  }

  async updateTakeProfit(_symbol: string, _takeProfit: number): Promise<boolean> {
    throw new Error('Not implemented yet - Phase 2');
  }

  async placeStopLossOrder(symbol: string, stopPrice: number): Promise<boolean> {
    try {
      const position = await this.getPosition(symbol);
      if (!position) {
        logger.warn({ symbol }, 'No position found to place SL');
        return false;
      }

      const apiSymbol = this.toApiSymbol(symbol);
      const closeSide = position.side === 'long' ? 'SELL' : 'BUY';

      // Cancel existing SL algo order if present
      await this.cancelExistingAlgoOrder(apiSymbol, 'STOP_MARKET', closeSide);

      // Round stop price to proper precision
      const pricePrecision = apiSymbol.startsWith('BTC') ? 1 : 2;
      const roundedStopPrice = Math.round(stopPrice * 10 ** pricePrecision) / 10 ** pricePrecision;

      // Use the new Algo Order endpoint for conditional orders
      await this.request('POST', '/fapi/v1/algoOrder', {
        algoType: 'CONDITIONAL',
        symbol: apiSymbol,
        side: closeSide,
        type: 'STOP_MARKET',
        triggerPrice: roundedStopPrice,
        closePosition: 'true',
        workingType: 'MARK_PRICE',
      });

      logger.info({
        symbol: apiSymbol,
        triggerPrice: roundedStopPrice,
        side: closeSide,
      }, 'Stop loss order placed via Algo API');
      return true;
    } catch (error) {
      logger.error({ symbol, stopPrice, error }, 'Failed to place stop loss order');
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

      const apiSymbol = this.toApiSymbol(symbol);
      const closeSide = position.side === 'long' ? 'SELL' : 'BUY';

      // Cancel existing TP algo order if present
      await this.cancelExistingAlgoOrder(apiSymbol, 'TAKE_PROFIT_MARKET', closeSide);

      // Round prices to proper precision
      const pricePrecision = apiSymbol.startsWith('BTC') ? 1 : 2;
      const roundedTpPrice = Math.round(takeProfitPrice * 10 ** pricePrecision) / 10 ** pricePrecision;

      // Use the new Algo Order endpoint for conditional orders
      await this.request('POST', '/fapi/v1/algoOrder', {
        algoType: 'CONDITIONAL',
        symbol: apiSymbol,
        side: closeSide,
        type: 'TAKE_PROFIT_MARKET',
        triggerPrice: roundedTpPrice,
        closePosition: 'true',
        workingType: 'MARK_PRICE',
      });

      logger.info({
        symbol: apiSymbol,
        triggerPrice: roundedTpPrice,
        side: closeSide,
      }, 'Take profit order placed via Algo API');
      return true;
    } catch (error) {
      logger.error({ symbol, takeProfitPrice, error }, 'Failed to place take profit order');
      return false;
    }
  }

  /**
   * Cancel existing algo order of a specific type for a symbol
   */
  private async cancelExistingAlgoOrder(
    apiSymbol: string,
    orderType: 'STOP_MARKET' | 'TAKE_PROFIT_MARKET',
    side: 'BUY' | 'SELL'
  ): Promise<void> {
    try {
      // Query open algo orders for this symbol
      const algoOrders = await this.request<Array<{
        algoId: number;
        symbol: string;
        side: string;
        orderType: string;
        algoStatus: string;
      }>>('GET', '/fapi/v1/openAlgoOrders', { symbol: apiSymbol });

      // Find matching order (same symbol, side, and type)
      const existingOrder = algoOrders.find(
        (o) => o.orderType === orderType && o.side === side && o.algoStatus === 'NEW'
      );

      if (existingOrder) {
        logger.info({
          symbol: apiSymbol,
          algoId: existingOrder.algoId,
          orderType,
        }, 'Canceling existing algo order');

        await this.request('DELETE', '/fapi/v1/algoOrder', {
          algoId: existingOrder.algoId,
        });

        logger.info({
          symbol: apiSymbol,
          algoId: existingOrder.algoId,
        }, 'Existing algo order canceled');
      }
    } catch (error) {
      // Log but don't fail - we'll try to place the new order anyway
      logger.warn({ apiSymbol, orderType, error }, 'Failed to cancel existing algo order');
    }
  }

  // ============================================================================
  // Market Data (Phase 2+)
  // ============================================================================

  async getCurrentPrice(_symbol: string): Promise<number> {
    throw new Error('Not implemented yet - Phase 2');
  }

  async getTicker(_symbol: string): Promise<{
    bid: number;
    ask: number;
    last: number;
    volume: number;
  }> {
    throw new Error('Not implemented yet - Phase 2');
  }

  // ============================================================================
  // Symbol Conversion Utilities
  // ============================================================================

  /**
   * Convert unified symbol format to Binance API format
   * ETH/USDT:USDT -> ETHUSDT
   * BTC/USDT:USDT -> BTCUSDT
   */
  private toApiSymbol(unified: string): string {
    return unified.replace('/', '').replace(':USDT', '');
  }

  /**
   * Convert Binance API format to unified symbol format
   * ETHUSDT -> ETH/USDT:USDT
   * BTCUSDT -> BTC/USDT:USDT
   */
  private toUnifiedSymbol(apiSymbol: string): string {
    // Remove USDT suffix, add back in unified format
    const base = apiSymbol.replace(/USDT$/, '');
    return `${base}/USDT:USDT`;
  }

  // ============================================================================
  // Mapping Helpers
  // ============================================================================

  private mapOrder(order: BinanceOrder): OrderResult & { rawType: string } {
    return {
      orderId: String(order.orderId),
      symbol: this.toUnifiedSymbol(order.symbol),
      side: order.side.toLowerCase() as 'buy' | 'sell',
      type: this.mapOrderType(order.type),
      status: this.mapOrderStatus(order.status),
      price: parseFloat(order.stopPrice) || parseFloat(order.price) || 0,
      quantity: parseFloat(order.origQty),
      filledQuantity: parseFloat(order.executedQty),
      avgFillPrice: parseFloat(order.avgPrice) || undefined,
      timestamp: new Date(order.time),
      rawType: order.type, // Keep original Binance type for SL/TP detection
    };
  }

  private mapOrderType(type: string): 'limit' | 'market' {
    switch (type) {
      case 'LIMIT':
        return 'limit';
      case 'MARKET':
      case 'STOP_MARKET':
      case 'TAKE_PROFIT_MARKET':
        return 'market';
      default:
        return 'limit';
    }
  }

  private mapOrderStatus(status: string): OrderResult['status'] {
    switch (status) {
      case 'NEW':
        return 'new';
      case 'FILLED':
        return 'filled';
      case 'PARTIALLY_FILLED':
        return 'partially_filled';
      case 'CANCELED':
        return 'canceled';
      case 'EXPIRED':
        return 'canceled';
      case 'REJECTED':
        return 'rejected';
      default:
        return 'new';
    }
  }

  private mapPosition(pos: BinancePositionRisk, stopLoss?: number, takeProfit?: number): Position {
    const quantity = parseFloat(pos.positionAmt);
    const side = quantity > 0 ? 'long' : 'short';

    return {
      id: `${pos.symbol}-${side}`,
      symbol: this.toUnifiedSymbol(pos.symbol),
      side,
      entryPrice: parseFloat(pos.entryPrice),
      quantity: Math.abs(quantity),
      currentPrice: parseFloat(pos.markPrice),
      unrealizedPnl: parseFloat(pos.unRealizedProfit),
      leverage: parseInt(pos.leverage, 10),
      marginMode: pos.marginType === 'cross' ? 'cross' : 'isolated',
      stopLoss,
      takeProfit,
      liquidationPrice: parseFloat(pos.liquidationPrice),
    };
  }
}

/**
 * Factory function to create Binance exchange instance
 */
export function createBinanceExchange(credentials: ExchangeCredentials): BinanceExchange {
  return new BinanceExchange(credentials);
}
