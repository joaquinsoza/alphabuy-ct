'use client';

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

interface OpenPositionsProps {
  positions: Position[];
  loading: boolean;
}

export function OpenPositions({ positions, loading }: OpenPositionsProps) {
  if (loading) {
    return (
      <div className="bg-zinc-800 rounded-lg p-4">
        <div className="h-4 bg-zinc-700 rounded w-40 mb-4"></div>
        <div className="space-y-2">
          {[...Array(2)].map((_, i) => (
            <div key={i} className="h-20 bg-zinc-700 rounded animate-pulse"></div>
          ))}
        </div>
      </div>
    );
  }

  const formatSymbol = (symbol: string) => {
    return symbol.replace('/', '').replace(':USDT', '');
  };

  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="bg-zinc-800 rounded-lg p-4">
      <h3 className="text-lg font-semibold text-white mb-4">Open Positions</h3>
      {positions.length === 0 ? (
        <p className="text-zinc-500 text-center py-8">No open positions</p>
      ) : (
        <div className="space-y-3">
          {positions.map((pos) => (
            <div
              key={pos.id}
              className="bg-zinc-700/50 rounded-lg p-4 border-l-4 border-l-blue-500"
            >
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-3">
                  <span className="font-mono font-bold text-white">
                    {formatSymbol(pos.symbol)}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-medium ${
                      pos.side === 'buy'
                        ? 'bg-green-500/20 text-green-400'
                        : 'bg-red-500/20 text-red-400'
                    }`}
                  >
                    {pos.side.toUpperCase()}
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded text-xs font-medium ${
                      pos.status === 'active'
                        ? 'bg-blue-500/20 text-blue-400'
                        : 'bg-yellow-500/20 text-yellow-400'
                    }`}
                  >
                    {pos.status.toUpperCase()}
                  </span>
                </div>
                <span className="text-zinc-400 text-sm">{pos.leverage}x</span>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                <div>
                  <p className="text-zinc-400">Entry</p>
                  <p className="font-mono text-white">${pos.entryPrice.toLocaleString()}</p>
                </div>
                <div>
                  <p className="text-zinc-400">Stop Loss</p>
                  <p className="font-mono text-red-400">${pos.currentStopLoss.toLocaleString()}</p>
                </div>
                <div>
                  <p className="text-zinc-400">Quantity</p>
                  <p className="font-mono text-white">{pos.quantity}</p>
                </div>
                <div>
                  <p className="text-zinc-400">Margin</p>
                  <p className="font-mono text-white">${pos.marginUsed.toFixed(2)}</p>
                </div>
              </div>
              <p className="text-zinc-500 text-xs mt-2">
                {pos.status === 'active' ? 'Filled' : 'Created'}: {formatDate(pos.filledAt ?? pos.createdAt)}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
