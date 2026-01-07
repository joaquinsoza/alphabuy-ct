/**
 * Test Raw Updates from Telegram
 *
 * Tests if we receive ANY updates from Telegram, including channel messages.
 * Run with: pnpm tsx src/scripts/test-raw-updates.ts
 */

import { config } from 'dotenv';
import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import * as fs from 'fs';

config();

const SESSION_FILE = './data/telegram-session.txt';

async function main(): Promise<void> {
  console.log('🔍 Testing Raw Telegram Updates\n');
  console.log('='.repeat(60));

  // Load session
  let sessionString = '';
  if (fs.existsSync(SESSION_FILE)) {
    sessionString = fs.readFileSync(SESSION_FILE, 'utf-8').trim();
  }

  if (!sessionString) {
    console.error('❌ No session found.');
    process.exit(1);
  }

  const session = new StringSession(sessionString);
  const client = new TelegramClient(
    session,
    Number(process.env.TELEGRAM_API_ID),
    process.env.TELEGRAM_API_HASH!,
    {
      connectionRetries: 5,
    }
  );

  await client.connect();
  console.log('✅ Connected to Telegram\n');

  const channelId = process.env.TELEGRAM_CHANNEL!;
  console.log(`📡 Target channel: ${channelId}`);

  // Resolve channel
  const channelEntity = await client.getEntity(channelId);
  console.log(`✅ Channel resolved: ${channelEntity.id}\n`);

  // Add raw update handler - catches EVERYTHING
  client.addEventHandler((update: unknown) => {
    const updateObj = update as Record<string, unknown>;
    console.log("🚀 | main | updateObj:", updateObj)
    const updateType = updateObj.className as string ?? 'unknown';

    // Skip user status updates (too noisy)
    if (updateType === 'UpdateUserStatus') return;

    console.log(`\n📨 RAW UPDATE: ${updateType}`);

    // Show all available IDs from the update
    const channelId = updateObj.channelId;
    const chatId = updateObj.chatId;
    const peerId = updateObj.peerId;
    const message = updateObj.message as Record<string, unknown> | undefined;

    if (channelId) console.log(`   📍 Channel ID: ${channelId}`);
    if (chatId) console.log(`   📍 Chat ID: ${chatId}`);
    if (peerId) console.log(`   📍 Peer ID: ${JSON.stringify(peerId)}`);

    // For channel messages, extract the important info
    if (updateType === 'UpdateNewChannelMessage' || updateType === 'UpdateNewMessage') {
      if (message) {
        const msgPeerId = message.peerId as Record<string, unknown> | undefined;
        console.log(`   📍 Message Peer: ${JSON.stringify(msgPeerId)}`);
        console.log(`   📝 Message: ${String(message.message ?? '').substring(0, 100)}`);
        console.log(`   🕐 Date: ${message.date}`);
      }
    }

    // For view updates, show the channel
    if (updateType === 'UpdateChannelMessageViews' || updateType === 'UpdateReadChannelInbox') {
      console.log(`   👁️ Views/Read update for channel`);
    }

    // Show raw keys for debugging unknown updates
    if (updateType === 'unknown') {
      const keys = Object.keys(updateObj).filter(k => k !== 'client' && k !== '_client');
      console.log(`   🔑 Keys: ${keys.join(', ')}`);
    }
  });

  console.log('👂 Listening for ALL raw updates...');
  console.log('   Send a message ANYWHERE to test\n');
  console.log('='.repeat(60));

  // Also try fetching recent messages to confirm we can access the channel
  console.log('\n📥 Fetching last 3 messages from channel to verify access...\n');
  const messages = await client.getMessages(channelEntity, { limit: 3 });

  for (const msg of messages) {
    console.log(`   [${new Date(msg.date * 1000).toLocaleTimeString()}] ${msg.text?.substring(0, 60)}...`);
  }

  console.log('\n✅ Channel access confirmed! Waiting for live updates...\n');

  // Keep running
  await new Promise(() => {});
}

main().catch(console.error);
