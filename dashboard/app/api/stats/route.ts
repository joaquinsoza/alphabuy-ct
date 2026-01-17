import { NextResponse } from 'next/server';
import { getDatabase, positions } from '@/lib/db';
import { eq, asc } from 'drizzle-orm';

export async function GET() {
  try {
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

    const firstTradeDate = closedPositions.length > 0 ? closedPositions[0]?.closedAt : null;

    return NextResponse.json({
      totalTrades,
      winningTrades,
      losingTrades,
      winRate: totalTrades > 0 ? (winningTrades / totalTrades) * 100 : 0,
      totalPnl,
      avgPnlPerTrade: totalTrades > 0 ? totalPnl / totalTrades : 0,
      bestTrade,
      worstTrade,
      totalVolume,
      firstTradeDate: firstTradeDate?.toISOString() ?? null,
    });
  } catch (error) {
    console.error('Error fetching stats:', error);
    return NextResponse.json(
      { error: 'Failed to fetch stats' },
      { status: 500 }
    );
  }
}
