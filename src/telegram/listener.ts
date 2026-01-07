import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import * as readline from 'readline';
import * as fs from 'fs';
import * as path from 'path';
import { createLogger } from '../core/logger.js';
import { parseMessage } from '../parser/signal-parser.js';
import type { ParsedMessage } from '../core/types.js';
import type { Entity } from 'telegram/define.js';

const logger = createLogger('telegram-listener');

// Session file path
const SESSION_FILE = './data/telegram-session.txt';

// Polling interval (ms) - check for new messages every 3 seconds
const POLL_INTERVAL_MS = 3000;

/**
 * Telegram Channel Listener (Polling-based)
 *
 * Uses MTProto API to monitor a channel for new messages via polling.
 * Polling is more reliable than events for large/popular channels.
 * Requires user authentication (not bot) to read from channels.
 */
export class TelegramListener {
  private client: TelegramClient | null = null;
  private session: StringSession;
  private apiId: number;
  private apiHash: string;
  private phone: string;
  private channelId: string;
  private messageHandler: ((message: ParsedMessage) => Promise<void>) | null = null;
  private running = false;
  private pollInterval: NodeJS.Timeout | null = null;
  private lastMessageId: number = 0;
  private channelEntity: Entity | null = null;

  constructor(config: {
    apiId: number;
    apiHash: string;
    phone: string;
    channelId: string;
  }) {
    this.apiId = config.apiId;
    this.apiHash = config.apiHash;
    this.phone = config.phone;
    this.channelId = config.channelId;

    // Load saved session if exists
    this.session = this.loadSession();
  }

  private loadSession(): StringSession {
    try {
      const sessionDir = path.dirname(SESSION_FILE);
      if (!fs.existsSync(sessionDir)) {
        fs.mkdirSync(sessionDir, { recursive: true });
      }

      if (fs.existsSync(SESSION_FILE)) {
        const sessionString = fs.readFileSync(SESSION_FILE, 'utf-8').trim();
        if (sessionString) {
          logger.info('Loaded existing session');
          return new StringSession(sessionString);
        }
      }
    } catch (error) {
      logger.warn({ error }, 'Failed to load session, starting fresh');
    }
    return new StringSession('');
  }

  private saveSession(): void {
    try {
      const sessionString = this.session.save();
      fs.writeFileSync(SESSION_FILE, sessionString);
      logger.info('Session saved');
    } catch (error) {
      logger.error({ error }, 'Failed to save session');
    }
  }

  /**
   * Set handler for parsed messages
   */
  onMessage(handler: (message: ParsedMessage) => Promise<void>): void {
    this.messageHandler = handler;
  }

  /**
   * Connect to Telegram and authenticate
   */
  async connect(): Promise<void> {
    this.client = new TelegramClient(this.session, this.apiId, this.apiHash, {
      connectionRetries: 5,
    });

    await this.client.start({
      phoneNumber: async () => this.phone,
      phoneCode: async () => await this.promptInput('Enter the code you received: '),
      password: async () => await this.promptInput('Enter your 2FA password (if any): '),
      onError: (err) => {
        logger.error({ error: err }, 'Telegram auth error');
        throw err;
      },
    });

    // Save session after successful auth
    this.saveSession();
    logger.info('Connected to Telegram');
  }

  private async promptInput(prompt: string): Promise<string> {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    return new Promise((resolve) => {
      rl.question(prompt, (answer) => {
        rl.close();
        resolve(answer);
      });
    });
  }

  /**
   * Start listening for new messages (polling-based)
   */
  async startListening(): Promise<void> {
    if (!this.client) {
      throw new Error('Client not connected. Call connect() first.');
    }

    if (this.running) {
      logger.warn('Listener already running');
      return;
    }

    this.running = true;

    // Resolve channel entity
    try {
      this.channelEntity = await this.client.getEntity(this.channelId);
      logger.info(
        {
          channelId: this.channelId,
          entityId: this.channelEntity.id?.toString(),
          entityClassName: this.channelEntity.className,
        },
        'Resolved channel entity'
      );
    } catch (error) {
      logger.error({ channelId: this.channelId, error }, 'Failed to resolve channel');
      throw error;
    }

    // Get the latest message ID to start from (don't process old messages)
    try {
      const recentMessages = await this.client.getMessages(this.channelEntity, { limit: 1 });
      if (recentMessages.length > 0 && recentMessages[0]) {
        this.lastMessageId = recentMessages[0].id;
        logger.info({ lastMessageId: this.lastMessageId }, 'Initialized from latest message');
      }
    } catch (error) {
      logger.warn({ error }, 'Failed to get initial message ID, starting from 0');
    }

    // Start polling
    this.pollInterval = setInterval(() => {
      this.pollForMessages().catch((error) => {
        logger.error({ error }, 'Error during polling');
      });
    }, POLL_INTERVAL_MS);

    logger.info(
      {
        channelId: this.channelId,
        pollInterval: POLL_INTERVAL_MS,
        lastMessageId: this.lastMessageId,
      },
      'Started polling for messages'
    );
  }

  /**
   * Poll for new messages from the channel
   */
  private async pollForMessages(): Promise<void> {
    if (!this.client || !this.channelEntity || !this.running) {
      return;
    }

    try {
      // Fetch recent messages (limit 10 to catch any we might have missed)
      const messages = await this.client.getMessages(this.channelEntity, { limit: 10 });

      // Filter for new messages (ID > lastMessageId) and sort by ID ascending
      const newMessages = messages
        .filter((msg) => msg.id > this.lastMessageId)
        .sort((a, b) => a.id - b.id);

      if (newMessages.length > 0) {
        logger.debug({ count: newMessages.length }, 'Found new messages');

        for (const message of newMessages) {
          await this.handleMessage(message);
          this.lastMessageId = message.id;
        }
      }
    } catch (error) {
      // Log but don't crash on network errors
      logger.warn({ error }, 'Failed to poll messages (will retry)');
    }
  }

  /**
   * Handle a single message
   */
  private async handleMessage(message: { id: number; text?: string; date: number }): Promise<void> {
    if (!message.text) {
      logger.debug({ messageId: message.id }, 'Received non-text message, ignoring');
      return;
    }

    logger.debug({ messageId: message.id, text: message.text.substring(0, 100) }, 'New message');

    // Parse the message
    const parsed = parseMessage(
      message.text,
      new Date(message.date * 1000),
      message.id
    );

    // Log raw message for debugging
    logger.info(
      {
        type: parsed.type,
        messageId: message.id,
        raw: message.text,
      },
      'Parsed message'
    );

    // Call handler if set
    if (this.messageHandler && parsed.type !== 'unknown') {
      try {
        await this.messageHandler(parsed);
      } catch (error) {
        logger.error({ error, parsed }, 'Error in message handler');
      }
    }
  }

  /**
   * Stop listening and disconnect
   */
  async stop(): Promise<void> {
    this.running = false;

    // Clear polling interval
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
      logger.info('Stopped polling');
    }

    if (this.client) {
      await this.client.disconnect();
      logger.info('Disconnected from Telegram');
    }
  }

  /**
   * Export recent messages (for analysis/testing)
   */
  async exportMessages(limit: number = 500): Promise<Array<{
    id: number;
    text: string;
    date: Date;
    parsed: ParsedMessage;
  }>> {
    if (!this.client) {
      throw new Error('Client not connected');
    }

    const channelEntity = await this.client.getEntity(this.channelId);
    const messages = await this.client.getMessages(channelEntity, { limit });

    const results = [];
    for (const msg of messages) {
      if (msg.text) {
        const parsed = parseMessage(
          msg.text,
          new Date(msg.date * 1000),
          msg.id
        );
        results.push({
          id: msg.id,
          text: msg.text,
          date: new Date(msg.date * 1000),
          parsed,
        });
      }
    }

    return results;
  }
}

/**
 * Create and configure a Telegram listener
 */
export function createTelegramListener(config: {
  apiId: number;
  apiHash: string;
  phone: string;
  channelId: string;
}): TelegramListener {
  return new TelegramListener(config);
}
