import { loadConfig, getConfig } from './core/config.js';
import { createLogger } from './core/logger.js';
import { initDatabase, closeDatabase } from './database/client.js';
import { createExchange } from './exchange/factory.js';
import { createTelegramListener } from './telegram/listener.js';
import { createTelegramNotifier } from './telegram/notifier.js';
import { createRiskCalculator } from './risk/calculator.js';
import { createPositionManager } from './position/manager.js';
import type { ParsedMessage } from './core/types.js';

const logger = createLogger('main');

/**
 * AlphaBuy V3 - Telegram Signal Copy Trading Bot
 *
 * Main entry point that orchestrates all components:
 * 1. Connects to Telegram channel to receive signals
 * 2. Parses signals and executes trades on Binance
 * 3. Manages positions, SL updates, and notifications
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

  // Initialize exchange
  const exchange = createExchange(config.exchange.name, config.exchange.credentials);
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

  // Initialize position manager
  const positionManager = createPositionManager(
    exchange,
    riskCalculator,
    notifier,
    config.risk
  );

  // Wire up command handlers before starting the bot
  notifier.setCommandHandlers({
    onStatus: async () => {
      const stats = await positionManager.getDailyStats();
      return {
        openPositions: stats.openPositions,
        totalPnl: stats.totalPnl,
        winningTrades: stats.winningTrades,
        losingTrades: stats.losingTrades,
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
  });

  // Start the notifier bot
  try {
    await notifier.start();
    logger.info('Notifier bot started');
  } catch (error) {
    logger.error({ error }, 'Failed to start notifier bot');
    process.exit(1);
  }

  // Sync positions with exchange on startup
  await positionManager.syncWithExchange();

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
          await positionManager.handleTradingSignal(message);
          break;
        case 'sl_update':
          await positionManager.handleStopLossUpdate(message);
          break;
        case 'close':
          await positionManager.handlePositionClose(message);
          break;
        case 'pending_summary':
          await positionManager.handlePendingOrdersSummary(message);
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

  // Log startup info
  const openPositions = await positionManager.getOpenPositions();
  logger.info({
    openPositions: openPositions.length,
    exchange: config.exchange.name,
    testnet: config.exchange.credentials.testnet,
  }, 'Bot is now running');

  // Handle graceful shutdown
  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Shutting down...');

    try {
      await listener.stop();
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
