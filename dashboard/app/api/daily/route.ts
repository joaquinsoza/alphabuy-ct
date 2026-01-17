import { NextResponse } from 'next/server';
import { getDatabase, positions } from '@/lib/db';
import { eq, and, isNotNull, asc } from 'drizzle-orm';

interface DailyPnl {
  date: string;
  trades: number;
  wins: number;
  losses: number;
  pnl: number;
  cumulative: number;
}

export async function GET() {
  try {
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

    return NextResponse.json({ data: result });
  } catch (error) {
    console.error('Error fetching daily stats:', error);
    return NextResponse.json(
      { error: 'Failed to fetch daily stats' },
      { status: 500 }
    );
  }
}
