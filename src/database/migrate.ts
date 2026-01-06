/**
 * Database Migration Script
 *
 * Usage: pnpm run db:migrate
 *
 * Creates all tables in the PostgreSQL database.
 */

import { config as dotenvConfig } from 'dotenv';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { sql } from 'drizzle-orm';
import * as schema from './schema.js';

dotenvConfig();

async function runMigration(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    console.error('DATABASE_URL not set in .env file');
    process.exit(1);
  }

  console.log('Connecting to database...');
  const connection = postgres(connectionString, { max: 1 });
  const db = drizzle(connection, { schema });

  console.log('Creating tables...');

  // Create enums first
  await connection.unsafe(`
    DO $$ BEGIN
      CREATE TYPE order_side AS ENUM ('buy', 'sell');
    EXCEPTION
      WHEN duplicate_object THEN null;
    END $$;
  `);

  await connection.unsafe(`
    DO $$ BEGIN
      CREATE TYPE position_status AS ENUM ('pending', 'active', 'closed', 'cancelled');
    EXCEPTION
      WHEN duplicate_object THEN null;
    END $$;
  `);

  await connection.unsafe(`
    DO $$ BEGIN
      CREATE TYPE lot_size AS ENUM ('bajo', 'medio', 'alto');
    EXCEPTION
      WHEN duplicate_object THEN null;
    END $$;
  `);

  // Create positions table
  await connection.unsafe(`
    CREATE TABLE IF NOT EXISTS positions (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      signal_message_id INTEGER NOT NULL,
      exchange_order_id TEXT,
      symbol TEXT NOT NULL,
      side order_side NOT NULL,
      status position_status NOT NULL,
      entry_price REAL NOT NULL,
      current_stop_loss REAL NOT NULL,
      original_stop_loss_levels TEXT NOT NULL,
      take_profit REAL,
      quantity REAL NOT NULL,
      lot_size lot_size,
      leverage INTEGER NOT NULL,
      margin_used REAL NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      filled_at TIMESTAMPTZ,
      closed_at TIMESTAMPTZ,
      close_price REAL,
      realized_pnl REAL,
      notes TEXT
    )
  `);

  // Create messages table
  await connection.unsafe(`
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY,
      message_type TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      parsed_data TEXT,
      processed_at TIMESTAMPTZ DEFAULT NOW(),
      action_taken TEXT
    )
  `);

  // Create trades table
  await connection.unsafe(`
    CREATE TABLE IF NOT EXISTS trades (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      position_id UUID NOT NULL REFERENCES positions(id),
      order_id TEXT NOT NULL,
      symbol TEXT NOT NULL,
      side order_side NOT NULL,
      type TEXT NOT NULL,
      price REAL NOT NULL,
      quantity REAL NOT NULL,
      executed_at TIMESTAMPTZ NOT NULL,
      fees REAL
    )
  `);

  // Create daily_stats table
  await connection.unsafe(`
    CREATE TABLE IF NOT EXISTS daily_stats (
      date TEXT PRIMARY KEY,
      total_trades INTEGER DEFAULT 0,
      winning_trades INTEGER DEFAULT 0,
      losing_trades INTEGER DEFAULT 0,
      total_pnl REAL DEFAULT 0,
      starting_balance REAL,
      ending_balance REAL
    )
  `);

  // Create indexes
  await connection.unsafe(`
    CREATE INDEX IF NOT EXISTS positions_status_idx ON positions(status);
    CREATE INDEX IF NOT EXISTS positions_symbol_idx ON positions(symbol);
    CREATE INDEX IF NOT EXISTS positions_created_at_idx ON positions(created_at);
    CREATE INDEX IF NOT EXISTS messages_type_idx ON messages(message_type);
    CREATE INDEX IF NOT EXISTS trades_position_idx ON trades(position_id);
  `);

  console.log('Migration completed successfully!');

  await connection.end();
}

runMigration().catch((error) => {
  console.error('Migration failed:', error);
  process.exit(1);
});
