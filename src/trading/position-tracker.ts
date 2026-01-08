import { createLogger } from '../core/logger.js';
import type { BinanceExchange } from '../exchange/binance/client.js';
import type { TelegramNotifier } from '../telegram/notifier.js';
import { getPositionRepository, type PositionRepository } from '../database/repositories/position-repository.js';
import type { Position, RiskConfig } from '../core/types.js';

const logger = createLogger('position-tracker');

// Default polling interval: 10 seconds
const DEFAULT_POLL_INTERVAL_MS = 10000;

/**
 * Trailing Stop Loss Configuration
 */
interface TrailingSLConfig {
  startProfitPercent: number;   // Start trailing at this profit % (default: 1.0)
  trailIncrementPercent: number; // Move SL up by this increment (default: 0.5)
}

const DEFAULT_TRAILING_CONFIG: TrailingSLConfig = {
  startProfitPercent: 1.0,
  trailIncrementPercent: 0.5,
};

/**
 * Position Tracker
 *
 * Polls Binance positions every N seconds to:
 * - Calculate trailing stop loss levels
 * - Update SL when price moves favorably
 * - Detect manually closed positions
 * - Keep DB in sync with Binance
 */
export class PositionTracker {
  private exchange: BinanceExchange;
  private notifier: TelegramNotifier;
  private repository: PositionRepository;
  private riskConfig: RiskConfig;
  private trailConfig: TrailingSLConfig;
  private running = false;
  private pollInterval: NodeJS.Timeout | null = null;
  private pollIntervalMs: number;

  // Track current SL per symbol to avoid redundant updates
  private currentSLs: Map<string, number> = new Map();

  constructor(
    exchange: BinanceExchange,
    notifier: TelegramNotifier,
    riskConfig: RiskConfig,
    trailConfig: TrailingSLConfig = DEFAULT_TRAILING_CONFIG,
    pollIntervalMs: number = DEFAULT_POLL_INTERVAL_MS
  ) {
    this.exchange = exchange;
    this.notifier = notifier;
    this.riskConfig = riskConfig;
    this.trailConfig = trailConfig;
    this.repository = getPositionRepository();
    this.pollIntervalMs = pollIntervalMs;
  }

  /**
   * Start the position tracking loop
   */
  start(): void {
    if (this.running) {
      logger.warn('Position tracker already running');
      return;
    }

    this.running = true;
    logger.info({ intervalMs: this.pollIntervalMs }, 'Position tracker started');

    // Run immediately, then on interval
    this.poll().catch((err) => logger.error({ err }, 'Initial poll failed'));

    this.pollInterval = setInterval(() => {
      this.poll().catch((err) => logger.error({ err }, 'Poll failed'));
    }, this.pollIntervalMs);
  }

  /**
   * Stop the tracking loop
   */
  stop(): void {
    if (!this.running) return;

    this.running = false;
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }

    logger.info('Position tracker stopped');
  }

  /**
   * Update trailing SL from external signal
   * Returns true if the signal SL was used, false if our trailing SL is better
   */
  async updateFromSignal(symbol: string, signalSL: number): Promise<boolean> {
    const position = await this.exchange.getPosition(symbol);
    if (!position) {
      logger.warn({ symbol }, 'No position found for SL signal');
      return false;
    }

    // Calculate our trailing SL
    const trailingSL = this.calculateTrailingSL(position);

    // For LONG: higher SL is better (tighter)
    // For SHORT: lower SL is better (tighter)
    const isSignalBetter = position.side === 'long'
      ? signalSL > trailingSL
      : signalSL < trailingSL;

    const effectiveSL = isSignalBetter ? signalSL : trailingSL;
    const currentSL = this.currentSLs.get(symbol);

    // Only update if different from current
    if (currentSL === effectiveSL) {
      logger.debug({ symbol, effectiveSL }, 'SL unchanged');
      return isSignalBetter;
    }

    // Update SL on exchange
    const success = await this.updateStopLoss(symbol, effectiveSL, position);

    if (success) {
      this.currentSLs.set(symbol, effectiveSL);
      logger.info({
        symbol,
        signalSL,
        trailingSL,
        effectiveSL,
        source: isSignalBetter ? 'signal' : 'trailing',
      }, 'SL updated from signal comparison');
    }

    return isSignalBetter;
  }

  // ============================================================================
  // Private Methods
  // ============================================================================

  /**
   * Main polling loop
   */
  private async poll(): Promise<void> {
    try {
      const exchangePositions = await this.exchange.getPositions();
      const dbActivePositions = await this.repository.getOpenPositions();

      // Process each exchange position
      for (const position of exchangePositions) {
        await this.processPosition(position);
      }

      // Detect closed positions (in DB but not on exchange)
      await this.detectClosedPositions(exchangePositions, dbActivePositions);
    } catch (error) {
      logger.error({ error }, 'Error in poll cycle');
    }
  }

  /**
   * Process a single position - calculate trailing SL
   */
  private async processPosition(position: Position): Promise<void> {
    const { symbol, side, entryPrice, currentPrice, stopLoss: currentExchangeSL } = position;

    // Skip if no current price (should not happen but guard anyway)
    if (!currentPrice) {
      logger.warn({ symbol }, 'No current price for position, skipping');
      return;
    }

    // Calculate profit percentage
    const profitPercent = this.calculateProfitPercent(side, entryPrice, currentPrice);

    // Calculate trailing SL level
    const trailingSL = this.calculateTrailingSL(position);

    logger.debug({
      symbol,
      side,
      entryPrice,
      currentPrice,
      profitPercent: profitPercent.toFixed(2),
      trailingSL,
      currentExchangeSL,
    }, 'Position check');

    // Get our tracked SL
    const trackedSL = this.currentSLs.get(symbol) ?? currentExchangeSL;

    // For LONG: new trailing SL should be higher (tighter)
    // For SHORT: new trailing SL should be lower (tighter)
    const shouldUpdate = side === 'long'
      ? trailingSL > (trackedSL ?? 0)
      : trailingSL < (trackedSL ?? Infinity);

    if (shouldUpdate && trackedSL !== trailingSL) {
      const success = await this.updateStopLoss(symbol, trailingSL, position);
      if (success) {
        this.currentSLs.set(symbol, trailingSL);
      }
    }
  }

  /**
   * Calculate profit percentage
   */
  private calculateProfitPercent(
    side: 'long' | 'short',
    entryPrice: number,
    currentPrice: number
  ): number {
    if (side === 'long') {
      return ((currentPrice - entryPrice) / entryPrice) * 100;
    } else {
      return ((entryPrice - currentPrice) / entryPrice) * 100;
    }
  }

  /**
   * Calculate trailing stop loss level based on current profit
   *
   * Logic:
   * - < 1% profit: Use original SL
   * - >= 1%: Move to breakeven (entry)
   * - >= 1.5%: Move to entry + 0.5%
   * - >= 2%: Move to entry + 1%
   * - etc.
   */
  private calculateTrailingSL(position: Position): number {
    const { side, entryPrice, currentPrice, stopLoss: originalSL } = position;
    const { startProfitPercent, trailIncrementPercent } = this.trailConfig;

    // Use entry price as fallback if no current price
    const price = currentPrice ?? entryPrice;
    const profitPercent = this.calculateProfitPercent(side, entryPrice, price);

    // Not in profit yet - use original SL
    if (profitPercent < startProfitPercent) {
      return originalSL ?? (side === 'long' ? 0 : Infinity);
    }

    // Calculate how many increments above the start threshold
    const incrementsAboveStart = Math.floor((profitPercent - startProfitPercent) / trailIncrementPercent);
    const trailPercent = incrementsAboveStart * trailIncrementPercent;

    // Calculate trailing SL price
    if (side === 'long') {
      // LONG: SL is below current price, trails up
      // At 1%: SL = entry (breakeven)
      // At 1.5%: SL = entry + 0.5%
      // At 2%: SL = entry + 1%
      return entryPrice * (1 + trailPercent / 100);
    } else {
      // SHORT: SL is above current price, trails down
      // At 1%: SL = entry (breakeven)
      // At 1.5%: SL = entry - 0.5%
      // At 2%: SL = entry - 1%
      return entryPrice * (1 - trailPercent / 100);
    }
  }

  /**
   * Update stop loss on exchange
   */
  private async updateStopLoss(
    symbol: string,
    newSL: number,
    position: Position
  ): Promise<boolean> {
    try {
      // Cancel existing SL order first
      const openOrders = await this.exchange.getOpenOrders(symbol);
      const positionOrderSide = position.side === 'long' ? 'buy' : 'sell';
      for (const order of openOrders) {
        // Check if it's a stop order by looking at the type
        // SL/TP orders are opposite side to position entry
        if (order.type === 'market' && order.side !== positionOrderSide) {
          // This is likely a SL/TP order - cancel it
          // Note: We need to implement cancelOrder in the client
          logger.debug({ orderId: order.orderId }, 'Would cancel existing SL');
        }
      }

      // Place new SL
      const success = await this.exchange.placeStopLossOrder(symbol, newSL);

      if (success) {
        const inProfit = position.side === 'long'
          ? newSL > position.entryPrice
          : newSL < position.entryPrice;

        logger.info({
          symbol,
          oldSL: position.stopLoss,
          newSL,
          inProfit,
        }, 'Stop loss updated');

        // Send notification
        const oldSL = position.stopLoss ?? newSL;
        await this.notifier.stopLossUpdated(
          symbol,
          oldSL,
          newSL,
          inProfit
        );
      }

      return success;
    } catch (error) {
      logger.error({ error, symbol, newSL }, 'Failed to update stop loss');
      return false;
    }
  }

  /**
   * Detect positions that were closed manually or by SL/TP
   * Only checks ACTIVE positions (not pending orders)
   */
  private async detectClosedPositions(
    exchangePositions: Position[],
    dbPositions: Array<{ id: string; symbol: string; status: string }>
  ): Promise<void> {
    const exchangeSymbols = new Set(exchangePositions.map((p) => p.symbol));

    // Only check ACTIVE positions - pending orders are not positions yet
    const activePositions = dbPositions.filter((p) => p.status === 'active');

    for (const dbPos of activePositions) {
      if (!exchangeSymbols.has(dbPos.symbol)) {
        logger.info({ symbol: dbPos.symbol, id: dbPos.id }, 'Detected closed position');

        // Position closed - fetch trade history to get details
        try {
          // TODO: Implement getUserTrades to get close price/PNL
          // For now, just mark as closed in DB
          await this.repository.update(dbPos.id, {
            status: 'closed',
            closedAt: new Date(),
            notes: 'detected_close',
          });

          // Clean up tracked SL
          this.currentSLs.delete(dbPos.symbol);
        } catch (error) {
          logger.error({ error, symbol: dbPos.symbol }, 'Error handling detected close');
        }
      }
    }
  }
}

/**
 * Create position tracker instance
 */
export function createPositionTracker(
  exchange: BinanceExchange,
  notifier: TelegramNotifier,
  riskConfig: RiskConfig,
  trailConfig?: TrailingSLConfig,
  pollIntervalMs?: number
): PositionTracker {
  return new PositionTracker(exchange, notifier, riskConfig, trailConfig, pollIntervalMs);
}
