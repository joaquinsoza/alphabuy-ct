import { eq, and, inArray, sql, gte } from 'drizzle-orm';
import { getDatabase } from '../client.js';
import { positions, type Position, type NewPosition } from '../schema.js';
import { createLogger } from '../../core/logger.js';
import type { TrackedPosition, InternalPositionStatus, LotSize, OrderSide } from '../../core/types.js';

const logger = createLogger('position-repo');

/**
 * Position Repository
 *
 * Handles CRUD operations for tracked positions using Drizzle ORM.
 */
export class PositionRepository {
  /**
   * Create a new position record
   */
  async create(position: Omit<TrackedPosition, 'id'>): Promise<TrackedPosition> {
    const db = getDatabase();

    const newPosition: NewPosition = {
      signalMessageId: position.signalMessageId,
      exchangeOrderId: position.exchangeOrderId ?? null,
      symbol: position.symbol,
      side: position.side,
      status: position.status,
      entryPrice: position.entryPrice,
      currentStopLoss: position.currentStopLoss,
      originalStopLossLevels: JSON.stringify(position.originalStopLossLevels),
      takeProfit: position.takeProfit ?? null,
      quantity: position.quantity,
      lotSize: position.lotSize ?? null,
      leverage: position.leverage,
      marginUsed: position.marginUsed,
      createdAt: position.createdAt,
      filledAt: position.filledAt ?? null,
      closedAt: position.closedAt ?? null,
      closePrice: position.closePrice ?? null,
      realizedPnl: position.realizedPnl ?? null,
      notes: position.notes ?? null,
    };

    const [result] = await db.insert(positions).values(newPosition).returning();

    if (!result) {
      throw new Error('Failed to create position');
    }

    logger.debug({ id: result.id, symbol: position.symbol }, 'Position created');

    return this.mapToTrackedPosition(result);
  }

  /**
   * Update an existing position
   */
  async update(id: string, updates: Partial<TrackedPosition>): Promise<boolean> {
    const db = getDatabase();

    const updateData: Partial<NewPosition> = {};

    if (updates.exchangeOrderId !== undefined) {
      updateData.exchangeOrderId = updates.exchangeOrderId ?? null;
    }
    if (updates.status !== undefined) {
      updateData.status = updates.status;
    }
    if (updates.currentStopLoss !== undefined) {
      updateData.currentStopLoss = updates.currentStopLoss;
    }
    if (updates.takeProfit !== undefined) {
      updateData.takeProfit = updates.takeProfit ?? null;
    }
    if (updates.filledAt !== undefined) {
      updateData.filledAt = updates.filledAt ?? null;
    }
    if (updates.closedAt !== undefined) {
      updateData.closedAt = updates.closedAt ?? null;
    }
    if (updates.closePrice !== undefined) {
      updateData.closePrice = updates.closePrice ?? null;
    }
    if (updates.realizedPnl !== undefined) {
      updateData.realizedPnl = updates.realizedPnl ?? null;
    }
    if (updates.notes !== undefined) {
      updateData.notes = updates.notes ?? null;
    }

    if (Object.keys(updateData).length === 0) {
      return false;
    }

    const result = await db
      .update(positions)
      .set(updateData)
      .where(eq(positions.id, id));

    logger.debug({ id, updates }, 'Position updated');
    return true;
  }

  /**
   * Get position by ID
   */
  async getById(id: string): Promise<TrackedPosition | null> {
    const db = getDatabase();
    const [result] = await db.select().from(positions).where(eq(positions.id, id));
    return result ? this.mapToTrackedPosition(result) : null;
  }

  /**
   * Get position by signal message ID
   */
  async getBySignalMessageId(messageId: number): Promise<TrackedPosition | null> {
    const db = getDatabase();
    const [result] = await db
      .select()
      .from(positions)
      .where(eq(positions.signalMessageId, messageId));
    return result ? this.mapToTrackedPosition(result) : null;
  }

  /**
   * Get all positions with a specific status
   */
  async getByStatus(status: InternalPositionStatus): Promise<TrackedPosition[]> {
    const db = getDatabase();
    const results = await db
      .select()
      .from(positions)
      .where(eq(positions.status, status))
      .orderBy(positions.createdAt);
    return results.map((r) => this.mapToTrackedPosition(r));
  }

  /**
   * Get all active positions for a symbol
   */
  async getActiveBySymbol(symbol: string): Promise<TrackedPosition[]> {
    const db = getDatabase();
    const results = await db
      .select()
      .from(positions)
      .where(
        and(
          eq(positions.symbol, symbol),
          inArray(positions.status, ['pending', 'active'])
        )
      )
      .orderBy(positions.createdAt);
    return results.map((r) => this.mapToTrackedPosition(r));
  }

  /**
   * Get all pending and active positions
   */
  async getOpenPositions(): Promise<TrackedPosition[]> {
    const db = getDatabase();
    const results = await db
      .select()
      .from(positions)
      .where(inArray(positions.status, ['pending', 'active']))
      .orderBy(positions.createdAt);
    return results.map((r) => this.mapToTrackedPosition(r));
  }

  /**
   * Get total margin used across all open positions
   */
  async getTotalMarginUsed(): Promise<number> {
    const db = getDatabase();
    const [result] = await db
      .select({ total: sql<number>`COALESCE(SUM(${positions.marginUsed}), 0)` })
      .from(positions)
      .where(inArray(positions.status, ['pending', 'active']));
    return result?.total ?? 0;
  }

  /**
   * Get positions closed today
   */
  async getClosedToday(): Promise<TrackedPosition[]> {
    const db = getDatabase();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const results = await db
      .select()
      .from(positions)
      .where(
        and(
          eq(positions.status, 'closed'),
          gte(positions.closedAt, today)
        )
      )
      .orderBy(positions.closedAt);
    return results.map((r) => this.mapToTrackedPosition(r));
  }

  /**
   * Delete a position
   */
  async delete(id: string): Promise<boolean> {
    const db = getDatabase();
    await db.delete(positions).where(eq(positions.id, id));
    return true;
  }

  /**
   * Map database row to TrackedPosition object
   */
  private mapToTrackedPosition(row: Position): TrackedPosition {
    return {
      id: row.id,
      signalMessageId: row.signalMessageId,
      exchangeOrderId: row.exchangeOrderId ?? undefined,
      symbol: row.symbol,
      side: row.side as OrderSide,
      status: row.status as InternalPositionStatus,
      entryPrice: row.entryPrice,
      currentStopLoss: row.currentStopLoss,
      originalStopLossLevels: JSON.parse(row.originalStopLossLevels),
      takeProfit: row.takeProfit ?? undefined,
      quantity: row.quantity,
      lotSize: row.lotSize as LotSize | undefined,
      leverage: row.leverage,
      marginUsed: row.marginUsed,
      createdAt: row.createdAt,
      filledAt: row.filledAt ?? undefined,
      closedAt: row.closedAt ?? undefined,
      closePrice: row.closePrice ?? undefined,
      realizedPnl: row.realizedPnl ?? undefined,
      notes: row.notes ?? undefined,
    };
  }
}

// Singleton instance
let repositoryInstance: PositionRepository | null = null;

export function getPositionRepository(): PositionRepository {
  if (!repositoryInstance) {
    repositoryInstance = new PositionRepository();
  }
  return repositoryInstance;
}
