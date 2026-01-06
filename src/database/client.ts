import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema.js';
import { createLogger } from '../core/logger.js';

const logger = createLogger('database');

export type Database = ReturnType<typeof drizzle<typeof schema>>;

let db: Database | null = null;
let connection: postgres.Sql | null = null;

/**
 * Initialize the database connection
 */
export function initDatabase(connectionString: string): Database {
  if (db) {
    return db;
  }

  connection = postgres(connectionString, {
    max: 10,
    idle_timeout: 20,
    connect_timeout: 10,
  });

  db = drizzle(connection, { schema });

  logger.info('Database connection established');
  return db;
}

/**
 * Get database instance
 */
export function getDatabase(): Database {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return db;
}

/**
 * Close database connection
 */
export async function closeDatabase(): Promise<void> {
  if (connection) {
    await connection.end();
    connection = null;
    db = null;
    logger.info('Database connection closed');
  }
}

/**
 * Build connection string from individual parameters
 */
export function buildConnectionString(config: {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
}): string {
  return `postgres://${config.user}:${config.password}@${config.host}:${config.port}/${config.database}`;
}
