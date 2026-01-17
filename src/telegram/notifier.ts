import { Bot } from 'grammy';
import { createLogger } from '../core/logger.js';
import type {
  Notification,
  NotificationType,
  TradingSignal,
  OrderResult,
  Position,
  TrackedPosition,
} from '../core/types.js';

const logger = createLogger('telegram-notifier');

/**
 * Telegram Notifier Bot
 *
 * Sends notifications to the user via a Telegram bot.
 * Uses grammy library for bot API.
 */
export interface BotCommandHandlers {
  onStatus: () => Promise<{
    openPositions: number;
    totalPnl: number;
    winningTrades: number;
    losingTrades: number;
  }>;
  onBalance: () => Promise<{
    available: number;
    total: number;
    unrealizedPnl: number;
  }>;
  onStats: () => Promise<{
    totalTrades: number;
    winningTrades: number;
    losingTrades: number;
    winRate: number;
    totalPnl: number;
    avgPnlPerTrade: number;
    bestTrade: number;
    worstTrade: number;
    firstTradeDate: Date | null;
  }>;
  onTest?: (rawMessage: string) => Promise<{ success: boolean; message: string }>;
}

export class TelegramNotifier {
  private bot: Bot;
  private chatId: string;
  private enabled = true;
  private handlers: BotCommandHandlers | null = null;

  constructor(botToken: string, chatId: string) {
    this.bot = new Bot(botToken);
    this.chatId = chatId;
  }

  /**
   * Register command handlers
   */
  setCommandHandlers(handlers: BotCommandHandlers): void {
    this.handlers = handlers;
  }

  /**
   * Start the bot (required for sending messages)
   * @param listenForChatId - If true, logs incoming chat IDs (for setup)
   */
  async start(listenForChatId = false): Promise<void> {
    try {
      const me = await this.bot.api.getMe();
      logger.info({ botUsername: me.username }, 'Notifier bot started');

      if (listenForChatId) {
        logger.info('Chat ID detection mode enabled. Send a message to the bot to see your chat ID.');

        this.bot.on('message', (ctx) => {
          const chatId = ctx.chat.id;
          const username = ctx.from?.username ?? 'unknown';
          const firstName = ctx.from?.first_name ?? 'unknown';

          logger.info({
            chatId,
            username,
            firstName,
          }, '>>> YOUR CHAT ID - Copy this to your .env file <<<');

          ctx.reply(`Your chat ID is: <code>${chatId}</code>\n\nCopy this to your .env file as TELEGRAM_CHAT_ID`, {
            parse_mode: 'HTML',
          });
        });
      }

      // Register command handlers
      this.registerCommands();

      // Start polling for messages/commands
      this.bot.start();
    } catch (error) {
      logger.error({ error }, 'Failed to start notifier bot');
      throw error;
    }
  }

  /**
   * Register bot commands
   */
  private registerCommands(): void {
    // /help command
    this.bot.command('help', async (ctx) => {
      const message = `
<b>🤖 AlphaBuy Bot Commands</b>

/status - Show today's trading stats
/stats - Show all-time performance (since inception)
/balance - Show account balance
/positions - Show open positions
/test "signal" - Test a signal (executes real orders!)
/help - Show this help message
      `.trim();

      await ctx.reply(message, { parse_mode: 'HTML' });
    });

    // /status command
    this.bot.command('status', async (ctx) => {
      if (!this.handlers) {
        await ctx.reply('Bot not fully initialized yet.');
        return;
      }

      try {
        const stats = await this.handlers.onStatus();
        const winRate = (stats.winningTrades + stats.losingTrades) > 0
          ? ((stats.winningTrades / (stats.winningTrades + stats.losingTrades)) * 100).toFixed(1)
          : '0.0';

        const pnlEmoji = stats.totalPnl >= 0 ? '💰' : '📉';
        const pnlText = stats.totalPnl >= 0
          ? `+$${stats.totalPnl.toFixed(2)}`
          : `-$${Math.abs(stats.totalPnl).toFixed(2)}`;

        const message = `
<b>📊 Today's Status</b>

<b>Open Positions:</b> ${stats.openPositions}
<b>Wins:</b> ${stats.winningTrades} | <b>Losses:</b> ${stats.losingTrades}
<b>Win Rate:</b> ${winRate}%
${pnlEmoji} <b>P&L Today:</b> ${pnlText}
        `.trim();

        await ctx.reply(message, { parse_mode: 'HTML' });
      } catch (error) {
        logger.error({ error }, 'Error handling /status command');
        await ctx.reply('Error fetching status.');
      }
    });

    // /stats command - All-time performance
    this.bot.command('stats', async (ctx) => {
      if (!this.handlers) {
        await ctx.reply('Bot not fully initialized yet.');
        return;
      }

      try {
        const stats = await this.handlers.onStats();

        const pnlEmoji = stats.totalPnl >= 0 ? '💰' : '📉';
        const pnlText = stats.totalPnl >= 0
          ? `+$${stats.totalPnl.toFixed(2)}`
          : `-$${Math.abs(stats.totalPnl).toFixed(2)}`;

        const avgText = stats.avgPnlPerTrade >= 0
          ? `+$${stats.avgPnlPerTrade.toFixed(2)}`
          : `-$${Math.abs(stats.avgPnlPerTrade).toFixed(2)}`;

        const bestText = `+$${stats.bestTrade.toFixed(2)}`;
        const worstText = stats.worstTrade >= 0
          ? `+$${stats.worstTrade.toFixed(2)}`
          : `-$${Math.abs(stats.worstTrade).toFixed(2)}`;

        const sinceDate = stats.firstTradeDate
          ? stats.firstTradeDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
          : 'N/A';

        const message = `
<b>📈 All-Time Performance</b>
<i>Since ${sinceDate}</i>

<b>Total Trades:</b> ${stats.totalTrades}
<b>Wins:</b> ${stats.winningTrades} | <b>Losses:</b> ${stats.losingTrades}
<b>Win Rate:</b> ${stats.winRate.toFixed(1)}%

${pnlEmoji} <b>Total P&L:</b> ${pnlText}
<b>Avg per Trade:</b> ${avgText}

<b>Best Trade:</b> ${bestText}
<b>Worst Trade:</b> ${worstText}
        `.trim();

        await ctx.reply(message, { parse_mode: 'HTML' });
      } catch (error) {
        logger.error({ error }, 'Error handling /stats command');
        await ctx.reply('Error fetching stats.');
      }
    });

    // /balance command
    this.bot.command('balance', async (ctx) => {
      if (!this.handlers) {
        await ctx.reply('Bot not fully initialized yet.');
        return;
      }

      try {
        const balance = await this.handlers.onBalance();

        const message = `
<b>💵 Account Balance</b>

<b>Available:</b> $${balance.available.toFixed(2)}
<b>Total:</b> $${balance.total.toFixed(2)}
<b>Unrealized P&L:</b> $${balance.unrealizedPnl.toFixed(2)}
        `.trim();

        await ctx.reply(message, { parse_mode: 'HTML' });
      } catch (error) {
        logger.error({ error }, 'Error handling /balance command');
        await ctx.reply('Error fetching balance.');
      }
    });

    // /positions command (alias for status)
    this.bot.command('positions', async (ctx) => {
      if (!this.handlers) {
        await ctx.reply('Bot not fully initialized yet.');
        return;
      }

      try {
        const stats = await this.handlers.onStatus();

        if (stats.openPositions === 0) {
          await ctx.reply('No open positions.');
          return;
        }

        const message = `
<b>📈 Open Positions</b>

<b>Count:</b> ${stats.openPositions}

<i>Use /status for full details</i>
        `.trim();

        await ctx.reply(message, { parse_mode: 'HTML' });
      } catch (error) {
        logger.error({ error }, 'Error handling /positions command');
        await ctx.reply('Error fetching positions.');
      }
    });

    // /test command - execute a signal as if it came from VIP channel
    this.bot.command('test', async (ctx) => {
      if (!this.handlers?.onTest) {
        await ctx.reply('Test handler not configured.');
        return;
      }

      const text = ctx.message?.text ?? '';
      // Extract content between quotes: /test "signal here"
      const match = text.match(/\/test\s+[""](.+)[""]$/s);

      if (!match?.[1]) {
        await ctx.reply(
          '<b>Usage:</b> /test "signal text"\n\n' +
          '<b>Examples:</b>\n' +
          '<code>/test "🚀 SL ETHUSD $3164"</code>\n' +
          '<code>/test "Buy limit Creada BTCUSD $95000, Sl: 90000; Lotaje: Medio"</code>',
          { parse_mode: 'HTML' }
        );
        return;
      }

      const rawSignal = match[1];
      await ctx.reply(`<b>🧪 Testing signal:</b>\n<code>${rawSignal}</code>\n\n<i>Processing...</i>`, { parse_mode: 'HTML' });

      try {
        const result = await this.handlers.onTest(rawSignal);
        if (result.success) {
          await ctx.reply(`<b>✅ Test Complete</b>\n\n${result.message}`, { parse_mode: 'HTML' });
        } else {
          await ctx.reply(`<b>❌ Test Failed</b>\n\n${result.message}`, { parse_mode: 'HTML' });
        }
      } catch (error) {
        logger.error({ error, rawSignal }, 'Error handling /test command');
        await ctx.reply(`<b>❌ Error:</b> ${error instanceof Error ? error.message : String(error)}`, { parse_mode: 'HTML' });
      }
    });

    logger.debug('Bot commands registered');
  }

  /**
   * Stop the bot polling
   */
  stop(): void {
    this.bot.stop();
  }

  /**
   * Enable/disable notifications
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    logger.info({ enabled }, 'Notifications enabled state changed');
  }

  /**
   * Send a raw message
   */
  async send(message: string, parseMode: 'HTML' | 'Markdown' = 'HTML'): Promise<void> {
    if (!this.enabled) {
      logger.debug('Notifications disabled, skipping');
      return;
    }

    try {
      await this.bot.api.sendMessage(this.chatId, message, {
        parse_mode: parseMode,
      });
      logger.debug({ length: message.length }, 'Notification sent');
    } catch (error) {
      logger.error({ error }, 'Failed to send notification');
    }
  }

  /**
   * Send a structured notification
   */
  async notify(notification: Notification): Promise<void> {
    const message = this.formatNotification(notification);
    await this.send(message);
  }

  // ============================================================================
  // Pre-built Notification Methods
  // ============================================================================

  /**
   * Notify when a new signal is received
   */
  async signalReceived(signal: TradingSignal): Promise<void> {
    const slText = signal.stopLossLevels.length > 0
      ? signal.stopLossLevels.join(', ')
      : 'N/A';

    const message = `
<b>📨 New Signal Received</b>

<b>Type:</b> ${signal.side.toUpperCase()} ${signal.orderType.toUpperCase()}
<b>Status:</b> ${signal.status === 'created' ? '🟡 PENDING' : '🟢 EXECUTED'}
<b>Instrument:</b> ${signal.instrument}
<b>Price:</b> $${signal.price.toLocaleString()}
<b>Stop Loss:</b> $${slText}
${signal.takeProfit ? `<b>Take Profit:</b> $${signal.takeProfit.toLocaleString()}` : ''}
${signal.lotSize ? `<b>Lot Size:</b> ${signal.lotSize.toUpperCase()}` : ''}

<i>Processing signal...</i>
`.trim();

    await this.send(message);
  }

  /**
   * Notify when an order is placed
   */
  async orderPlaced(order: OrderResult, riskInfo?: {
    marginUsed: number;
    riskPercent: number;
    leverage: number;
  }): Promise<void> {
    const message = `
<b>✅ Order Placed</b>

<b>Order ID:</b> <code>${order.orderId}</code>
<b>Symbol:</b> ${order.symbol}
<b>Side:</b> ${order.side.toUpperCase()}
<b>Type:</b> ${order.type.toUpperCase()}
<b>Price:</b> $${order.price.toLocaleString()}
<b>Quantity:</b> ${order.quantity}
${riskInfo ? `
<b>Margin Used:</b> $${riskInfo.marginUsed.toFixed(2)}
<b>Risk:</b> ${riskInfo.riskPercent.toFixed(2)}%
<b>Leverage:</b> ${riskInfo.leverage}x` : ''}
`.trim();

    await this.send(message);
  }

  /**
   * Notify when an order is filled
   */
  async orderFilled(order: OrderResult): Promise<void> {
    const message = `
<b>🎯 Order Filled!</b>

<b>Symbol:</b> ${order.symbol}
<b>Side:</b> ${order.side.toUpperCase()}
<b>Fill Price:</b> $${(order.avgFillPrice ?? order.price).toLocaleString()}
<b>Quantity:</b> ${order.filledQuantity}

<i>Position is now active!</i>
`.trim();

    await this.send(message);
  }

  /**
   * Notify when stop loss is updated
   */
  async stopLossUpdated(
    symbol: string,
    oldSl: number,
    newSl: number,
    inProfit: boolean
  ): Promise<void> {
    const emoji = inProfit ? '🚀' : '⚠️';
    const profitText = inProfit ? '(In Profit - Safe!)' : '(Still at Risk)';

    const message = `
<b>${emoji} Stop Loss Updated</b>

<b>Symbol:</b> ${symbol}
<b>Old SL:</b> $${oldSl.toLocaleString()}
<b>New SL:</b> $${newSl.toLocaleString()}
${profitText}
`.trim();

    await this.send(message);
  }

  /**
   * Notify when a position is closed
   */
  async positionClosed(
    position: TrackedPosition,
    closePrice: number,
    pnl: number
  ): Promise<void> {
    const emoji = pnl >= 0 ? '💰' : '📉';
    const pnlText = pnl >= 0 ? `+$${pnl.toFixed(2)}` : `-$${Math.abs(pnl).toFixed(2)}`;

    const message = `
<b>${emoji} Position Closed</b>

<b>Symbol:</b> ${position.symbol}
<b>Side:</b> ${position.side.toUpperCase()}
<b>Entry:</b> $${position.entryPrice.toLocaleString()}
<b>Exit:</b> $${closePrice.toLocaleString()}
<b>P&L:</b> <b>${pnlText}</b>
`.trim();

    await this.send(message);
  }

  /**
   * Notify on error
   */
  async error(title: string, error: Error | string, context?: Record<string, unknown>): Promise<void> {
    const errorMsg = error instanceof Error ? error.message : error;
    const contextText = context
      ? `\n<pre>${JSON.stringify(context, null, 2)}</pre>`
      : '';

    const message = `
<b>❌ Error: ${title}</b>

${errorMsg}
${contextText}
`.trim();

    await this.send(message);
  }

  /**
   * Send daily summary
   */
  async dailySummary(stats: {
    totalTrades: number;
    winningTrades: number;
    losingTrades: number;
    totalPnl: number;
    openPositions: number;
    accountBalance: number;
  }): Promise<void> {
    const winRate = stats.totalTrades > 0
      ? ((stats.winningTrades / stats.totalTrades) * 100).toFixed(1)
      : '0.0';

    const pnlEmoji = stats.totalPnl >= 0 ? '💰' : '📉';
    const pnlText = stats.totalPnl >= 0
      ? `+$${stats.totalPnl.toFixed(2)}`
      : `-$${Math.abs(stats.totalPnl).toFixed(2)}`;

    const message = `
<b>📊 Daily Summary</b>

<b>Trades Today:</b> ${stats.totalTrades}
<b>Wins:</b> ${stats.winningTrades} | <b>Losses:</b> ${stats.losingTrades}
<b>Win Rate:</b> ${winRate}%

${pnlEmoji} <b>Total P&L:</b> ${pnlText}

<b>Open Positions:</b> ${stats.openPositions}
<b>Account Balance:</b> $${stats.accountBalance.toFixed(2)}
`.trim();

    await this.send(message);
  }

  /**
   * Send startup message
   */
  async botStarted(): Promise<void> {
    const message = `
<b>🤖 AlphaBuy Bot Started</b>

Bot is now monitoring the VIP Trading channel.
All signals will be processed automatically.

<i>Use /status for current positions</i>
`.trim();

    await this.send(message);
  }

  // ============================================================================
  // Private Helpers
  // ============================================================================

  private formatNotification(notification: Notification): string {
    const icons: Record<NotificationType, string> = {
      signal_received: '📨',
      order_placed: '✅',
      order_filled: '🎯',
      sl_updated: '🚀',
      position_closed: '💰',
      error: '❌',
      daily_summary: '📊',
    };

    const icon = icons[notification.type] ?? '📌';
    return `<b>${icon} ${notification.title}</b>\n\n${notification.message}`;
  }
}

/**
 * Create notifier instance
 */
export function createTelegramNotifier(
  botToken: string,
  chatId: string
): TelegramNotifier {
  return new TelegramNotifier(botToken, chatId);
}
