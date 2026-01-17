'use client';

import { useEffect, useState, useCallback } from 'react';
import { StatsCards } from '@/components/StatsCards';
import { PnlChart } from '@/components/PnlChart';
import { DailyBarChart } from '@/components/DailyBarChart';
import { TradesTable } from '@/components/TradesTable';
import { OpenPositions } from '@/components/OpenPositions';

interface Stats {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  totalPnl: number;
  avgPnlPerTrade: number;
  bestTrade: number;
  worstTrade: number;
  firstTradeDate: string | null;
}

interface DailyData {
  date: string;
  trades: number;
  wins: number;
  losses: number;
  pnl: number;
  cumulative: number;
}

interface Position {
  id: string;
  symbol: string;
  side: string;
  status: string;
  entryPrice: number;
  currentStopLoss: number;
  takeProfit: number | null;
  quantity: number;
  lotSize: string | null;
  leverage: number;
  marginUsed: number;
  createdAt: string | null;
  filledAt: string | null;
}

interface Trade {
  id: string;
  symbol: string;
  side: string;
  entryPrice: number;
  closePrice: number | null;
  quantity: number;
  lotSize: string | null;
  leverage: number;
  realizedPnl: number | null;
  closedAt: string | null;
}

export default function Dashboard() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [dailyData, setDailyData] = useState<DailyData[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date());

  const fetchData = useCallback(async () => {
    try {
      const [statsRes, dailyRes, positionsRes, tradesRes] = await Promise.all([
        fetch('/api/stats'),
        fetch('/api/daily'),
        fetch('/api/positions'),
        fetch('/api/trades?limit=20'),
      ]);

      const [statsData, dailyDataRes, positionsData, tradesData] = await Promise.all([
        statsRes.json(),
        dailyRes.json(),
        positionsRes.json(),
        tradesRes.json(),
      ]);

      setStats(statsData);
      setDailyData(dailyDataRes.data ?? []);
      setPositions(positionsData.data ?? []);
      setTrades(tradesData.data ?? []);
      setLastRefresh(new Date());
    } catch (error) {
      console.error('Error fetching data:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();

    // Auto-refresh every 30 seconds
    const interval = setInterval(fetchData, 30000);
    return () => clearInterval(interval);
  }, [fetchData]);

  const formatLastRefresh = () => {
    return lastRefresh.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  return (
    <div className="min-h-screen bg-zinc-900 text-white">
      <div className="max-w-7xl mx-auto px-4 py-8">
        {/* Header */}
        <div className="flex items-center justify-between mb-8">
          <div>
            <h1 className="text-3xl font-bold">AlphaBuy Dashboard</h1>
            {stats?.firstTradeDate && (
              <p className="text-zinc-400 text-sm mt-1">
                Trading since {new Date(stats.firstTradeDate).toLocaleDateString('en-US', {
                  month: 'long',
                  day: 'numeric',
                  year: 'numeric',
                })}
              </p>
            )}
          </div>
          <div className="flex items-center gap-4">
            <span className="text-zinc-500 text-sm">
              Last updated: {formatLastRefresh()}
            </span>
            <button
              onClick={() => {
                setLoading(true);
                fetchData();
              }}
              className="px-4 py-2 bg-zinc-700 hover:bg-zinc-600 rounded-lg text-sm font-medium transition-colors"
            >
              Refresh
            </button>
          </div>
        </div>

        {/* Stats Cards */}
        <div className="mb-8">
          <StatsCards stats={stats} openPositions={positions} loading={loading} />
        </div>

        {/* Charts Row */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-8">
          <PnlChart data={dailyData} loading={loading} />
          <DailyBarChart data={dailyData} loading={loading} />
        </div>

        {/* Open Positions */}
        {positions.length > 0 && (
          <div className="mb-8">
            <OpenPositions positions={positions} loading={loading} />
          </div>
        )}

        {/* Trades Table */}
        <TradesTable trades={trades} loading={loading} />

        {/* Footer */}
        <div className="mt-8 text-center text-zinc-500 text-sm">
          <p>AlphaBuy V3 - Signal Copy Trading Bot</p>
        </div>
      </div>
    </div>
  );
}
