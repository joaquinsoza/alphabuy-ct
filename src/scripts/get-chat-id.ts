/**
 * Get your Telegram Chat ID
 *
 * Usage: pnpm run get-chat-id
 *
 * This script starts the bot and listens for messages.
 * Send any message to your bot and it will reply with your chat ID.
 */

import { config as dotenvConfig } from 'dotenv';
import { createTelegramNotifier } from '../telegram/notifier.js';

dotenvConfig();

async function getChatId(): Promise<void> {
  const botToken = process.env.TELEGRAM_BOT_TOKEN;

  if (!botToken) {
    console.error('Missing TELEGRAM_BOT_TOKEN in .env file');
    process.exit(1);
  }

  console.log('Starting bot to detect your chat ID...');
  console.log('Send any message to your bot on Telegram.\n');

  const notifier = createTelegramNotifier(botToken, 'temp');

  // Start in chat ID detection mode
  await notifier.start(true);

  console.log('Waiting for messages... Press Ctrl+C to exit.\n');

  // Handle shutdown
  process.on('SIGINT', () => {
    console.log('\nShutting down...');
    notifier.stop();
    process.exit(0);
  });
}

getChatId().catch(console.error);
