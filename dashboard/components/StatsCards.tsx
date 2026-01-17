'use client';

interface Stats {
  totalTrades: number;
  winningTrades: number;
  losingTrades: number;
  winRate: number;
  totalPnl: number;
  avgPnlPerTrade: number;
  bestTrade: number;
  worstTrade: number;
}

interface OpenPosition {
  id: string;
  symbol: string;
  side: string;
  status: string;
}

interface StatsCardsProps {
  stats: Stats | null;
  openPositions: OpenPosition[];
  loading: boolean;
}

function formatPnl(value: number): string {
  const prefix = value >= 0 ? '+' : '';
  return `${prefix}$${value.toFixed(2)}`;
}

export function StatsCards({ stats, openPositions, loading }: StatsCardsProps) {
  if (loading) {
    return (
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        {[...Array(5)].map((_, i) => (
          <div key={i} className="bg-zinc-800 rounded-lg p-4 animate-pulse">
            <div className="h-4 bg-zinc-700 rounded w-20 mb-2"></div>
            <div className="h-8 bg-zinc-700 rounded w-24"></div>
          </div>
        ))}
      </div>
    );
  }

  const cards = [
    {
      label: 'Total P&L',
      value: stats ? formatPnl(stats.totalPnl) : '$0.00',
      color: stats && stats.totalPnl >= 0 ? 'text-green-400' : 'text-red-400',
    },
    {
      label: 'Total Trades',
      value: stats?.totalTrades ?? 0,
      color: 'text-white',
    },
    {
      label: 'Win Rate',
      value: stats ? `${stats.winRate.toFixed(1)}%` : '0%',
      color: stats && stats.winRate >= 50 ? 'text-green-400' : 'text-yellow-400',
    },
    {
      label: 'Avg/Trade',
      value: stats ? formatPnl(stats.avgPnlPerTrade) : '$0.00',
      color: stats && stats.avgPnlPerTrade >= 0 ? 'text-green-400' : 'text-red-400',
    },
    {
      label: 'Open Positions',
      value: openPositions.length,
      color: 'text-blue-400',
    },
  ];

  return (
    <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
      {cards.map((card) => (
        <div key={card.label} className="bg-zinc-800 rounded-lg p-4">
          <p className="text-zinc-400 text-sm">{card.label}</p>
          <p className={`text-2xl font-bold ${card.color}`}>{card.value}</p>
        </div>
      ))}
    </div>
  );
}
