/**
 * Test Signal Parser
 *
 * Fetches the last N messages from the channel and shows
 * how the bot would interpret each one - without executing trades.
 */

import { config } from 'dotenv';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import * as fs from 'fs';
import { parseMessage } from '../parser/signal-parser.js';
import type { ParsedMessage } from '../core/types.js';

config();

const SESSION_FILE = './data/telegram-session.txt';
const MESSAGE_COUNT = 100;

async function main(): Promise<void> {
  console.log('🔍 Signal Parser Test\n');
  console.log('=' .repeat(60));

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
  console.log(`📥 Fetching last ${MESSAGE_COUNT} messages...\n`);
  const messages = await client.getMessages(channel, { limit: MESSAGE_COUNT });

  // Parse and categorize
  const results: {
    orders: ParsedMessage[];
    slUpdates: ParsedMessage[];
    closes: ParsedMessage[];
    pendingSummaries: ParsedMessage[];
    unknown: ParsedMessage[];
  } = {
    orders: [],
    slUpdates: [],
    closes: [],
    pendingSummaries: [],
    unknown: [],
  };

  for (const msg of messages) {
    if (!msg.text) continue;

    const parsed = parseMessage(
      msg.text,
      new Date(msg.date * 1000),
      msg.id
    );

    switch (parsed.type) {
      case 'order':
        results.orders.push(parsed);
        break;
      case 'sl_update':
        results.slUpdates.push(parsed);
        break;
      case 'close':
        results.closes.push(parsed);
        break;
      case 'pending_summary':
        results.pendingSummaries.push(parsed);
        break;
      default:
        results.unknown.push(parsed);
    }
  }

  // Print summary
  console.log('📊 SUMMARY');
  console.log('=' .repeat(60));
  console.log(`Total messages: ${messages.length}`);
  console.log(`Orders (CREADA/EJECUTADA): ${results.orders.length}`);
  console.log(`SL Updates: ${results.slUpdates.length}`);
  console.log(`Position Closes: ${results.closes.length}`);
  console.log(`Pending Summaries: ${results.pendingSummaries.length}`);
  console.log(`Unknown/Other: ${results.unknown.length}`);
  console.log('');

  // Print orders
  if (results.orders.length > 0) {
    console.log('\n📈 ORDERS (Would create positions)');
    console.log('=' .repeat(60));

    for (const order of results.orders.reverse()) {
      if (order.type !== 'order') continue;

      const date = order.timestamp.toLocaleString();
      const status = order.status === 'created' ? '🟡 CREADA' : '🟢 EJECUTADA';
      const side = order.side.toUpperCase();
      const slLevels = order.stopLossLevels.join(', ');

      console.log(`\n[${date}] Message #${order.messageId}`);
      console.log(`  ${status} | ${side} ${order.orderType.toUpperCase()}`);
      console.log(`  Instrument: ${order.instrument}`);
      console.log(`  Price: $${order.price}`);
      console.log(`  Stop Loss Levels: $${slLevels}`);
      if (order.takeProfit) console.log(`  Take Profit: $${order.takeProfit}`);
      if (order.lotSize) console.log(`  Lot Size: ${order.lotSize.toUpperCase()}`);
      console.log(`  Raw: "${order.rawMessage.substring(0, 80)}..."`);
    }
  }

  // Print SL Updates
  if (results.slUpdates.length > 0) {
    console.log('\n\n🔄 STOP LOSS UPDATES');
    console.log('=' .repeat(60));

    for (const update of results.slUpdates.reverse()) {
      if (update.type !== 'sl_update') continue;

      const date = update.timestamp.toLocaleString();
      console.log(`\n[${date}] Message #${update.messageId}`);
      console.log(`  Instrument: ${update.instrument}`);
      console.log(`  New SL: $${update.newStopLoss}`);
      console.log(`  Raw: "${update.rawMessage.substring(0, 80)}..."`);
    }
  }

  // Print Closes
  if (results.closes.length > 0) {
    console.log('\n\n🏁 POSITION CLOSES');
    console.log('=' .repeat(60));

    for (const close of results.closes.reverse()) {
      if (close.type !== 'close') continue;

      const date = close.timestamp.toLocaleString();
      console.log(`\n[${date}] Message #${close.messageId}`);
      console.log(`  Instrument: ${close.instrument}`);
      console.log(`  Close Price: $${close.closePrice}`);
      console.log(`  Raw: "${close.rawMessage.substring(0, 80)}..."`);
    }
  }

  // Print some unknown messages for debugging
  if (results.unknown.length > 0) {
    console.log('\n\n❓ UNKNOWN MESSAGES (first 10)');
    console.log('=' .repeat(60));
    console.log('These messages were not recognized as trading signals:\n');

    for (const msg of results.unknown.slice(0, 10)) {
      const date = msg.timestamp.toLocaleString();
      const preview = msg.rawMessage.substring(0, 100).replace(/\n/g, ' ');
      console.log(`[${date}] #${msg.messageId}: "${preview}..."`);
    }
  }

  // Disconnect
  await client.disconnect();
  console.log('\n\n✅ Done!');
}

main().catch(console.error);
