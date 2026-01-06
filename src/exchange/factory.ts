import type { IExchange } from './interface.js';
import type { ExchangeName, ExchangeCredentials } from '../core/types.js';
import { createBinanceExchange } from './binance/client.js';

/**
 * Exchange factory
 *
 * Creates exchange instances based on configuration.
 * Add new exchanges here as they are implemented.
 */
export function createExchange(
  name: ExchangeName,
  credentials: ExchangeCredentials
): IExchange {
  switch (name) {
    case 'binance':
      return createBinanceExchange(credentials);

    case 'bybit':
      throw new Error('Bybit exchange not implemented yet');

    default:
      throw new Error(`Unknown exchange: ${name}`);
  }
}
