import { createLogger } from '../core/logger.js';
import { mapInstrumentToSymbol } from '../parser/signal-parser.js';
import { getPositionRepository, type PositionRepository } from '../database/repositories/position-repository.js';
import type { BinanceExchange } from '../exchange/binance/client.js';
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
  private exchange: BinanceExchange;
  private riskCalculator: RiskCalculator;
  private notifier: TelegramNotifier;
  private repository: PositionRepository;
  private riskConfig: RiskConfig;

  constructor(
    exchange: BinanceExchange,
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
   * Handle a new trading signal (CREADA, EJECUTADA, or DIRECT)
   *
   * - CREADA: Place limit order at signal price, wait for fill
   * - EJECUTADA: Previous limit order filled - check if we have pending order
   * - DIRECT (Compra/Venta): Immediate entry signal - enter at market if price is close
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

    // Check max positions limit (only for new entries)
    if (signal.status === 'created' || signal.status === 'direct') {
      const openPositions = await this.repository.getOpenPositions();
      if (openPositions.length >= this.riskConfig.maxOpenPositions) {
        logger.warn({ count: openPositions.length }, 'Max positions reached, skipping signal');
        await this.notifier.error('Max Positions Reached', `Already have ${openPositions.length} positions open. Skipping signal.`);
        return;
      }
    }

    switch (signal.status) {
      case 'created':
        // CREADA: Place limit order at signal price
        await this.placeNewOrder(signal, symbol);
        break;

      case 'executed':
        // EJECUTADA: Check if we have a pending order that should be filling
        await this.handleExecutedSignal(signal, symbol);
        break;

      case 'direct':
        // COMPRA/VENTA: Direct entry signal - enter at market if price is close
        await this.handleDirectSignal(signal, symbol);
        break;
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

      // Log calculated position details
      logger.info({
        symbol,
        side: signal.side,
        entryPrice: signal.price,
        stopLoss,
        accountBalance: balance.available,
        lotSize: signal.lotSize,
        calculatedQuantity: riskCalc.positionSize,
        positionValueUSD: (riskCalc.positionSize * signal.price).toFixed(2),
        riskAmount: riskCalc.riskAmount.toFixed(2),
        riskPercent: riskCalc.riskPercent,
        marginRequired: riskCalc.marginRequired.toFixed(2),
      }, 'Position size calculated');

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

      // Auto-calculate Take Profit if not provided (1.5:1 risk/reward)
      let takeProfit = signal.takeProfit;
      if (!takeProfit) {
        const slDistance = Math.abs(signal.price - stopLoss);
        takeProfit = signal.side === 'buy'
          ? signal.price + (slDistance * 1.5)
          : signal.price - (slDistance * 1.5);
        logger.info({ symbol, takeProfit, riskReward: '1.5:1' }, 'Auto-calculated take profit');
      }

      // Place the order with SL/TP attached
      const order = await this.exchange.placeOrder({
        symbol,
        side: signal.side,
        type: 'limit',
        quantity: riskCalc.positionSize,
        price: signal.price,
        stopLoss,
        takeProfit,
        leverage: this.riskConfig.defaultLeverage,
        marginMode: 'isolated',
      });

      // Save to database (use calculated takeProfit, not signal.takeProfit)
      const trackedPosition = await this.repository.create({
        signalMessageId: signal.messageId,
        exchangeOrderId: order.orderId,
        symbol,
        side: signal.side,
        status: 'pending',
        entryPrice: signal.price,
        currentStopLoss: stopLoss,
        originalStopLossLevels: signal.stopLossLevels,
        takeProfit,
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
   *
   * EJECUTADA means a previously created limit order has filled.
   * We should already have a pending position from the CREADA signal.
   */
  private async handleExecutedSignal(signal: TradingSignal, symbol: string): Promise<void> {
    // Check if we have a pending position for this symbol at similar price
    const pendingPositions = await this.repository.getByStatus('pending');
    const matchingPosition = pendingPositions.find(
      (p) => p.symbol === symbol && Math.abs(p.entryPrice - signal.price) / signal.price < 0.01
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
      // We don't have a pending order - we missed the CREADA signal
      // Don't enter now - this is a filled limit order, not a direct entry
      logger.info(
        { symbol, price: signal.price },
        'EJECUTADA received but no pending position - likely missed CREADA signal, skipping'
      );
    }
  }

  /**
   * Handle DIRECT signal (Compra/Venta - immediate entry)
   *
   * These are direct buy/sell signals without a prior CREADA.
   * Enter at market if current price is within acceptable distance.
   */
  private async handleDirectSignal(signal: TradingSignal, symbol: string): Promise<void> {
    try {
      // Get current market price
      const currentPrice = await this.exchange.getCurrentPrice(symbol);
      const signalPrice = signal.price;

      // Calculate price distance percentage
      const priceDistance = Math.abs(currentPrice - signalPrice) / signalPrice * 100;
      const maxDistance = this.riskConfig.maxEntryPriceDistancePercent;

      logger.info({
        symbol,
        signalPrice,
        currentPrice,
        priceDistance: priceDistance.toFixed(2) + '%',
        maxDistance: maxDistance + '%',
      }, 'Checking price distance for direct entry');

      if (priceDistance > maxDistance) {
        // Price moved too far, skip this signal
        logger.info(
          { priceDistance: priceDistance.toFixed(2) + '%', maxDistance: maxDistance + '%' },
          'Price too far from signal, skipping direct entry'
        );
        await this.notifier.error(
          'Price Too Far',
          `Signal at $${signalPrice.toFixed(2)} but current price is $${currentPrice.toFixed(2)} (${priceDistance.toFixed(2)}% away). Max allowed: ${maxDistance}%. Skipping.`
        );
        return;
      }

      // Price is close enough, place market order
      await this.placeMarketOrder(signal, symbol, currentPrice);
    } catch (error) {
      logger.error({ error, signal }, 'Failed to handle direct signal');
      await this.notifier.error('Direct Entry Failed', error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Place a market order (for DIRECT signals)
   */
  private async placeMarketOrder(signal: TradingSignal, symbol: string, currentPrice: number): Promise<void> {
    // Get account balance
    const balance = await this.exchange.getBalance();

    // Select stop loss
    const stopLoss = this.riskCalculator.selectStopLoss(
      signal.stopLossLevels,
      this.riskConfig.preferredSlIndex
    );

    // Calculate position size based on current price (not signal price)
    const riskCalc = this.riskCalculator.calculatePosition(
      balance.available,
      currentPrice,
      stopLoss,
      signal.side,
      signal.lotSize
    );

    // Check if we can afford this position
    const existingMargin = await this.repository.getTotalMarginUsed();
    if (!this.riskCalculator.canAffordPosition(balance.available, riskCalc.marginRequired, existingMargin)) {
      await this.notifier.error(
        'Insufficient Balance',
        `Need $${riskCalc.marginRequired.toFixed(2)} but only have $${(balance.available - existingMargin).toFixed(2)} available`
      );
      return;
    }

    // Verify trade safety
    const isSafe = this.riskCalculator.isTradeSafe(
      currentPrice,
      stopLoss,
      riskCalc.liquidationPrice,
      signal.side
    );

    if (!isSafe) {
      const safeLeverage = this.riskCalculator.calculateMaxSafeLeverage(currentPrice, stopLoss, signal.side);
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

    // Auto-calculate Take Profit if not provided (1.5:1 risk/reward)
    let takeProfit = signal.takeProfit;
    if (!takeProfit) {
      const slDistance = Math.abs(currentPrice - stopLoss);
      takeProfit = signal.side === 'buy'
        ? currentPrice + (slDistance * 1.5)
        : currentPrice - (slDistance * 1.5);
      logger.info({ symbol, takeProfit, riskReward: '1.5:1' }, 'Auto-calculated take profit');
    }

    // Place market order with SL/TP attached
    const order = await this.exchange.placeOrder({
      symbol,
      side: signal.side,
      type: 'market',
      quantity: riskCalc.positionSize,
      stopLoss,
      takeProfit,
      leverage: this.riskConfig.defaultLeverage,
      marginMode: 'isolated',
    });

    // Save to database as active (market orders fill immediately)
    const trackedPosition = await this.repository.create({
      signalMessageId: signal.messageId,
      exchangeOrderId: order.orderId,
      symbol,
      side: signal.side,
      status: 'active',
      entryPrice: order.avgFillPrice ?? currentPrice,
      currentStopLoss: stopLoss,
      originalStopLossLevels: signal.stopLossLevels,
      takeProfit,
      quantity: riskCalc.positionSize,
      lotSize: signal.lotSize,
      leverage: this.riskConfig.defaultLeverage,
      marginUsed: riskCalc.marginRequired,
      createdAt: new Date(),
      filledAt: new Date(),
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
      entryPrice: order.avgFillPrice ?? currentPrice,
    }, 'Market order placed successfully');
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
        console.log("🚀 | handleStopLossUpdate | oldSl:", oldSl)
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
   * - Closes positions in DB that no longer exist on exchange
   * - Ensures SL/TP orders exist for active positions
   */
  async syncWithExchange(): Promise<void> {
    logger.info('=== Starting position sync with exchange ===');

    // Get all positions from exchange
    const exchangePositions = await this.exchange.getPositions();
    console.log("🚀 | syncWithExchange | exchangePositions:", exchangePositions)
    logger.info({
      count: exchangePositions.length,
      positions: exchangePositions.map(p => ({
        symbol: p.symbol,
        side: p.side,
        quantity: p.quantity,
        entryPrice: p.entryPrice,
        stopLoss: p.stopLoss,
        takeProfit: p.takeProfit,
      })),
    }, 'Exchange positions fetched');

    // Get all our tracked positions from DB
    const ourPositions = await this.repository.getOpenPositions();
    logger.info({
      count: ourPositions.length,
      positions: ourPositions.map(p => ({
        id: p.id,
        symbol: p.symbol,
        side: p.side,
        status: p.status,
        entryPrice: p.entryPrice,
        currentStopLoss: p.currentStopLoss,
      })),
    }, 'DB positions fetched');

    // Check for positions on exchange that are NOT in our DB - auto-create them
    for (const exchangePos of exchangePositions) {
      const inDb = ourPositions.find(p => p.symbol === exchangePos.symbol);
      if (!inDb) {
        logger.warn({
          symbol: exchangePos.symbol,
          side: exchangePos.side,
          quantity: exchangePos.quantity,
          entryPrice: exchangePos.entryPrice,
        }, '⚠️ Position exists on exchange but NOT in DB - auto-creating entry');

        // Create DB entry for this orphan position
        await this.createOrphanPositionEntry(exchangePos);
      }
    }

    // Sync DB positions with exchange
    for (const ourPosition of ourPositions) {
      const exchangePosition = exchangePositions.find(
        (ep) => ep.symbol === ourPosition.symbol
      );

      logger.debug({
        positionId: ourPosition.id,
        symbol: ourPosition.symbol,
        dbStatus: ourPosition.status,
        existsOnExchange: !!exchangePosition,
      }, 'Checking position');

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

        logger.info({
          positionId: ourPosition.id,
          symbol: ourPosition.symbol,
          pnl,
        }, 'Position marked as closed in DB');
      } else if (exchangePosition && ourPosition.status === 'active') {
        // Position exists - ensure SL/TP are in place
        await this.ensureSLTPExists(ourPosition, exchangePosition);
      } else if (!exchangePosition && ourPosition.status === 'pending') {
        logger.debug({
          positionId: ourPosition.id,
          symbol: ourPosition.symbol,
        }, 'Pending order - will be monitored by OrderMonitor');
      }
    }

    logger.info('=== Position sync complete ===');
  }

  /**
   * Ensure SL/TP orders exist for a position
   * If missing, place them based on database values
   */
  private async ensureSLTPExists(
    dbPosition: TrackedPosition,
    exchangePosition: { symbol: string; stopLoss?: number; takeProfit?: number }
  ): Promise<void> {
    const symbol = dbPosition.symbol;

    // Check if SL exists on exchange position
    // Note: exchangePosition.stopLoss will be undefined if no SL order exists
    const hasSL = exchangePosition.stopLoss !== undefined && exchangePosition.stopLoss > 0;
    const hasTP = exchangePosition.takeProfit !== undefined && exchangePosition.takeProfit > 0;

    logger.info({
      symbol,
      positionId: dbPosition.id,
      hasSL,
      hasTP,
      dbStopLoss: dbPosition.currentStopLoss,
      dbTakeProfit: dbPosition.takeProfit,
      exchangeSL: exchangePosition.stopLoss,
      exchangeTP: exchangePosition.takeProfit,
    }, 'Checking SL/TP for position');

    // Place SL if missing
    if (!hasSL && dbPosition.currentStopLoss) {
      try {
        const success = await this.exchange.placeStopLossOrder(symbol, dbPosition.currentStopLoss);
        if (success) {
          logger.info({ symbol, stopLoss: dbPosition.currentStopLoss }, 'Placed missing SL during sync');
          await this.notifier.send(
            `<b>🔧 SL Restored</b>\n\n` +
            `<b>Symbol:</b> ${symbol}\n` +
            `<b>Stop Loss:</b> $${dbPosition.currentStopLoss.toFixed(2)}\n` +
            `<i>SL was missing, restored during startup sync</i>`
          );
        }
      } catch (error) {
        logger.error({ error, symbol }, 'Failed to place missing SL during sync');
      }
    }

    // Place TP if missing
    if (!hasTP && dbPosition.takeProfit) {
      try {
        const success = await this.exchange.placeTakeProfitOrder(symbol, dbPosition.takeProfit);
        if (success) {
          logger.info({ symbol, takeProfit: dbPosition.takeProfit }, 'Placed missing TP during sync');
          await this.notifier.send(
            `<b>🔧 TP Restored</b>\n\n` +
            `<b>Symbol:</b> ${symbol}\n` +
            `<b>Take Profit:</b> $${dbPosition.takeProfit.toFixed(2)}\n` +
            `<i>TP was missing, restored during startup sync</i>`
          );
        }
      } catch (error) {
        logger.error({ error, symbol }, 'Failed to place missing TP during sync');
      }
    }
  }

  /**
   * Create a DB entry for a position that exists on exchange but not in our DB
   * This handles "orphan" positions from manual trades or bot restarts
   */
  private async createOrphanPositionEntry(exchangePos: {
    symbol: string;
    side: 'long' | 'short';
    entryPrice: number;
    quantity: number;
    leverage: number;
    stopLoss?: number;
    takeProfit?: number;
  }): Promise<void> {
    try {
      // Map exchange side to order side
      const orderSide = exchangePos.side === 'long' ? 'buy' : 'sell';

      // Use exchange SL if available, otherwise set a default based on entry price
      // Default: 10% away from entry (will need manual adjustment)
      const defaultSlDistance = exchangePos.entryPrice * 0.10;
      const stopLoss = exchangePos.stopLoss ?? (
        orderSide === 'buy'
          ? exchangePos.entryPrice - defaultSlDistance
          : exchangePos.entryPrice + defaultSlDistance
      );

      // Estimate margin used
      const positionValue = exchangePos.quantity * exchangePos.entryPrice;
      const marginUsed = positionValue / exchangePos.leverage;

      // Create the position entry
      const newPosition = await this.repository.create({
        signalMessageId: 0, // 0 indicates orphan/manual position
        exchangeOrderId: undefined,
        symbol: exchangePos.symbol,
        side: orderSide,
        status: 'active',
        entryPrice: exchangePos.entryPrice,
        currentStopLoss: stopLoss,
        originalStopLossLevels: exchangePos.stopLoss ? [exchangePos.stopLoss] : [],
        takeProfit: exchangePos.takeProfit,
        quantity: exchangePos.quantity,
        lotSize: undefined,
        leverage: exchangePos.leverage,
        marginUsed,
        createdAt: new Date(),
        filledAt: new Date(), // Mark as already filled
      });

      logger.info({
        positionId: newPosition.id,
        symbol: exchangePos.symbol,
        side: orderSide,
        entryPrice: exchangePos.entryPrice,
        stopLoss,
        takeProfit: exchangePos.takeProfit,
      }, '✅ Created DB entry for orphan position');

      // Notify user
      await this.notifier.send(
        `<b>🔄 Position Synced</b>\n\n` +
        `<b>Symbol:</b> ${exchangePos.symbol}\n` +
        `<b>Side:</b> ${orderSide.toUpperCase()}\n` +
        `<b>Entry:</b> $${exchangePos.entryPrice.toFixed(2)}\n` +
        `<b>Quantity:</b> ${exchangePos.quantity}\n` +
        `<b>Stop Loss:</b> $${stopLoss.toFixed(2)}${!exchangePos.stopLoss ? ' (default)' : ''}\n` +
        `<b>Take Profit:</b> ${exchangePos.takeProfit ? `$${exchangePos.takeProfit.toFixed(2)}` : 'Not set'}\n\n` +
        `<i>Position found on exchange but not in DB - auto-synced</i>`
      );

      // If SL/TP not set on exchange, try to place them
      if (!exchangePos.stopLoss) {
        logger.info({
          symbol: exchangePos.symbol,
          stopLoss,
          entryPrice: exchangePos.entryPrice,
          side: orderSide,
          note: 'SYNC: Attempting to place default SL for orphan position',
        }, '>>> SYNC: Placing default SL for orphan position');

        try {
          const slUpdated = await this.exchange.updateStopLoss(exchangePos.symbol, stopLoss);
          if (slUpdated) {
            logger.info({ symbol: exchangePos.symbol, stopLoss }, '>>> SYNC: Default SL set successfully');
          } else {
            logger.warn({ symbol: exchangePos.symbol, stopLoss }, '>>> SYNC: updateStopLoss returned false');
          }
        } catch (slError) {
          logger.error({
            symbol: exchangePos.symbol,
            stopLoss,
            entryPrice: exchangePos.entryPrice,
            error: slError,
            errorMessage: slError instanceof Error ? slError.message : String(slError),
          }, '>>> SYNC: Failed to set default SL - continuing without SL');
        }
      } else {
        logger.info({
          symbol: exchangePos.symbol,
          existingStopLoss: exchangePos.stopLoss,
        }, '>>> SYNC: Position already has SL on exchange, skipping');
      }
    } catch (error) {
      logger.error({ error, exchangePos }, 'Failed to create orphan position entry');
      await this.notifier.error(
        'Sync Failed',
        `Could not create DB entry for ${exchangePos.symbol}: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

/**
 * Create position manager instance
 */
export function createPositionManager(
  exchange: BinanceExchange,
  riskCalculator: RiskCalculator,
  notifier: TelegramNotifier,
  riskConfig: RiskConfig
): PositionManager {
  return new PositionManager(exchange, riskCalculator, notifier, riskConfig);
}
