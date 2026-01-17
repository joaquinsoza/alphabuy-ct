import { eq, and, inArray, sql, gte, desc, asc, isNotNull } from 'drizzle-orm';
import { getDatabase } from '../client.js';
import { positions, type Position, type NewPosition } from '../schema.js';
import { createLogger } from '../../core/logger.js';
import type { TrackedPosition, InternalPositionStatus, LotSize, OrderSide } from '../../core/types.js';

const logger = createLogger('position-repo');

// Stats types
export interface AllTimeStats {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  totalPnl: number;
  avgPnlPerTrade: number;
  bestTrade: number;
  worstTrade: number;
  totalVolume: number;
  firstTradeDate: Date | null;
}

export interface DailyPnl {
  date: string;
  trades: number;
  wins: number;
  losses: number;
  pnl: number;
  cumulative: number;
}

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
   * Get all-time statistics across all closed positions
   */
  async getAllTimeStats(): Promise<AllTimeStats> {
    const db = getDatabase();

    const closedPositions = await db
      .select()
      .from(positions)
      .where(eq(positions.status, 'closed'))
      .orderBy(asc(positions.closedAt));

    const totalTrades = closedPositions.length;
    const winningTrades = closedPositions.filter((p) => (p.realizedPnl ?? 0) > 0).length;
    const losingTrades = closedPositions.filter((p) => (p.realizedPnl ?? 0) < 0).length;
    const totalPnl = closedPositions.reduce((sum, p) => sum + (p.realizedPnl ?? 0), 0);

    const pnls = closedPositions.map((p) => p.realizedPnl ?? 0);
    const bestTrade = pnls.length > 0 ? Math.max(...pnls) : 0;
    const worstTrade = pnls.length > 0 ? Math.min(...pnls) : 0;

    const totalVolume = closedPositions.reduce((sum, p) => {
      return sum + (p.entryPrice * p.quantity);
    }, 0);

    const firstTradeDate = closedPositions.length > 0 ? closedPositions[0]?.closedAt ?? null : null;

    return {
      totalTrades,
      winningTrades,
      losingTrades,
      winRate: totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0,
      totalPnl,
      avgPnlPerTrade: totalTrades > 0 ? totalPnl / totalTrades : 0,
      bestTrade,
      worstTrade,
      totalVolume,
      firstTradeDate,
    };
  }

  /**
   * Get daily PnL history with cumulative totals
   */
  async getDailyPnlHistory(): Promise<DailyPnl[]> {
    const db = getDatabase();

    const closedPositions = await db
      .select()
      .from(positions)
      .where(and(
        eq(positions.status, 'closed'),
        isNotNull(positions.closedAt)
      ))
      .orderBy(asc(positions.closedAt));

    // Group by date
    const dailyMap = new Map<string, { trades: number; wins: number; losses: number; pnl: number }>();

    for (const pos of closedPositions) {
      if (!pos.closedAt) continue;

      const datePart = pos.closedAt.toISOString().split('T')[0];
      if (!datePart) continue;

      const dateKey = datePart;
      const existing = dailyMap.get(dateKey) ?? { trades: 0, wins: 0, losses: 0, pnl: 0 };

      existing.trades++;
      existing.pnl += pos.realizedPnl ?? 0;
      if ((pos.realizedPnl ?? 0) > 0) {
        existing.wins++;
      } else if ((pos.realizedPnl ?? 0) < 0) {
        existing.losses++;
      }

      dailyMap.set(dateKey, existing);
    }

    // Convert to array with cumulative
    const result: DailyPnl[] = [];
    let cumulative = 0;

    const sortedDates = Array.from(dailyMap.keys()).sort();
    for (const date of sortedDates) {
      const day = dailyMap.get(date)!;
      cumulative += day.pnl;

      result.push({
        date,
        trades: day.trades,
        wins: day.wins,
        losses: day.losses,
        pnl: day.pnl,
        cumulative,
      });
    }

    return result;
  }

  /**
   * Get recent closed trades
   */
  async getRecentTrades(limit = 50): Promise<TrackedPosition[]> {
    const db = getDatabase();
    const results = await db
      .select()
      .from(positions)
      .where(eq(positions.status, 'closed'))
      .orderBy(desc(positions.closedAt))
      .limit(limit);
    return results.map((r) => this.mapToTrackedPosition(r));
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
