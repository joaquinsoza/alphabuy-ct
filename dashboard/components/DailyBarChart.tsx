'use client';

import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
} from 'recharts';

interface DailyData {
  date: string;
  pnl: number;
  trades: number;
  wins: number;
  losses: number;
}

interface DailyBarChartProps {
  data: DailyData[];
  loading: boolean;
}

export function DailyBarChart({ data, loading }: DailyBarChartProps) {
  if (loading) {
    return (
      <div className="bg-zinc-800 rounded-lg p-4 h-80">
        <div className="h-4 bg-zinc-700 rounded w-40 mb-4"></div>
        <div className="h-64 bg-zinc-700 rounded animate-pulse"></div>
      </div>
    );
  }

  if (data.length === 0) {
    return (
      <div className="bg-zinc-800 rounded-lg p-4 h-80 flex items-center justify-center">
        <p className="text-zinc-500">No trading data yet</p>
      </div>
    );
  }

  const formatDate = (dateStr: string) => {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  };

  // Show last 14 days max for readability
  const recentData = data.slice(-14);

  return (
    <div className="bg-zinc-800 rounded-lg p-4">
      <h3 className="text-lg font-semibold text-white mb-4">Daily P&L</h3>
      <div className="h-64">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={recentData}>
            <CartesianGrid strokeDasharray="3 3" stroke="#3f3f46" />
            <XAxis
              dataKey="date"
              tickFormatter={formatDate}
              stroke="#71717a"
              tick={{ fill: '#a1a1aa', fontSize: 12 }}
            />
            <YAxis
              stroke="#71717a"
              tick={{ fill: '#a1a1aa', fontSize: 12 }}
              tickFormatter={(v) => `$${v}`}
            />
            <Tooltip
              contentStyle={{
                backgroundColor: '#27272a',
                border: '1px solid #3f3f46',
                borderRadius: '8px',
              }}
              labelStyle={{ color: '#a1a1aa' }}
              formatter={(value, name) => {
                if (name === 'pnl') return [`$${Number(value).toFixed(2)}`, 'P&L'];
                return [value, name];
              }}
              labelFormatter={formatDate}
            />
            <Bar dataKey="pnl" radius={[4, 4, 0, 0]}>
              {recentData.map((entry, index) => (
                <Cell
                  key={`cell-${index}`}
                  fill={entry.pnl >= 0 ? '#4ade80' : '#f87171'}
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
