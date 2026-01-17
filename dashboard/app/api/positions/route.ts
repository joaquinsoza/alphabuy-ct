import { NextResponse } from 'next/server';
import { getDatabase, positions } from '@/lib/db';
import { inArray, asc } from 'drizzle-orm';

export async function GET() {
  try {
    const db = getDatabase();

    const openPositions = await db
      .select()
      .from(positions)
      .where(inArray(positions.status, ['pending', 'active']))
      .orderBy(asc(positions.createdAt));

    return NextResponse.json({
      data: openPositions.map((p) => ({
        id: p.id,
        symbol: p.symbol,
        side: p.side,
        status: p.status,
        entryPrice: p.entryPrice,
        currentStopLoss: p.currentStopLoss,
        takeProfit: p.takeProfit,
        quantity: p.quantity,
        lotSize: p.lotSize,
        leverage: p.leverage,
        marginUsed: p.marginUsed,
        createdAt: p.createdAt?.toISOString(),
        filledAt: p.filledAt?.toISOString(),
      })),
    });
  } catch (error) {
    console.error('Error fetching positions:', error);
    return NextResponse.json(
      { error: 'Failed to fetch positions' },
      { status: 500 }
    );
  }
}
