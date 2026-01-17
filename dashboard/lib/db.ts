import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import {
  pgTable,
  text,
  integer,
  real,
  timestamp,
  uuid,
  pgEnum,
} from 'drizzle-orm/pg-core';

// Schema (mirrored from bot for read-only access)
export const orderSideEnum = pgEnum('order_side', ['buy', 'sell']);
export const positionStatusEnum = pgEnum('position_status', [
  'pending',
  'active',
  'closed',
  'cancelled',
]);
export const lotSizeEnum = pgEnum('lot_size', ['bajo', 'medio', 'alto']);

export const positions = pgTable('positions', {
  id: uuid('id').primaryKey().defaultRandom(),
  signalMessageId: integer('signal_message_id').notNull(),
  exchangeOrderId: text('exchange_order_id'),
  symbol: text('symbol').notNull(),
  side: orderSideEnum('side').notNull(),
  status: positionStatusEnum('status').notNull(),
  entryPrice: real('entry_price').notNull(),
  currentStopLoss: real('current_stop_loss').notNull(),
  originalStopLossLevels: text('original_stop_loss_levels').notNull(),
  takeProfit: real('take_profit'),
  quantity: real('quantity').notNull(),
  lotSize: lotSizeEnum('lot_size'),
  leverage: integer('leverage').notNull(),
  marginUsed: real('margin_used').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  filledAt: timestamp('filled_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closePrice: real('close_price'),
  realizedPnl: real('realized_pnl'),
  notes: text('notes'),
});

// Database connection singleton
let db: ReturnType<typeof drizzle> | null = null;
let client: ReturnType<typeof postgres> | null = null;

export function getDatabase() {
  if (!db) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL environment variable is not set');
    }

    client = postgres(connectionString, {
      max: 5,
      idle_timeout: 20,
    });

    db = drizzle(client, { schema: { positions } });
  }

  return db;
}

export type Position = typeof positions.$inferSelect;
