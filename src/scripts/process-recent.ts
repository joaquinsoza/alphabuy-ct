/**
 * Process Recent Messages
 *
 * Fetches and processes the last N messages from the channel.
 * Use this to catch up on missed signals.
 *
 * Usage:
 *   pnpm tsx src/scripts/process-recent.ts [count]           # Preview only
 *   pnpm tsx src/scripts/process-recent.ts [count] --execute # Actually place orders
 *
 * Example:
 *   pnpm tsx src/scripts/process-recent.ts 4
 *   pnpm tsx src/scripts/process-recent.ts 4 --execute
 */

import { config } from 'dotenv';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import * as fs from 'fs';
import { parseMessage } from '../parser/signal-parser.js';
import { loadConfig } from '../core/config.js';
import { initDatabase, closeDatabase } from '../database/client.js';
import { createExchange } from '../exchange/factory.js';
import { createRiskCalculator } from '../risk/calculator.js';
import { createTelegramNotifier } from '../telegram/notifier.js';
import { createPositionManager } from '../position/manager.js';
import type { ParsedMessage, TradingSignal } from '../core/types.js';

config();

const SESSION_FILE = './data/telegram-session.txt';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const count = parseInt(args.find(a => !a.startsWith('--')) ?? '4', 10);
  const shouldExecute = args.includes('--execute');

  console.log(`\n📥 Processing last ${count} messages from channel`);
  console.log(`   Mode: ${shouldExecute ? '🔴 EXECUTE (will place real orders!)' : '🟢 PREVIEW only'}\n`);
  console.log('='.repeat(60));

  // Load session
  let sessionString = '';
  if (fs.existsSync(SESSION_FILE)) {
    sessionString = fs.readFileSync(SESSION_FILE, 'utf-8').trim();
  }

  if (!sessionString) {
    console.error('❌ No session found. Run the main bot first to authenticate.');
    process.exit(1);
  }

  const session = new StringSession(sessionString);
  const client = new TelegramClient(
    session,
    Number(process.env.TELEGRAM_API_ID),
    process.env.TELEGRAM_API_HASH!,
    { connectionRetries: 5 }
  );

  await client.connect();
  console.log('✅ Connected to Telegram\n');

  // Get channel
  const channelId = process.env.TELEGRAM_CHANNEL!;
  const channel = await client.getEntity(channelId);

  // Fetch messages
  const messages = await client.getMessages(channel, { limit: count });

  // Parse and display
  const parsed: ParsedMessage[] = [];

  for (const msg of messages.reverse()) { // Reverse to show oldest first
    if (!msg.text) continue;

    const result = parseMessage(
      msg.text,
      new Date(msg.date * 1000),
      msg.id
    );

    parsed.push(result);

    const date = new Date(msg.date * 1000).toLocaleString();
    console.log(`\n[${date}] Message #${msg.id}`);
    console.log(`   Type: ${result.type}`);

    if (result.type === 'order') {
      const signal = result as TradingSignal;
      console.log(`   Status: ${signal.status} (${signal.status === 'created' ? 'CREADA' : signal.status === 'executed' ? 'EJECUTADA' : 'DIRECT'})`);
      console.log(`   Side: ${signal.side.toUpperCase()}`);
      console.log(`   Instrument: ${signal.instrument}`);
      console.log(`   Price: $${signal.price}`);
      console.log(`   Stop Loss: $${signal.stopLossLevels.join(', $')}`);
      console.log(`   Lot Size: ${signal.lotSize ?? 'N/A'}`);
    } else if (result.type === 'sl_update') {
      console.log(`   Instrument: ${result.instrument}`);
      console.log(`   New SL: $${result.newStopLoss}`);
    } else if (result.type === 'close') {
      console.log(`   Instrument: ${result.instrument}`);
      console.log(`   Close Price: $${result.closePrice}`);
    }

    console.log(`   Raw: "${msg.text.substring(0, 80)}..."`);
  }

  // Summary
  const orders = parsed.filter((p) => p.type === 'order') as TradingSignal[];
  const creada = orders.filter((o) => o.status === 'created');
  const ejecutada = orders.filter((o) => o.status === 'executed');
  const direct = orders.filter((o) => o.status === 'direct');

  console.log('\n' + '='.repeat(60));
  console.log('📊 SUMMARY');
  console.log(`   Total messages: ${parsed.length}`);
  console.log(`   CREADA (limit orders): ${creada.length}`);
  console.log(`   EJECUTADA (filled): ${ejecutada.length}`);
  console.log(`   DIRECT (Compra/Venta): ${direct.length}`);

  if (creada.length > 0) {
    console.log('\n🟡 CREADA orders to place:');
    for (const order of creada) {
      console.log(`   - ${order.side.toUpperCase()} ${order.instrument} @ $${order.price} (SL: $${order.stopLossLevels[1] ?? order.stopLossLevels[0]})`);
    }
  }

  // Execute orders if requested
  if (shouldExecute && creada.length > 0) {
    console.log('\n' + '='.repeat(60));
    console.log('🚀 EXECUTING ORDERS...\n');

    // Initialize all components
    const appConfig = loadConfig();
    initDatabase(appConfig.database.url);

    const exchange = createExchange(appConfig.exchange.name, appConfig.exchange.credentials);
    await exchange.connect();

    const balance = await exchange.getBalance();
    console.log(`💰 Account balance: $${balance.available.toFixed(2)} available\n`);

    const notifier = createTelegramNotifier(appConfig.telegram.botToken, appConfig.telegram.chatId);
    const riskCalculator = createRiskCalculator(appConfig.risk);
    const positionManager = createPositionManager(exchange, riskCalculator, notifier, appConfig.risk);

    // Process each CREADA order
    for (const signal of creada) {
      console.log(`\n📈 Processing: ${signal.side.toUpperCase()} ${signal.instrument} @ $${signal.price}`);
      try {
        await positionManager.handleTradingSignal(signal);
        console.log(`   ✅ Order processed successfully`);
      } catch (error) {
        console.error(`   ❌ Error:`, error instanceof Error ? error.message : error);
      }
    }

    await closeDatabase();
    console.log('\n✅ All orders processed!');
  } else if (shouldExecute && creada.length === 0) {
    console.log('\n⚠️  No CREADA orders to execute.');
  } else if (!shouldExecute && creada.length > 0) {
    console.log('\n💡 To execute these orders, run:');
    console.log(`   pnpm tsx src/scripts/process-recent.ts ${count} --execute`);
  }

  await client.disconnect();
  console.log('\n✅ Done!\n');
}

main().catch(console.error);
