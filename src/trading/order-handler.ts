import { createLogger } from '../core/logger.js';
import { mapInstrumentToSymbol } from '../parser/signal-parser.js';
import type { BinanceExchange } from '../exchange/binance/client.js';
import type { TelegramNotifier } from '../telegram/notifier.js';
import type { RiskCalculator } from '../risk/calculator.js';
import type { PositionTracker } from './position-tracker.js';
import { getPositionRepository, type PositionRepository } from '../database/repositories/position-repository.js';
import type {
  TradingSignal,
  StopLossUpdate,
  PositionClose,
  PendingOrdersSummary,
  RiskConfig,
} from '../core/types.js';

const logger = createLogger('order-handler');

// Price tolerance for matching orders (0.1%)
const PRICE_TOLERANCE_PERCENT = 0.1;

/**
 * Order Handler
 *
 * Processes parsed signals from Telegram and decides what action to take.
 * Key principle: Verify against Binance before acting.
 *
 * Signal Types:
 * - CREADA: Check if order exists, place if not
 * - EJECUTADA: Check if we have position/order, place if we missed CREADA
 * - COMPRA/VENTA: Direct entry, place immediately
 * - SL Update: Compare with trailing SL, use tighter
 * - CIERRE: Treat as SL update, not close
 */
export class OrderHandler {
  private exchange: BinanceExchange;
  private notifier: TelegramNotifier;
  private riskCalculator: RiskCalculator;
  private positionTracker: PositionTracker;
  private repository: PositionRepository;
  private riskConfig: RiskConfig;

  constructor(
    exchange: BinanceExchange,
    notifier: TelegramNotifier,
    riskCalculator: RiskCalculator,
    positionTracker: PositionTracker,
    riskConfig: RiskConfig
  ) {
    this.exchange = exchange;
    this.notifier = notifier;
    this.riskCalculator = riskCalculator;
    this.positionTracker = positionTracker;
    this.riskConfig = riskConfig;
    this.repository = getPositionRepository();
  }

  // ============================================================================
  // Signal Handlers
  // ============================================================================

  /**
   * Handle trading signal (CREADA, EJECUTADA, COMPRA/VENTA)
   */
  async handleTradingSignal(signal: TradingSignal): Promise<void> {
    const symbol = mapInstrumentToSymbol(signal.instrument);

    logger.info({
      status: signal.status,
      side: signal.side,
      instrument: signal.instrument,
      symbol,
      price: signal.price,
    }, 'Processing trading signal');

    switch (signal.status) {
      case 'created':
        await this.handleCreada(signal, symbol);
        break;

      case 'executed':
        await this.handleEjecutada(signal, symbol);
        break;

      case 'direct':
        await this.handleDirect(signal, symbol);
        break;
    }
  }

  /**
   * Handle stop loss update signal
   */
  async handleStopLossUpdate(signal: StopLossUpdate): Promise<void> {
    const symbol = mapInstrumentToSymbol(signal.instrument);

    logger.info({
      instrument: signal.instrument,
      symbol,
      newStopLoss: signal.newStopLoss,
    }, 'Processing SL update signal');

    // Delegate to position tracker to compare with trailing SL
    const usedSignalSL = await this.positionTracker.updateFromSignal(symbol, signal.newStopLoss);

    logger.info({
      symbol,
      signalSL: signal.newStopLoss,
      usedSignalSL,
    }, 'SL comparison complete');
  }

  /**
   * Handle position close signal
   * Per plan: Treat as SL update, NOT actual close
   */
  async handlePositionClose(signal: PositionClose): Promise<void> {
    const symbol = mapInstrumentToSymbol(signal.instrument);

    logger.info({
      instrument: signal.instrument,
      symbol,
      closePrice: signal.closePrice,
    }, 'Processing close signal (treating as SL update)');

    // Treat close price as new SL level
    await this.positionTracker.updateFromSignal(symbol, signal.closePrice);
  }

  /**
   * Handle pending orders summary (informational only)
   */
  async handlePendingOrdersSummary(signal: PendingOrdersSummary): Promise<void> {
    logger.info({ orderCount: signal.orders.length }, 'Processing pending orders summary');

    // Get our pending orders from Binance
    const ourOrders = await this.exchange.getOpenOrders();

    // Compare and log discrepancies
    for (const signalOrder of signal.orders) {
      const symbol = mapInstrumentToSymbol(signalOrder.instrument);
      const matchingOrder = ourOrders.find((o) =>
        o.symbol === symbol &&
        this.isPriceMatch(o.price, signalOrder.price)
      );

      if (!matchingOrder) {
        logger.info({
          instrument: signalOrder.instrument,
          symbol,
          price: signalOrder.price,
          side: signalOrder.side,
        }, 'Signal order not found in our orders');
      }
    }

    // Log our orders not in signal
    for (const ourOrder of ourOrders) {
      const matchingSignal = signal.orders.find((s) =>
        mapInstrumentToSymbol(s.instrument) === ourOrder.symbol &&
        this.isPriceMatch(ourOrder.price, s.price)
      );

      if (!matchingSignal) {
        logger.info({
          symbol: ourOrder.symbol,
          price: ourOrder.price,
          side: ourOrder.side,
        }, 'Our order not in signal summary');
      }
    }
  }

  // ============================================================================
  // Private Handlers
  // ============================================================================

  /**
   * Handle CREADA signal (limit order created)
   * Check if we already have an order at this price
   */
  private async handleCreada(signal: TradingSignal, symbol: string): Promise<void> {
    // Check existing orders on Binance
    const openOrders = await this.exchange.getOpenOrders(symbol);
    const existingOrder = openOrders.find((o) =>
      o.side === signal.side && this.isPriceMatch(o.price, signal.price)
    );

    if (existingOrder) {
      logger.info({
        symbol,
        price: signal.price,
        orderId: existingOrder.orderId,
      }, 'Order already exists, skipping');
      return;
    }

    // Check if we already have a position
    const position = await this.exchange.getPosition(symbol);
    if (position && position.side === (signal.side === 'buy' ? 'long' : 'short')) {
      logger.info({
        symbol,
        positionSide: position.side,
      }, 'Position already exists for this side, skipping');
      return;
    }

    // Place new order
    await this.placeOrder(signal, symbol);
  }

  /**
   * Handle EJECUTADA signal (order executed)
   * This means the trader's order filled - check if we need to catch up
   */
  private async handleEjecutada(signal: TradingSignal, symbol: string): Promise<void> {
    // Check if we have an open order near this price
    const openOrders = await this.exchange.getOpenOrders(symbol);
    const pendingOrder = openOrders.find((o) =>
      o.side === signal.side && this.isPriceMatch(o.price, signal.price)
    );

    if (pendingOrder) {
      // We have a pending order - WebSocket will handle fill
      logger.info({
        symbol,
        price: signal.price,
        orderId: pendingOrder.orderId,
      }, 'Have pending order, WebSocket will handle fill');
      return;
    }

    // Check if we already have a position
    const position = await this.exchange.getPosition(symbol);
    if (position) {
      logger.info({
        symbol,
        positionSide: position.side,
        entryPrice: position.entryPrice,
      }, 'Position already exists, skipping EJECUTADA');
      return;
    }

    // We missed CREADA - place order now
    logger.warn({
      symbol,
      price: signal.price,
    }, 'Missed CREADA, placing order on EJECUTADA');

    await this.placeOrder(signal, symbol);
  }

  /**
   * Handle COMPRA/VENTA signal (direct entry)
   */
  private async handleDirect(signal: TradingSignal, symbol: string): Promise<void> {
    // Direct entry - always place (unless position exists)
    const position = await this.exchange.getPosition(symbol);
    if (position && position.side === (signal.side === 'buy' ? 'long' : 'short')) {
      logger.info({
        symbol,
        positionSide: position.side,
      }, 'Position already exists, skipping direct entry');
      return;
    }

    await this.placeOrder(signal, symbol);
  }

  /**
   * Place order on exchange
   */
  private async placeOrder(signal: TradingSignal, symbol: string): Promise<void> {
    try {
      // Get account balance for risk calculation
      const balance = await this.exchange.getBalance();

      // Get stop loss using preferred index from config (1-based index)
      const slIndex = Math.min(
        this.riskConfig.preferredSlIndex - 1,
        signal.stopLossLevels.length - 1
      );
      const stopLoss = signal.stopLossLevels[slIndex >= 0 ? slIndex : 0];
      if (!stopLoss) {
        throw new Error('No stop loss level provided in signal');
      }

      logger.debug({
        preferredSlIndex: this.riskConfig.preferredSlIndex,
        availableLevels: signal.stopLossLevels,
        selectedIndex: slIndex,
        selectedSL: stopLoss,
      }, 'Using stop loss level');

      const riskInfo = this.riskCalculator.calculatePosition(
        balance.available,
        signal.price,
        stopLoss,
        signal.side,
        signal.lotSize
      );

      logger.info({
        symbol,
        side: signal.side,
        price: signal.price,
        quantity: riskInfo.positionSize,
        marginUsed: riskInfo.marginRequired,
        riskPercent: riskInfo.riskPercent,
      }, 'Placing order');

      // Notify signal received
      await this.notifier.signalReceived(signal);

      // Place the order
      const orderResult = await this.exchange.placeOrder({
        symbol,
        side: signal.side,
        type: signal.orderType,
        quantity: riskInfo.positionSize,
        price: signal.orderType === 'limit' ? signal.price : undefined,
        leverage: this.riskConfig.maxLeverage,
        marginMode: 'cross', // Default to cross margin
      });

      logger.info({
        orderId: orderResult.orderId,
        symbol,
        status: orderResult.status,
      }, 'Order placed');

      // Save to DB as pending
      await this.repository.create({
        signalMessageId: signal.messageId,
        exchangeOrderId: orderResult.orderId,
        symbol,
        side: signal.side,
        entryPrice: signal.price,
        quantity: riskInfo.positionSize,
        currentStopLoss: stopLoss,
        originalStopLossLevels: signal.stopLossLevels,
        takeProfit: signal.takeProfit,
        lotSize: signal.lotSize,
        leverage: this.riskConfig.maxLeverage,
        marginUsed: riskInfo.marginRequired,
        status: orderResult.status === 'filled' ? 'active' : 'pending',
        createdAt: new Date(),
      });

      // Notify order placed
      await this.notifier.orderPlaced(orderResult, {
        marginUsed: riskInfo.marginRequired,
        riskPercent: riskInfo.riskPercent,
        leverage: this.riskConfig.maxLeverage,
      });
    } catch (error) {
      logger.error({ error, signal, symbol }, 'Failed to place order');
      await this.notifier.error(
        'Order Failed',
        error instanceof Error ? error.message : String(error),
        { symbol, price: signal.price, side: signal.side }
      );
    }
  }

  /**
   * Check if two prices are within tolerance
   */
  private isPriceMatch(price1: number, price2: number): boolean {
    const tolerance = Math.abs(price1 * PRICE_TOLERANCE_PERCENT / 100);
    return Math.abs(price1 - price2) <= tolerance;
  }
}

/**
 * Create order handler instance
 */
export function createOrderHandler(
  exchange: BinanceExchange,
  notifier: TelegramNotifier,
  riskCalculator: RiskCalculator,
  positionTracker: PositionTracker,
  riskConfig: RiskConfig
): OrderHandler {
  return new OrderHandler(exchange, notifier, riskCalculator, positionTracker, riskConfig);
}
