'use client';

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

interface TradesTableProps {
  trades: Trade[];
  loading: boolean;
}

export function TradesTable({ trades, loading }: TradesTableProps) {
  if (loading) {
    return (
      <div className="bg-zinc-800 rounded-lg p-4">
        <div className="h-4 bg-zinc-700 rounded w-40 mb-4"></div>
        <div className="space-y-2">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="h-12 bg-zinc-700 rounded animate-pulse"></div>
          ))}
        </div>
      </div>
    );
  }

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

  const formatPnl = (pnl: number | null) => {
    if (pnl === null) return '-';
    const prefix = pnl >= 0 ? '+' : '';
    return `${prefix}$${pnl.toFixed(2)}`;
  };

  const formatSymbol = (symbol: string) => {
    // Convert ETH/USDT:USDT to ETHUSDT
    return symbol.replace('/', '').replace(':USDT', '');
  };

  return (
    <div className="bg-zinc-800 rounded-lg p-4">
      <h3 className="text-lg font-semibold text-white mb-4">Recent Trades</h3>
      {trades.length === 0 ? (
        <p className="text-zinc-500 text-center py-8">No trades yet</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-zinc-400 border-b border-zinc-700">
                <th className="text-left py-2 px-2">Symbol</th>
                <th className="text-left py-2 px-2">Side</th>
                <th className="text-right py-2 px-2">Entry</th>
                <th className="text-right py-2 px-2">Exit</th>
                <th className="text-right py-2 px-2">Qty</th>
                <th className="text-right py-2 px-2">P&L</th>
                <th className="text-right py-2 px-2">Closed</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((trade) => (
                <tr key={trade.id} className="border-b border-zinc-700/50 hover:bg-zinc-700/30">
                  <td className="py-3 px-2 font-mono">{formatSymbol(trade.symbol)}</td>
                  <td className="py-3 px-2">
                    <span
                      className={`px-2 py-0.5 rounded text-xs font-medium ${
                        trade.side === 'buy'
                          ? 'bg-green-500/20 text-green-400'
                          : 'bg-red-500/20 text-red-400'
                      }`}
                    >
                      {trade.side.toUpperCase()}
                    </span>
                  </td>
                  <td className="py-3 px-2 text-right font-mono">
                    ${trade.entryPrice.toLocaleString()}
                  </td>
                  <td className="py-3 px-2 text-right font-mono">
                    {trade.closePrice ? `$${trade.closePrice.toLocaleString()}` : '-'}
                  </td>
                  <td className="py-3 px-2 text-right font-mono">{trade.quantity}</td>
                  <td
                    className={`py-3 px-2 text-right font-mono font-medium ${
                      (trade.realizedPnl ?? 0) >= 0 ? 'text-green-400' : 'text-red-400'
                    }`}
                  >
                    {formatPnl(trade.realizedPnl)}
                  </td>
                  <td className="py-3 px-2 text-right text-zinc-400">
                    {formatDate(trade.closedAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
