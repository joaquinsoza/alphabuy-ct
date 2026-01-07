import { TelegramClient } from 'telegram';
import { StringSession } from 'telegram/sessions/index.js';
import { NewMessage, type NewMessageEvent } from 'telegram/events/index.js';
import * as readline from 'readline';
import * as fs from 'fs';
import * as path from 'path';
import { createLogger } from '../core/logger.js';
import { parseMessage } from '../parser/signal-parser.js';
import type { ParsedMessage } from '../core/types.js';

const logger = createLogger('telegram-listener');

// Session file path
const SESSION_FILE = './data/telegram-session.txt';

/**
 * Telegram Channel Listener
 *
 * Uses MTProto API to monitor a channel for new messages.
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
   * Start listening for new messages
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
    let channelEntity;
    try {
      channelEntity = await this.client.getEntity(this.channelId);
      logger.info(
        {
          channelId: this.channelId,
          entityId: channelEntity.id?.toString(),
          entityClassName: channelEntity.className,
        },
        'Resolved channel entity'
      );
    } catch (error) {
      logger.error({ channelId: this.channelId, error }, 'Failed to resolve channel');
      throw error;
    }

    // Use the numeric ID from the resolved entity for better matching
    const numericId = channelEntity.id;

    // DEBUG: Add a catch-all handler first to verify we receive ANY messages
    this.client.addEventHandler(
      async (event: NewMessageEvent) => {
        const chatId = event.chatId?.toString();
        logger.debug(
          {
            chatId,
            numericId: numericId?.toString(),
            matches: chatId === numericId?.toString(),
          },
          'DEBUG: Received message from chat'
        );
      },
      new NewMessage({})
    );

    // Add message handler with the resolved entity ID
    this.client.addEventHandler(
      async (event: NewMessageEvent) => {
        logger.debug('Event handler triggered for target channel');
        await this.handleNewMessage(event);
      },
      new NewMessage({ chats: [numericId] })
    );

    logger.info(
      { channelId: this.channelId, numericId: numericId?.toString() },
      'Started listening for messages'
    );
  }

  private async handleNewMessage(event: NewMessageEvent): Promise<void> {
    const message = event.message;

    if (!message.text) {
      logger.debug('Received non-text message, ignoring');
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
