'use client';

import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';

interface DailyData {
  date: string;
  cumulative: number;
}

interface PnlChartProps {
  data: DailyData[];
  loading: boolean;
}

export function PnlChart({ data, loading }: PnlChartProps) {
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

  const lastValue = data[data.length - 1]?.cumulative ?? 0;
  const lineColor = lastValue >= 0 ? '#4ade80' : '#f87171';

  return (
    <div className="bg-zinc-800 rounded-lg p-4">
      <h3 className="text-lg font-semibold text-white mb-4">Cumulative P&L</h3>
      <div className="h-64">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data}>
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
              formatter={(value) => [`$${Number(value).toFixed(2)}`, 'P&L']}
              labelFormatter={formatDate}
            />
            <Line
              type="monotone"
              dataKey="cumulative"
              stroke={lineColor}
              strokeWidth={2}
              dot={false}
              activeDot={{ r: 4, fill: lineColor }}
            />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}
