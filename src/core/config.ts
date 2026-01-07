import { config as dotenvConfig } from 'dotenv';
import { z } from 'zod';
import type { AppConfig, ExchangeName, LotSize } from './types.js';

dotenvConfig();

const envSchema = z.object({
  // Telegram MTProto
  TELEGRAM_API_ID: z.string().transform(Number),
  TELEGRAM_API_HASH: z.string().min(1),
  TELEGRAM_PHONE: z.string().min(1),

  // Telegram Bot
  TELEGRAM_BOT_TOKEN: z.string().min(1),
  TELEGRAM_CHAT_ID: z.string().min(1),

  // Channel to monitor
  TELEGRAM_CHANNEL: z.string().min(1),

  // Exchange
  EXCHANGE_NAME: z.enum(['binance', 'bybit']).default('binance'),
  BINANCE_API_KEY: z.string().min(1),
  BINANCE_API_SECRET: z.string().min(1),
  BINANCE_TESTNET: z.string().transform((v) => v === 'true').default('true'),

  // Trading Config
  DEFAULT_LEVERAGE: z.string().transform(Number).default('2'),
  MAX_LEVERAGE: z.string().transform(Number).default('3'),
  RISK_PER_TRADE_PERCENT: z.string().transform(Number).default('2'),
  MAX_OPEN_POSITIONS: z.string().transform(Number).default('10'),

  // Lot Size Multipliers
  LOTAJE_BAJO_RISK_PERCENT: z.string().transform(Number).default('1'),
  LOTAJE_MEDIO_RISK_PERCENT: z.string().transform(Number).default('2'),
  LOTAJE_ALTO_RISK_PERCENT: z.string().transform(Number).default('3'),

  // SL Selection (1=aggressive, 2=middle, 3=safe)
  PREFERRED_SL_INDEX: z.string().transform(Number).default('2'),

  // Max price distance for direct entries (%)
  MAX_ENTRY_PRICE_DISTANCE_PERCENT: z.string().transform(Number).default('0.5'),

  // Database
  DATABASE_URL: z.string().min(1),

  // Logging
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
});

type EnvVars = z.infer<typeof envSchema>;

function loadEnv(): EnvVars {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    console.error('Environment validation failed:');
    for (const error of result.error.errors) {
      console.error(`  ${error.path.join('.')}: ${error.message}`);
    }
    throw new Error('Invalid environment configuration');
  }

  return result.data;
}

export function loadConfig(): AppConfig {
  const env = loadEnv();

  const lotSizeRiskMultipliers: Record<LotSize, number> = {
    bajo: env.LOTAJE_BAJO_RISK_PERCENT,
    medio: env.LOTAJE_MEDIO_RISK_PERCENT,
    alto: env.LOTAJE_ALTO_RISK_PERCENT,
  };

  return {
    telegram: {
      apiId: env.TELEGRAM_API_ID,
      apiHash: env.TELEGRAM_API_HASH,
      phone: env.TELEGRAM_PHONE,
      botToken: env.TELEGRAM_BOT_TOKEN,
      chatId: env.TELEGRAM_CHAT_ID,
      channelId: env.TELEGRAM_CHANNEL,
    },
    exchange: {
      name: env.EXCHANGE_NAME as ExchangeName,
      credentials: {
        apiKey: env.BINANCE_API_KEY,
        apiSecret: env.BINANCE_API_SECRET,
        testnet: env.BINANCE_TESTNET,
      },
    },
    risk: {
      maxRiskPerTradePercent: env.RISK_PER_TRADE_PERCENT,
      maxOpenPositions: env.MAX_OPEN_POSITIONS,
      defaultLeverage: env.DEFAULT_LEVERAGE,
      maxLeverage: env.MAX_LEVERAGE,
      lotSizeRiskMultipliers,
      preferredSlIndex: env.PREFERRED_SL_INDEX,
      maxEntryPriceDistancePercent: env.MAX_ENTRY_PRICE_DISTANCE_PERCENT,
    },
    database: {
      url: env.DATABASE_URL,
    },
    logLevel: env.LOG_LEVEL,
  };
}

// Singleton config instance
let configInstance: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (!configInstance) {
    configInstance = loadConfig();
  }
  return configInstance;
}
