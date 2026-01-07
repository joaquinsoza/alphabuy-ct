/**
 * Test Telegram Listener
 *
 * Simple script to verify we're receiving messages from Telegram.
 * Run with: pnpm tsx src/scripts/test-listener.ts
 */

import { config } from 'dotenv';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import * as fs from 'fs';

config();

const SESSION_FILE = './data/telegram-session.txt';

async function main(): Promise<void> {
  console.log('🔍 Testing Telegram Listener\n');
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

  // Get channel info
  const channelId = process.env.TELEGRAM_CHANNEL!;
  console.log(`📡 Channel ID from env: ${channelId}`);

  try {
    const channelEntity = await client.getEntity(channelId);
    console.log(`✅ Resolved channel entity:`);
    console.log(`   - ID: ${channelEntity.id}`);
    console.log(`   - Class: ${channelEntity.className}`);
    console.log(`   - Type: ${typeof channelEntity.id}`);

    const numericId = channelEntity.id;
    console.log(`\n📌 Using numeric ID: ${numericId} (type: ${typeof numericId})`);

    // Add catch-all handler to see ALL messages
    console.log('\n👂 Listening for ALL messages from ALL chats...');
    console.log('   (Send a message to ANY chat to verify connection)\n');
    console.log('='.repeat(60));

    let messageCount = 0;

    client.addEventHandler(
      async (event: NewMessageEvent) => {
        messageCount++;
        const chatId = event.chatId;
        const text = event.message.text?.substring(0, 50) || '[no text]';
        const isTarget = chatId?.toString() === numericId?.toString();

        console.log(`\n📨 Message #${messageCount}:`);
        console.log(`   Chat ID: ${chatId} (type: ${typeof chatId})`);
        console.log(`   Target ID: ${numericId} (type: ${typeof numericId})`);
        console.log(`   Matches target: ${isTarget ? '✅ YES' : '❌ NO'}`);
        console.log(`   Text: "${text}..."`);

        // Check different comparison methods
        console.log(`\n   Comparison tests:`);
        console.log(`   - String ==: ${String(chatId) == String(numericId)}`);
        console.log(`   - chatId value: ${chatId}`);
        console.log(`   - numericId value: ${numericId}`);
      },
      new NewMessage({})
    );

    // Keep running
    console.log('\n⏳ Waiting for messages... (Press Ctrl+C to stop)\n');

    // Keep the process alive
    await new Promise(() => {});

  } catch (error) {
    console.error('❌ Error:', error);
  }
}

main().catch(console.error);
