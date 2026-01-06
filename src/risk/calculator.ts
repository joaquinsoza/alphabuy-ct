import { createLogger } from '../core/logger.js';
import type {
  RiskCalculation,
  RiskConfig,
  LotSize,
  OrderSide,
} from '../core/types.js';

const logger = createLogger('risk-calculator');

/**
 * Risk Calculator
 *
 * Calculates position sizes based on:
 * - Account balance
 * - Risk percentage (per trade)
 * - Stop loss distance
 * - Leverage settings
 * - Lot size hints (bajo/medio/alto)
 */
export class RiskCalculator {
  private config: RiskConfig;

  constructor(config: RiskConfig) {
    this.config = config;
  }

  /**
   * Calculate position size based on risk parameters
   *
   * @param accountBalance - Total account balance in USDT
   * @param entryPrice - Entry price for the position
   * @param stopLoss - Stop loss price
   * @param side - Order side (buy/sell)
   * @param lotSize - Optional lot size hint from signal
   * @returns Risk calculation with position size
   */
  calculatePosition(
    accountBalance: number,
    entryPrice: number,
    stopLoss: number,
    side: OrderSide,
    lotSize?: LotSize
  ): RiskCalculation {
    // Get risk percentage based on lot size
    const riskPercent = this.getRiskPercent(lotSize);

    // Calculate risk amount in USDT
    const riskAmount = accountBalance * (riskPercent / 100);

    // Calculate stop loss distance as a percentage
    const slDistance = Math.abs(entryPrice - stopLoss) / entryPrice;

    // Validate SL direction
    if (side === 'buy' && stopLoss >= entryPrice) {
      logger.warn({ entryPrice, stopLoss }, 'SL above entry for long position');
    }
    if (side === 'sell' && stopLoss <= entryPrice) {
      logger.warn({ entryPrice, stopLoss }, 'SL below entry for short position');
    }

    // Calculate position size (without leverage)
    // Position size = Risk Amount / SL Distance
    const positionValueWithoutLeverage = riskAmount / slDistance;

    // Apply leverage
    const leverage = Math.min(this.config.defaultLeverage, this.config.maxLeverage);
    const marginRequired = positionValueWithoutLeverage / leverage;

    // Calculate quantity (in base asset, e.g., BTC)
    const positionSize = positionValueWithoutLeverage / entryPrice;

    // Calculate liquidation price (approximate)
    const liquidationPrice = this.calculateLiquidationPrice(
      entryPrice,
      leverage,
      side
    );

    logger.debug({
      accountBalance,
      riskPercent,
      riskAmount,
      slDistance: `${(slDistance * 100).toFixed(2)}%`,
      positionValue: positionValueWithoutLeverage,
      marginRequired,
      positionSize,
      leverage,
      liquidationPrice,
    }, 'Position calculated');

    return {
      positionSize,
      marginRequired,
      riskAmount,
      riskPercent,
      liquidationPrice,
    };
  }

  /**
   * Get risk percentage based on lot size hint
   */
  private getRiskPercent(lotSize?: LotSize): number {
    if (!lotSize) {
      return this.config.maxRiskPerTradePercent;
    }
    return this.config.lotSizeRiskMultipliers[lotSize];
  }

  /**
   * Calculate approximate liquidation price
   *
   * Note: This is a simplified calculation. Actual liquidation
   * depends on exchange-specific formulas, fees, and funding rates.
   */
  private calculateLiquidationPrice(
    entryPrice: number,
    leverage: number,
    side: OrderSide
  ): number {
    // Simplified liquidation formula
    // Long: Liq = Entry * (1 - 1/Leverage)
    // Short: Liq = Entry * (1 + 1/Leverage)
    const margin = 1 / leverage;

    if (side === 'buy') {
      return entryPrice * (1 - margin * 0.9); // 0.9 for safety buffer
    } else {
      return entryPrice * (1 + margin * 0.9);
    }
  }

  /**
   * Check if a trade is safe (SL hits before liquidation)
   */
  isTradeSafe(
    entryPrice: number,
    stopLoss: number,
    liquidationPrice: number,
    side: OrderSide
  ): boolean {
    if (side === 'buy') {
      // For long: SL should be above liquidation
      return stopLoss > liquidationPrice;
    } else {
      // For short: SL should be below liquidation
      return stopLoss < liquidationPrice;
    }
  }

  /**
   * Calculate maximum safe leverage given entry and SL
   */
  calculateMaxSafeLeverage(
    entryPrice: number,
    stopLoss: number,
    side: OrderSide
  ): number {
    const slDistance = Math.abs(entryPrice - stopLoss) / entryPrice;

    // Max leverage where liquidation happens at SL distance
    // With 10% buffer for safety
    const maxLeverage = Math.floor(0.9 / slDistance);

    return Math.min(maxLeverage, this.config.maxLeverage);
  }

  /**
   * Select the appropriate stop loss from multiple levels
   */
  selectStopLoss(stopLossLevels: number[], preferredIndex?: number): number {
    if (stopLossLevels.length === 0) {
      throw new Error('No stop loss levels provided');
    }

    if (stopLossLevels.length === 1) {
      return stopLossLevels[0]!;
    }

    // Sort by value (ascending for longs - farthest is safest)
    const sorted = [...stopLossLevels].sort((a, b) => a - b);

    // Use configured preference (1=closest, 2=middle, 3=farthest)
    const index = (preferredIndex ?? this.config.preferredSlIndex) - 1;
    const clampedIndex = Math.min(Math.max(0, index), sorted.length - 1);

    return sorted[clampedIndex]!;
  }

  /**
   * Validate if we have enough balance for a position
   */
  canAffordPosition(
    accountBalance: number,
    marginRequired: number,
    existingMarginUsed: number
  ): boolean {
    const availableBalance = accountBalance - existingMarginUsed;
    const hasBalance = availableBalance >= marginRequired;

    if (!hasBalance) {
      logger.warn({
        accountBalance,
        existingMarginUsed,
        availableBalance,
        marginRequired,
      }, 'Insufficient balance for position');
    }

    return hasBalance;
  }

  /**
   * Calculate potential profit/loss
   */
  calculatePnL(
    entryPrice: number,
    currentPrice: number,
    quantity: number,
    side: OrderSide
  ): number {
    const priceChange = currentPrice - entryPrice;
    const pnl = side === 'buy'
      ? priceChange * quantity
      : -priceChange * quantity;

    return pnl;
  }
}

/**
 * Create risk calculator instance
 */
export function createRiskCalculator(config: RiskConfig): RiskCalculator {
  return new RiskCalculator(config);
}
