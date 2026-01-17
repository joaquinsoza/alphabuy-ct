import { NextResponse } from 'next/server';
import { getDatabase, positions } from '@/lib/db';
import { eq, desc } from 'drizzle-orm';

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const limit = parseInt(searchParams.get('limit') ?? '50', 10);

    const db = getDatabase();

    const closedTrades = await db
      .select()
      .from(positions)
      .where(eq(positions.status, 'closed'))
      .orderBy(desc(positions.closedAt))
      .limit(limit);

    return NextResponse.json({
      data: closedTrades.map((p) => ({
        id: p.id,
        symbol: p.symbol,
        side: p.side,
        entryPrice: p.entryPrice,
        closePrice: p.closePrice,
        quantity: p.quantity,
        lotSize: p.lotSize,
        leverage: p.leverage,
        realizedPnl: p.realizedPnl,
        createdAt: p.createdAt?.toISOString(),
        closedAt: p.closedAt?.toISOString(),
      })),
    });
  } catch (error) {
    console.error('Error fetching trades:', error);
    return NextResponse.json(
      { error: 'Failed to fetch trades' },
      { status: 500 }
    );
  }
}
