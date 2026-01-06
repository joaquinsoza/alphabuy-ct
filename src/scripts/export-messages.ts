/**
 * Export messages from Telegram channel
 *
 * Usage: npm run export
 *
 * This script exports messages from the configured Telegram channel
 * and saves them to a JSON file for analysis.
 */

import { config as dotenvConfig } from 'dotenv';
import * as fs from 'fs';
import { createTelegramListener } from '../telegram/listener.js';

dotenvConfig();

async function exportMessages(): Promise<void> {
  const apiId = parseInt(process.env.TELEGRAM_API_ID ?? '0', 10);
  const apiHash = process.env.TELEGRAM_API_HASH ?? '';
  const phone = process.env.TELEGRAM_PHONE ?? '';
  const channelId = process.env.TELEGRAM_CHANNEL ?? '';

  if (!apiId || !apiHash || !phone || !channelId) {
    console.error('Missing required environment variables:');
    console.error('  TELEGRAM_API_ID');
    console.error('  TELEGRAM_API_HASH');
    console.error('  TELEGRAM_PHONE');
    console.error('  TELEGRAM_CHANNEL');
    process.exit(1);
  }

  console.log('Creating Telegram listener...');
  const listener = createTelegramListener({
    apiId,
    apiHash,
    phone,
    channelId,
  });

  console.log('Connecting to Telegram...');
  await listener.connect();

  console.log('Exporting messages...');
  const messages = await listener.exportMessages(500);

  console.log(`Exported ${messages.length} messages`);

  // Save to file
  const outputPath = './data/exported-messages.json';
  fs.mkdirSync('./data', { recursive: true });
  fs.writeFileSync(
    outputPath,
    JSON.stringify(messages, null, 2),
    'utf-8'
  );
  console.log(`Saved to ${outputPath}`);

  // Print summary
  const typeCounts: Record<string, number> = {};
  for (const msg of messages) {
    const type = msg.parsed.type;
    typeCounts[type] = (typeCounts[type] ?? 0) + 1;
  }

  console.log('\nMessage type breakdown:');
  for (const [type, count] of Object.entries(typeCounts)) {
    console.log(`  ${type}: ${count}`);
  }

  // Print some examples of each type
  console.log('\nExamples by type:');
  const seenTypes = new Set<string>();
  for (const msg of messages) {
    if (!seenTypes.has(msg.parsed.type)) {
      seenTypes.add(msg.parsed.type);
      console.log(`\n--- ${msg.parsed.type} ---`);
      console.log(`Raw: ${msg.text.substring(0, 200)}`);
      console.log(`Parsed:`, JSON.stringify(msg.parsed, null, 2).substring(0, 500));
    }
  }

  await listener.stop();
  console.log('\nDone!');
}

exportMessages().catch(console.error);
