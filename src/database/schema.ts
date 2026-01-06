import {
  pgTable,
  text,
  integer,
  real,
  timestamp,
  uuid,
  pgEnum,
  index,
} from 'drizzle-orm/pg-core';

// Enums
export const orderSideEnum = pgEnum('order_side', ['buy', 'sell']);
export const positionStatusEnum = pgEnum('position_status', [
  'pending',
  'active',
  'closed',
  'cancelled',
]);
export const lotSizeEnum = pgEnum('lot_size', ['bajo', 'medio', 'alto']);

// Positions table
export const positions = pgTable(
  'positions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    signalMessageId: integer('signal_message_id').notNull(),
    exchangeOrderId: text('exchange_order_id'),
    symbol: text('symbol').notNull(),
    side: orderSideEnum('side').notNull(),
    status: positionStatusEnum('status').notNull(),
    entryPrice: real('entry_price').notNull(),
    currentStopLoss: real('current_stop_loss').notNull(),
    originalStopLossLevels: text('original_stop_loss_levels').notNull(), // JSON array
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
  },
  (table) => ({
    statusIdx: index('positions_status_idx').on(table.status),
    symbolIdx: index('positions_symbol_idx').on(table.symbol),
    createdAtIdx: index('positions_created_at_idx').on(table.createdAt),
  })
);

// Messages table (for logging/debugging)
export const messages = pgTable(
  'messages',
  {
    id: integer('id').primaryKey(),
    messageType: text('message_type').notNull(),
    rawText: text('raw_text').notNull(),
    parsedData: text('parsed_data'), // JSON
    processedAt: timestamp('processed_at', { withTimezone: true }).defaultNow(),
    actionTaken: text('action_taken'),
  },
  (table) => ({
    typeIdx: index('messages_type_idx').on(table.messageType),
  })
);

// Trades table
export const trades = pgTable(
  'trades',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    positionId: uuid('position_id')
      .notNull()
      .references(() => positions.id),
    orderId: text('order_id').notNull(),
    symbol: text('symbol').notNull(),
    side: orderSideEnum('side').notNull(),
    type: text('type').notNull(),
    price: real('price').notNull(),
    quantity: real('quantity').notNull(),
    executedAt: timestamp('executed_at', { withTimezone: true }).notNull(),
    fees: real('fees'),
  },
  (table) => ({
    positionIdx: index('trades_position_idx').on(table.positionId),
  })
);

// Daily stats table
export const dailyStats = pgTable('daily_stats', {
  date: text('date').primaryKey(),
  totalTrades: integer('total_trades').default(0),
  winningTrades: integer('winning_trades').default(0),
  losingTrades: integer('losing_trades').default(0),
  totalPnl: real('total_pnl').default(0),
  startingBalance: real('starting_balance'),
  endingBalance: real('ending_balance'),
});

// Type exports
export type Position = typeof positions.$inferSelect;
export type NewPosition = typeof positions.$inferInsert;
export type Message = typeof messages.$inferSelect;
export type NewMessage = typeof messages.$inferInsert;
export type Trade = typeof trades.$inferSelect;
export type NewTrade = typeof trades.$inferInsert;
export type DailyStat = typeof dailyStats.$inferSelect;
