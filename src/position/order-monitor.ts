import { createLogger } from '../core/logger.js';
import { getPositionRepository, type PositionRepository } from '../database/repositories/position-repository.js';
import type { BinanceExchange } from '../exchange/binance/client.js';
import type { TelegramNotifier } from '../telegram/notifier.js';
import type { RiskConfig } from '../core/types.js';

const logger = createLogger('order-monitor');

// Poll interval in milliseconds
const POLL_INTERVAL_MS = 5000; // 5 seconds

/**
 * Order Monitor Service
 *
 * Polls for order fills and:
 * - Places SL/TP when limit orders fill
 * - Sends Telegram notifications
 * - Updates position status in database
 */
export class OrderMonitor {
  private exchange: BinanceExchange;
  private notifier: TelegramNotifier;
  private repository: PositionRepository;
  private riskConfig: RiskConfig;
  private running = false;
  private pollInterval: NodeJS.Timeout | null = null;

  constructor(
    exchange: BinanceExchange,
    notifier: TelegramNotifier,
    riskConfig: RiskConfig
  ) {
    this.exchange = exchange;
    this.notifier = notifier;
    this.riskConfig = riskConfig;
    this.repository = getPositionRepository();
  }

  /**
   * Start monitoring orders
   */
  start(): void {
    if (this.running) {
      logger.warn('Order monitor already running');
      return;
    }

    this.running = true;
    this.pollInterval = setInterval(() => {
      this.checkPendingOrders().catch((error) => {
        logger.error({ error }, 'Error checking pending orders');
      });
    }, POLL_INTERVAL_MS);

    logger.info({ pollInterval: POLL_INTERVAL_MS }, 'Order monitor started');
  }

  /**
   * Stop monitoring
   */
  stop(): void {
    this.running = false;
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    logger.info('Order monitor stopped');
  }

  /**
   * Check all pending orders for fills
   */
  private async checkPendingOrders(): Promise<void> {
    const pendingPositions = await this.repository.getByStatus('pending');

    if (pendingPositions.length === 0) {
      return;
    }

    logger.debug({ count: pendingPositions.length }, 'Checking pending orders');

    for (const position of pendingPositions) {
      try {
        await this.checkOrderStatus(position);
      } catch (error) {
        logger.error({ positionId: position.id, error }, 'Error checking order status');
      }
    }
  }

  /**
   * Check status of a single order
   */
  private async checkOrderStatus(position: {
    id: string;
    exchangeOrderId?: string;
    symbol: string;
    side: 'buy' | 'sell';
    quantity: number;
    entryPrice: number;
    currentStopLoss: number;
    takeProfit?: number;
  }): Promise<void> {
    if (!position.exchangeOrderId) {
      logger.warn({ positionId: position.id }, 'Position has no exchange order ID');
      return;
    }

    // First check if a position exists on the exchange for this symbol
    // This is more reliable than order status for detecting fills
    const exchangePosition = await this.exchange.getPosition(position.symbol);

    if (exchangePosition && exchangePosition.quantity > 0) {
      // Position exists - order must have filled
      logger.info({
        positionId: position.id,
        symbol: position.symbol,
        exchangeQty: exchangePosition.quantity,
        entryPrice: exchangePosition.entryPrice,
      }, 'Position found on exchange - order filled!');

      await this.handleOrderFill(position, exchangePosition.entryPrice);
      return;
    }

    // No position - check order status
    const order = await this.exchange.getOrder(position.exchangeOrderId, position.symbol);

    if (!order) {
      logger.warn({ orderId: position.exchangeOrderId }, 'Order not found on exchange');
      return;
    }

    // Log full order details for debugging
    logger.debug({
      positionId: position.id,
      orderId: position.exchangeOrderId,
      orderStatus: order.status,
      filledQty: order.filledQuantity,
      totalQty: order.quantity,
      avgFillPrice: order.avgFillPrice,
    }, 'Order status check');

    // Check if order is filled (but no position - might be closed already)
    if (order.status === 'filled') {
      logger.info({
        positionId: position.id,
        orderId: position.exchangeOrderId,
        symbol: position.symbol,
        fillPrice: order.avgFillPrice,
      }, 'Order shows filled but no position - might have been closed');

      // Mark as active anyway, sync will fix it if needed
      await this.repository.update(position.id, {
        status: 'active',
        filledAt: new Date(),
      });
    } else if (order.status === 'canceled' || order.status === 'rejected') {
      // Order was cancelled/rejected - update position status
      await this.repository.update(position.id, {
        status: 'cancelled',
        notes: `Order ${order.status} on exchange`,
      });
      logger.info({ positionId: position.id, status: order.status }, 'Order cancelled/rejected, position updated');
    } else if (order.status === 'new') {
      // Order still pending - nothing to do
      logger.debug({ positionId: position.id }, 'Order still pending');
    }
  }

  /**
   * Handle a filled order - update status, place SL/TP, and notify
   * For limit orders, SL/TP must be placed after fill (can't attach to unfilled orders)
   */
  private async handleOrderFill(
    position: {
      id: string;
      symbol: string;
      side: 'buy' | 'sell';
      quantity: number;
      entryPrice: number;
      currentStopLoss: number;
      takeProfit?: number;
    },
    fillPrice: number
  ): Promise<void> {
    // Update position to active
    await this.repository.update(position.id, {
      status: 'active',
      entryPrice: fillPrice, // Update with actual fill price
      filledAt: new Date(),
    });

    // Calculate TP (should already be set in database, but recalculate if missing)
    const takeProfit = position.takeProfit ?? this.calculateTakeProfit(fillPrice, position.currentStopLoss, position.side);

    // Place SL/TP as conditional orders now that the position exists
    try {
      await this.placeSLTP(position.symbol, position.currentStopLoss, takeProfit);
      logger.info({
        positionId: position.id,
        symbol: position.symbol,
        fillPrice,
        stopLoss: position.currentStopLoss,
        takeProfit,
      }, 'Position filled - SL/TP placed');
    } catch (error) {
      logger.error({ error, positionId: position.id }, 'Failed to place SL/TP after fill');
      await this.notifier.error('SL/TP Failed', `Position filled but failed to place SL/TP: ${error instanceof Error ? error.message : String(error)}`);
    }

    // Send Telegram notification
    await this.notifier.orderFilled({
      orderId: position.id,
      symbol: position.symbol,
      side: position.side,
      type: 'limit',
      status: 'filled',
      price: fillPrice,
      quantity: position.quantity,
      filledQuantity: position.quantity,
      avgFillPrice: fillPrice,
      timestamp: new Date(),
    });

    // Send position opened notification with SL/TP info
    const rrRatio = this.calculateRiskReward(fillPrice, position.currentStopLoss, takeProfit, position.side);
    await this.notifier.send(
      `<b>✅ Position Opened</b>\n\n` +
      `<b>Symbol:</b> ${position.symbol}\n` +
      `<b>Side:</b> ${position.side.toUpperCase()}\n` +
      `<b>Entry:</b> $${fillPrice.toFixed(2)}\n` +
      `<b>Quantity:</b> ${position.quantity}\n` +
      `<b>Stop Loss:</b> $${position.currentStopLoss.toFixed(2)}\n` +
      `<b>Take Profit:</b> $${takeProfit?.toFixed(2) ?? 'Not set'}\n\n` +
      `<b>Risk/Reward:</b> 1:${rrRatio.toFixed(1)}`
    );
  }

  /**
   * Place SL and TP conditional orders for a filled position
   */
  private async placeSLTP(
    symbol: string,
    stopLoss: number,
    takeProfit?: number
  ): Promise<void> {
    // Place stop loss as STOP_MARKET order
    const slPlaced = await this.exchange.placeStopLossOrder(symbol, stopLoss);
    if (!slPlaced) {
      throw new Error('Failed to place stop loss order');
    }

    // Place take profit as TAKE_PROFIT_MARKET order
    if (takeProfit) {
      const tpPlaced = await this.exchange.placeTakeProfitOrder(symbol, takeProfit);
      if (!tpPlaced) {
        logger.warn({ symbol, takeProfit }, 'Failed to place take profit order');
      }
    }
  }

  /**
   * Calculate take profit based on risk/reward ratio
   * Default: 1.5x the risk (SL distance)
   */
  private calculateTakeProfit(
    entryPrice: number,
    stopLoss: number,
    side: 'buy' | 'sell',
    riskRewardRatio: number = 1.5
  ): number {
    const slDistance = Math.abs(entryPrice - stopLoss);
    const tpDistance = slDistance * riskRewardRatio;

    if (side === 'buy') {
      return entryPrice + tpDistance;
    } else {
      return entryPrice - tpDistance;
    }
  }

  /**
   * Calculate risk/reward ratio
   */
  private calculateRiskReward(
    entryPrice: number,
    stopLoss: number,
    takeProfit: number | null | undefined,
    side: 'buy' | 'sell'
  ): number {
    if (!takeProfit) return 0;

    const slDistance = Math.abs(entryPrice - stopLoss);
    const tpDistance = Math.abs(takeProfit - entryPrice);

    return tpDistance / slDistance;
  }
}

/**
 * Create order monitor instance
 */
export function createOrderMonitor(
  exchange: BinanceExchange,
  notifier: TelegramNotifier,
  riskConfig: RiskConfig
): OrderMonitor {
  return new OrderMonitor(exchange, notifier, riskConfig);
}
