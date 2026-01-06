import { createLogger } from '../core/logger.js';
import { mapInstrumentToSymbol } from '../parser/signal-parser.js';
import { getPositionRepository, type PositionRepository } from '../database/repositories/position-repository.js';
import type { IExchange } from '../exchange/interface.js';
import type { RiskCalculator } from '../risk/calculator.js';
import type { TelegramNotifier } from '../telegram/notifier.js';
import type {
  TradingSignal,
  StopLossUpdate,
  PositionClose,
  PendingOrdersSummary,
  TrackedPosition,
  RiskConfig,
} from '../core/types.js';

const logger = createLogger('position-manager');

/**
 * Position Manager
 *
 * Central coordinator for all trading operations:
 * - Process incoming signals
 * - Place/cancel orders
 * - Update stop losses
 * - Track position state
 */
export class PositionManager {
  private exchange: IExchange;
  private riskCalculator: RiskCalculator;
  private notifier: TelegramNotifier;
  private repository: PositionRepository;
  private riskConfig: RiskConfig;

  constructor(
    exchange: IExchange,
    riskCalculator: RiskCalculator,
    notifier: TelegramNotifier,
    riskConfig: RiskConfig
  ) {
    this.exchange = exchange;
    this.riskCalculator = riskCalculator;
    this.notifier = notifier;
    this.riskConfig = riskConfig;
    this.repository = getPositionRepository();
  }

  // ============================================================================
  // Signal Handlers
  // ============================================================================

  /**
   * Handle a new trading signal (CREADA or EJECUTADA)
   */
  async handleTradingSignal(signal: TradingSignal): Promise<void> {
    logger.info({
      status: signal.status,
      side: signal.side,
      instrument: signal.instrument,
      price: signal.price,
    }, 'Processing trading signal');

    // Notify user
    await this.notifier.signalReceived(signal);

    // Map instrument to exchange symbol
    const symbol = mapInstrumentToSymbol(signal.instrument, 'binance');

    // Check if we already have a position for this signal
    const existingPosition = await this.repository.getBySignalMessageId(signal.messageId);
    if (existingPosition) {
      logger.info({ messageId: signal.messageId }, 'Signal already processed');
      return;
    }

    // Check max positions limit
    const openPositions = await this.repository.getOpenPositions();
    if (openPositions.length >= this.riskConfig.maxOpenPositions) {
      logger.warn({ count: openPositions.length }, 'Max positions reached, skipping signal');
      await this.notifier.error('Max Positions Reached', `Already have ${openPositions.length} positions open. Skipping signal.`);
      return;
    }

    if (signal.status === 'created') {
      await this.placeNewOrder(signal, symbol);
    } else if (signal.status === 'executed') {
      await this.handleExecutedSignal(signal, symbol);
    }
  }

  /**
   * Place a new limit order (for CREADA signals)
   */
  private async placeNewOrder(signal: TradingSignal, symbol: string): Promise<void> {
    try {
      // Get account balance
      const balance = await this.exchange.getBalance();

      // Select stop loss
      const stopLoss = this.riskCalculator.selectStopLoss(
        signal.stopLossLevels,
        this.riskConfig.preferredSlIndex
      );

      // Calculate position size
      const riskCalc = this.riskCalculator.calculatePosition(
        balance.available,
        signal.price,
        stopLoss,
        signal.side,
        signal.lotSize
      );

      // Check if we can afford this position
      const existingMargin = await this.repository.getTotalMarginUsed();
      if (!this.riskCalculator.canAffordPosition(balance.available, riskCalc.marginRequired, existingMargin)) {
        await this.notifier.error('Insufficient Balance', `Need $${riskCalc.marginRequired.toFixed(2)} but only have $${(balance.available - existingMargin).toFixed(2)} available`);
        return;
      }

      // Verify trade safety (SL before liquidation)
      const isSafe = this.riskCalculator.isTradeSafe(
        signal.price,
        stopLoss,
        riskCalc.liquidationPrice,
        signal.side
      );

      if (!isSafe) {
        const safeLeverage = this.riskCalculator.calculateMaxSafeLeverage(signal.price, stopLoss, signal.side);
        logger.warn({
          requestedLeverage: this.riskConfig.defaultLeverage,
          safeLeverage,
        }, 'Trade unsafe at current leverage');

        await this.notifier.error(
          'Unsafe Leverage',
          `SL at $${stopLoss} would liquidate before triggering. Max safe leverage: ${safeLeverage}x`
        );
        return;
      }

      // Place the order
      const order = await this.exchange.placeOrder({
        symbol,
        side: signal.side,
        type: 'limit',
        quantity: riskCalc.positionSize,
        price: signal.price,
        stopLoss,
        takeProfit: signal.takeProfit,
        leverage: this.riskConfig.defaultLeverage,
        marginMode: 'isolated',
      });

      // Save to database
      const trackedPosition = await this.repository.create({
        signalMessageId: signal.messageId,
        exchangeOrderId: order.orderId,
        symbol,
        side: signal.side,
        status: 'pending',
        entryPrice: signal.price,
        currentStopLoss: stopLoss,
        originalStopLossLevels: signal.stopLossLevels,
        takeProfit: signal.takeProfit,
        quantity: riskCalc.positionSize,
        lotSize: signal.lotSize,
        leverage: this.riskConfig.defaultLeverage,
        marginUsed: riskCalc.marginRequired,
        createdAt: new Date(),
      });

      // Notify user
      await this.notifier.orderPlaced(order, {
        marginUsed: riskCalc.marginRequired,
        riskPercent: riskCalc.riskPercent,
        leverage: this.riskConfig.defaultLeverage,
      });

      logger.info({
        positionId: trackedPosition.id,
        orderId: order.orderId,
        symbol,
        quantity: riskCalc.positionSize,
      }, 'Order placed successfully');
    } catch (error) {
      logger.error({ error, signal }, 'Failed to place order');
      await this.notifier.error('Order Failed', error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Handle EJECUTADA signal (order filled notification)
   */
  private async handleExecutedSignal(signal: TradingSignal, symbol: string): Promise<void> {
    // Check if we have a pending position for this symbol at similar price
    const pendingPositions = await this.repository.getByStatus('pending');
    const matchingPosition = pendingPositions.find(
      (p) => p.symbol === symbol && Math.abs(p.entryPrice - signal.price) / signal.price < 0.001
    );

    if (matchingPosition) {
      // Update position status to active
      await this.repository.update(matchingPosition.id, {
        status: 'active',
        filledAt: new Date(),
      });

      await this.notifier.orderFilled({
        orderId: matchingPosition.exchangeOrderId ?? 'unknown',
        symbol,
        side: signal.side,
        type: 'limit',
        status: 'filled',
        price: signal.price,
        quantity: matchingPosition.quantity,
        filledQuantity: matchingPosition.quantity,
        avgFillPrice: signal.price,
        timestamp: new Date(),
      });

      logger.info({ positionId: matchingPosition.id }, 'Position marked as active');
    } else {
      // We don't have a pending order - could be missed entry
      logger.warn({ symbol, price: signal.price }, 'Received EJECUTADA but no matching pending position');

      // Option: Place market order to catch up (configurable)
      // For now, just notify
      await this.notifier.error(
        'Missed Entry',
        `Signal executed at $${signal.price} but we don't have a pending order. Consider manual entry.`
      );
    }
  }

  /**
   * Handle stop loss update signal
   */
  async handleStopLossUpdate(update: StopLossUpdate): Promise<void> {
    logger.info({
      instrument: update.instrument,
      newStopLoss: update.newStopLoss,
    }, 'Processing SL update');

    const symbol = mapInstrumentToSymbol(update.instrument, 'binance');

    // Get all active positions for this symbol
    const positions = await this.repository.getActiveBySymbol(symbol);
    const activePositions = positions.filter((p) => p.status === 'active');

    if (activePositions.length === 0) {
      logger.info({ symbol }, 'No active positions to update SL');
      return;
    }

    // Only update SL for positions that are in profit
    for (const position of activePositions) {
      try {
        const currentPrice = await this.exchange.getCurrentPrice(symbol);
        const inProfit = position.side === 'buy'
          ? currentPrice > position.entryPrice
          : currentPrice < position.entryPrice;

        if (!inProfit) {
          logger.info({
            positionId: position.id,
            entryPrice: position.entryPrice,
            currentPrice,
          }, 'Position not in profit, keeping original SL');
          continue;
        }

        // Update SL on exchange
        const oldSl = position.currentStopLoss;
        const success = await this.exchange.updateStopLoss(symbol, update.newStopLoss);

        if (success) {
          // Update in database
          await this.repository.update(position.id, {
            currentStopLoss: update.newStopLoss,
          });

          await this.notifier.stopLossUpdated(symbol, oldSl, update.newStopLoss, inProfit);

          logger.info({
            positionId: position.id,
            oldSl,
            newSl: update.newStopLoss,
          }, 'SL updated for position');
        }
      } catch (error) {
        logger.error({ error, positionId: position.id }, 'Failed to update SL');
        await this.notifier.error('SL Update Failed', error instanceof Error ? error.message : String(error));
      }
    }
  }

  /**
   * Handle position close signal
   */
  async handlePositionClose(close: PositionClose): Promise<void> {
    logger.info({
      instrument: close.instrument,
      closePrice: close.closePrice,
    }, 'Processing position close');

    const symbol = mapInstrumentToSymbol(close.instrument, 'binance');

    // Find active positions for this symbol
    const positions = await this.repository.getActiveBySymbol(symbol);
    const activePositions = positions.filter((p) => p.status === 'active');

    for (const position of activePositions) {
      // Calculate P&L
      const pnl = this.riskCalculator.calculatePnL(
        position.entryPrice,
        close.closePrice,
        position.quantity,
        position.side
      );

      // Update position
      await this.repository.update(position.id, {
        status: 'closed',
        closedAt: new Date(),
        closePrice: close.closePrice,
        realizedPnl: pnl,
      });

      await this.notifier.positionClosed(position, close.closePrice, pnl);

      logger.info({
        positionId: position.id,
        pnl,
      }, 'Position closed');
    }
  }

  /**
   * Handle pending orders summary (reconciliation)
   */
  async handlePendingOrdersSummary(summary: PendingOrdersSummary): Promise<void> {
    logger.info({ orderCount: summary.orders.length }, 'Processing pending orders summary');

    // Get our pending positions
    const ourPending = await this.repository.getByStatus('pending');

    // Compare and log discrepancies
    for (const ourPosition of ourPending) {
      const matchInSummary = summary.orders.find(
        (o) =>
          mapInstrumentToSymbol(o.instrument, 'binance') === ourPosition.symbol &&
          Math.abs(o.price - ourPosition.entryPrice) / ourPosition.entryPrice < 0.001
      );

      if (!matchInSummary) {
        logger.warn({
          positionId: ourPosition.id,
          symbol: ourPosition.symbol,
          price: ourPosition.entryPrice,
        }, 'Our pending order not in channel summary - may have been cancelled');
      }
    }
  }

  // ============================================================================
  // Utility Methods
  // ============================================================================

  /**
   * Get all open positions
   */
  async getOpenPositions(): Promise<TrackedPosition[]> {
    return this.repository.getOpenPositions();
  }

  /**
   * Get daily stats
   */
  async getDailyStats(): Promise<{
    totalTrades: number;
    winningTrades: number;
    losingTrades: number;
    totalPnl: number;
    openPositions: number;
  }> {
    const closedToday = await this.repository.getClosedToday();
    const openPositions = await this.repository.getOpenPositions();

    const winningTrades = closedToday.filter((p) => (p.realizedPnl ?? 0) > 0).length;
    const losingTrades = closedToday.filter((p) => (p.realizedPnl ?? 0) < 0).length;
    const totalPnl = closedToday.reduce((sum, p) => sum + (p.realizedPnl ?? 0), 0);

    return {
      totalTrades: closedToday.length,
      winningTrades,
      losingTrades,
      totalPnl,
      openPositions: openPositions.length,
    };
  }

  /**
   * Sync positions with exchange (for startup/recovery)
   */
  async syncWithExchange(): Promise<void> {
    logger.info('Syncing positions with exchange');

    const exchangePositions = await this.exchange.getPositions();
    const ourPositions = await this.repository.getOpenPositions();

    for (const ourPosition of ourPositions) {
      const exchangePosition = exchangePositions.find(
        (ep) => ep.symbol === ourPosition.symbol
      );

      if (!exchangePosition && ourPosition.status === 'active') {
        // Position closed on exchange but not in our DB
        logger.warn({
          positionId: ourPosition.id,
          symbol: ourPosition.symbol,
        }, 'Position closed on exchange but marked active in DB');

        // Get current price to estimate close
        const currentPrice = await this.exchange.getCurrentPrice(ourPosition.symbol);
        const pnl = this.riskCalculator.calculatePnL(
          ourPosition.entryPrice,
          currentPrice,
          ourPosition.quantity,
          ourPosition.side
        );

        await this.repository.update(ourPosition.id, {
          status: 'closed',
          closedAt: new Date(),
          closePrice: currentPrice,
          realizedPnl: pnl,
          notes: 'Auto-closed during sync (SL or liquidation)',
        });
      }
    }

    logger.info('Position sync complete');
  }
}

/**
 * Create position manager instance
 */
export function createPositionManager(
  exchange: IExchange,
  riskCalculator: RiskCalculator,
  notifier: TelegramNotifier,
  riskConfig: RiskConfig
): PositionManager {
  return new PositionManager(exchange, riskCalculator, notifier, riskConfig);
}
