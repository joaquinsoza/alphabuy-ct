import { createLogger } from '../core/logger.js';
import type { BinanceExchange } from '../exchange/binance/client.js';
import type { OrderFillEvent } from '../exchange/binance/websocket.js';
import type { TelegramNotifier } from '../telegram/notifier.js';
import { getPositionRepository, type PositionRepository } from '../database/repositories/position-repository.js';
import type { RiskConfig } from '../core/types.js';

const logger = createLogger('fill-handler');

/**
 * Fill Handler
 *
 * Handles order fill events from WebSocket:
 * - When a limit entry order fills: place SL immediately
 * - Update DB status from pending → active
 * - Send Telegram notification
 */
export class FillHandler {
  private exchange: BinanceExchange;
  private notifier: TelegramNotifier;
  private repository: PositionRepository;
  private riskConfig: RiskConfig;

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
   * Handle an order fill event from WebSocket
   */
  async handleFill(event: OrderFillEvent): Promise<void> {
    const { symbol, orderId, side, orderType, avgPrice, filledQuantity, isClosePosition, realizedProfit } = event;

    // Convert Binance symbol to unified format
    const unifiedSymbol = this.toUnifiedSymbol(symbol);

    logger.info({
      symbol: unifiedSymbol,
      orderId,
      side,
      orderType,
      avgPrice,
      isClosePosition,
    }, 'Processing order fill');

    // If this is a close position (SL/TP hit), handle differently
    if (isClosePosition) {
      await this.handlePositionClose(unifiedSymbol, avgPrice, realizedProfit, orderType);
      return;
    }

    // This is an entry order fill - place SL
    await this.handleEntryFill(unifiedSymbol, orderId, side, avgPrice, filledQuantity);
  }

  /**
   * Handle entry order fill - place SL immediately
   */
  private async handleEntryFill(
    symbol: string,
    orderId: number,
    side: 'buy' | 'sell',
    avgPrice: number,
    quantity: number
  ): Promise<void> {
    try {
      // Find the pending position in DB
      const pendingPositions = await this.repository.getActiveBySymbol(symbol);
      const pendingPosition = pendingPositions.find((p) => p.status === 'pending');

      if (!pendingPosition) {
        logger.warn({ symbol, orderId }, 'No pending position found for filled order');
        // Could be a manual order - still try to place SL based on risk config
        return;
      }

      // Update position status to active
      await this.repository.update(pendingPosition.id, {
        status: 'active',
        filledAt: new Date(),
      });

      logger.info({ symbol, entryPrice: avgPrice }, 'Position activated');

      // Place stop loss immediately
      if (pendingPosition.currentStopLoss) {
        const slPlaced = await this.exchange.placeStopLossOrder(symbol, pendingPosition.currentStopLoss);

        if (slPlaced) {
          logger.info({ symbol, stopLoss: pendingPosition.currentStopLoss }, 'Stop loss placed');
        } else {
          logger.error({ symbol, stopLoss: pendingPosition.currentStopLoss }, 'Failed to place stop loss');
          await this.notifier.error(
            'SL Placement Failed',
            `Could not place stop loss for ${symbol} at $${pendingPosition.currentStopLoss}`,
            { symbol, orderId }
          );
        }
      }

      // Place take profit if configured
      if (pendingPosition.takeProfit) {
        const tpPlaced = await this.exchange.placeTakeProfitOrder(symbol, pendingPosition.takeProfit);

        if (tpPlaced) {
          logger.info({ symbol, takeProfit: pendingPosition.takeProfit }, 'Take profit placed');
        }
      }

      // Send notification
      await this.notifier.orderFilled({
        orderId: String(orderId),
        symbol,
        side,
        type: 'limit',
        status: 'filled',
        price: avgPrice,
        quantity,
        filledQuantity: quantity,
        avgFillPrice: avgPrice,
        timestamp: new Date(),
      });
    } catch (error) {
      logger.error({ error, symbol, orderId }, 'Error handling entry fill');
      await this.notifier.error('Fill Handler Error', error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * Handle position close (SL/TP triggered)
   */
  private async handlePositionClose(
    symbol: string,
    closePrice: number,
    realizedProfit: number,
    closeType: string
  ): Promise<void> {
    try {
      // Find active position in DB
      const activePositions = await this.repository.getActiveBySymbol(symbol);
      const activePosition = activePositions.find((p) => p.status === 'active');

      if (!activePosition) {
        logger.warn({ symbol }, 'No active position found for close event');
        return;
      }

      // Determine close reason
      const isStopLoss = closeType === 'STOP_MARKET';
      const isTakeProfit = closeType === 'TAKE_PROFIT_MARKET';

      // Update position in DB
      await this.repository.update(activePosition.id, {
        status: 'closed',
        closePrice,
        realizedPnl: realizedProfit,
        closedAt: new Date(),
        notes: isStopLoss ? 'stop_loss' : isTakeProfit ? 'take_profit' : 'manual',
      });

      const closeReason = isStopLoss ? 'stop_loss' : isTakeProfit ? 'take_profit' : 'manual';
      logger.info({
        symbol,
        closePrice,
        realizedProfit,
        closeReason,
      }, 'Position closed');

      // Send notification
      await this.notifier.positionClosed(activePosition, closePrice, realizedProfit);
    } catch (error) {
      logger.error({ error, symbol }, 'Error handling position close');
    }
  }

  /**
   * Convert Binance API symbol to unified format
   * ETHUSDT -> ETH/USDT:USDT
   */
  private toUnifiedSymbol(apiSymbol: string): string {
    const base = apiSymbol.replace(/USDT$/, '');
    return `${base}/USDT:USDT`;
  }
}

/**
 * Create fill handler instance
 */
export function createFillHandler(
  exchange: BinanceExchange,
  notifier: TelegramNotifier,
  riskConfig: RiskConfig
): FillHandler {
  return new FillHandler(exchange, notifier, riskConfig);
}
