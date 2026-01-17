import { loadConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { initDatabase, closeDatabase } from './database/client.js';
import { createBinanceExchange } from './exchange/binance/client.js';
import { createBinanceWebSocket } from './exchange/binance/websocket.js';
// import { createTelegramListener } from './telegram/listener.js';
import { createTelegramNotifier } from './telegram/notifier.js';
import { createRiskCalculator } from './risk/calculator.js';
import { createPositionTracker } from './trading/position-tracker.js';
import { createOrderHandler } from './trading/order-handler.js';
import { createFillHandler } from './trading/fill-handler.js';
import { parseMessage } from './parser/signal-parser.js';
import { getPositionRepository } from './database/repositories/position-repository.js';
import { createTelegramListener } from './telegram/listener.js';
import { ParsedMessage } from './core/types.js';
// import type { ParsedMessage } from './core/types.js';

const logger = createLogger('main');

/**
 * AlphaBuy V3 - Telegram Signal Copy Trading Bot
 *
 * Main entry point that orchestrates all components:
 * 1. WebSocket for instant order fill detection
 * 2. Position tracker for trailing SL (polls every 10s)
 * 3. Order handler processes Telegram signals
 * 4. Notifier bot for Telegram commands
 */
async function main(): Promise<void> {
  logger.info('Starting AlphaBuy V3...');

  // Load configuration
  let config;
  try {
    config = loadConfig();
    logger.info('Configuration loaded');
  } catch (error) {
    logger.error({ error }, 'Failed to load configuration');
    process.exit(1);
  }

  // Initialize database
  try {
    initDatabase(config.database.url);
    logger.info('Database initialized');
  } catch (error) {
    logger.error({ error }, 'Failed to initialize database');
    process.exit(1);
  }

  // Initialize exchange REST client
  const exchange = createBinanceExchange(config.exchange.credentials);
  try {
    await exchange.connect();
    const balance = await exchange.getBalance();
    logger.info({ balance: balance.total, available: balance.available }, 'Connected to exchange');
  } catch (error) {
    logger.error({ error }, 'Failed to connect to exchange');
    process.exit(1);
  }

  // Initialize notifier
  const notifier = createTelegramNotifier(config.telegram.botToken, config.telegram.chatId);

  // Initialize risk calculator
  const riskCalculator = createRiskCalculator(config.risk);

  // Initialize position tracker (polls for trailing SL)
  const positionTracker = createPositionTracker(
    exchange,
    notifier,
    config.risk
  );

  // Initialize order handler (processes signals)
  const orderHandler = createOrderHandler(
    exchange,
    notifier,
    riskCalculator,
    positionTracker,
    config.risk
  );

  // Initialize fill handler (handles WebSocket order fills)
  const fillHandler = createFillHandler(
    exchange,
    notifier,
    config.risk
  );

  // Initialize WebSocket for order fill events
  const websocket = createBinanceWebSocket(config.exchange.credentials);
  websocket.onFill((event) => {
    fillHandler.handleFill(event).catch((err) => {
      logger.error({ err, event }, 'Error handling fill event');
    });
  });

  // Connect WebSocket
  try {
    await websocket.connect();
    logger.info('WebSocket connected');
  } catch (error) {
    logger.error({ error }, 'Failed to connect WebSocket');
    // Continue without WebSocket - will use polling fallback
  }

  // Get repository for stats
  const repository = getPositionRepository();

  // Wire up command handlers
  notifier.setCommandHandlers({
    onStatus: async () => {
      const openPositions = await repository.getOpenPositions();
      const closedToday = await repository.getClosedToday();

      const winningTrades = closedToday.filter((p) => (p.realizedPnl ?? 0) > 0).length;
      const losingTrades = closedToday.filter((p) => (p.realizedPnl ?? 0) < 0).length;
      const totalPnl = closedToday.reduce((sum, p) => sum + (p.realizedPnl ?? 0), 0);

      return {
        openPositions: openPositions.length,
        totalPnl,
        winningTrades,
        losingTrades,
      };
    },
    onBalance: async () => {
      const balance = await exchange.getBalance();
      return {
        available: balance.available,
        total: balance.total,
        unrealizedPnl: balance.unrealizedPnl,
      };
    },
    onStats: async () => {
      const stats = await repository.getAllTimeStats();
      return {
        totalTrades: stats.totalTrades,
        winningTrades: stats.winningTrades,
        losingTrades: stats.losingTrades,
        winRate: stats.winRate,
        totalPnl: stats.totalPnl,
        avgPnlPerTrade: stats.avgPnlPerTrade,
        bestTrade: stats.bestTrade,
        worstTrade: stats.worstTrade,
        firstTradeDate: stats.firstTradeDate,
      };
    },
    onTest: async (rawMessage: string) => {
      // Parse the message exactly like it came from VIP channel
      const parsed = parseMessage(rawMessage, new Date(), -1);

      logger.info({ type: parsed.type, raw: rawMessage }, 'Test signal received');

      if (parsed.type === 'unknown') {
        return { success: false, message: `Could not parse message. Type: unknown` };
      }

      // Process through order handler
      try {
        switch (parsed.type) {
          case 'order':
            await orderHandler.handleTradingSignal(parsed);
            return { success: true, message: `Order signal processed: ${parsed.side} ${parsed.instrument} @ $${parsed.price}` };
          case 'sl_update':
            await orderHandler.handleStopLossUpdate(parsed);
            return { success: true, message: `SL update processed: ${parsed.instrument} → $${parsed.newStopLoss}` };
          case 'close':
            await orderHandler.handlePositionClose(parsed);
            return { success: true, message: `Close signal processed: ${parsed.instrument} @ $${parsed.closePrice}` };
          case 'pending_summary':
            await orderHandler.handlePendingOrdersSummary(parsed);
            return { success: true, message: `Pending summary processed: ${parsed.orders.length} orders` };
        }
      } catch (error) {
        logger.error({ error, parsed }, 'Error processing test signal');
        throw error;
      }
    },
  });

  // Start the notifier bot
  try {
    await notifier.start();
    logger.info('Notifier bot started');
  } catch (error) {
    logger.error({ error }, 'Failed to start notifier bot');
    process.exit(1);
  }

  // Start position tracker (polling for trailing SL)
  positionTracker.start();
  logger.info('Position tracker started');

  // TODO: Uncomment when ready for live trading
  // Initialize Telegram listener
  const listener = createTelegramListener({
    apiId: config.telegram.apiId,
    apiHash: config.telegram.apiHash,
    phone: config.telegram.phone,
    channelId: config.telegram.channelId,
  });

  // Set up message handler
  listener.onMessage(async (message: ParsedMessage) => {
    try {
      switch (message.type) {
        case 'order':
          await orderHandler.handleTradingSignal(message);
          break;
        case 'sl_update':
          await orderHandler.handleStopLossUpdate(message);
          break;
        case 'close':
          await orderHandler.handlePositionClose(message);
          break;
        case 'pending_summary':
          await orderHandler.handlePendingOrdersSummary(message);
          break;
        case 'unknown':
          logger.debug({ raw: message.rawMessage.substring(0, 100) }, 'Unknown message type');
          break;
      }
    } catch (error) {
      logger.error({ error, message }, 'Error processing message');
      await notifier.error('Processing Error', error instanceof Error ? error.message : String(error));
    }
  });

  // Connect to Telegram
  try {
    await listener.connect();
    await listener.startListening();
    logger.info('Telegram listener started');
  } catch (error) {
    logger.error({ error }, 'Failed to start Telegram listener');
    process.exit(1);
  }

  // Send startup notification
  await notifier.botStarted();

  // Handle graceful shutdown
  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Shutting down...');

    try {
      positionTracker.stop();
      websocket.disconnect();
      // await listener.stop();
      await closeDatabase();
      logger.info('Shutdown complete');
    } catch (error) {
      logger.error({ error }, 'Error during shutdown');
    }

    process.exit(0);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  // Keep the process running
  logger.info('Bot is ready and listening for signals...');
}

// Run the bot
main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
