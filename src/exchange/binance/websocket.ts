import WebSocket from 'ws';
import crypto from 'crypto';
import { createLogger } from '../../core/logger.js';
import type { ExchangeCredentials } from '../../core/types.js';

const logger = createLogger('binance-websocket');

// Keep-alive interval: 30 minutes
const KEEP_ALIVE_INTERVAL_MS = 30 * 60 * 1000;

// Reconnect delays
const INITIAL_RECONNECT_DELAY_MS = 1000;
const MAX_RECONNECT_DELAY_MS = 30000;

/**
 * Binance User Data Stream event types
 */
export interface OrderTradeUpdateEvent {
  e: 'ORDER_TRADE_UPDATE';
  T: number; // Transaction time
  E: number; // Event time
  o: {
    s: string;   // Symbol (e.g., 'ETHUSDT')
    c: string;   // Client order ID
    S: string;   // Side: 'BUY' | 'SELL'
    o: string;   // Order type
    f: string;   // Time in force
    q: string;   // Original quantity
    p: string;   // Original price
    ap: string;  // Average price
    sp: string;  // Stop price
    x: string;   // Execution type
    X: string;   // Order status: 'NEW' | 'PARTIALLY_FILLED' | 'FILLED' | 'CANCELED' | 'EXPIRED'
    i: number;   // Order ID
    l: string;   // Last filled quantity
    z: string;   // Cumulative filled quantity
    L: string;   // Last filled price
    n: string;   // Commission
    N: string;   // Commission asset
    T: number;   // Order trade time
    t: number;   // Trade ID
    rp: string;  // Realized profit
    ps: string;  // Position side
    cp: boolean; // Close position flag
    pP: boolean; // Ignore this field
  };
}

export interface AccountUpdateEvent {
  e: 'ACCOUNT_UPDATE';
  T: number;
  E: number;
  a: {
    B: Array<{ a: string; wb: string; cw: string; bc: string }>;
    P: Array<{
      s: string;
      pa: string;
      ep: string;
      bep: string;
      cr: string;
      up: string;
      mt: string;
      iw: string;
      ps: string;
      ma: string;
    }>;
    m: string;
  };
}

type UserDataEvent = OrderTradeUpdateEvent | AccountUpdateEvent | { e: string };

export interface OrderFillEvent {
  symbol: string;
  orderId: number;
  side: 'buy' | 'sell';
  orderType: string;
  status: string;
  price: number;
  avgPrice: number;
  quantity: number;
  filledQuantity: number;
  realizedProfit: number;
  isClosePosition: boolean;
}

export type OnOrderFillCallback = (event: OrderFillEvent) => void | Promise<void>;

/**
 * Binance User Data Stream WebSocket
 *
 * Connects to Binance User Data Stream to receive real-time order updates.
 * When a limit order fills, emits an event so we can place SL immediately.
 */
export class BinanceWebSocket {
  private apiKey: string;
  private apiSecret: string;
  private baseUrl: string;
  private wsBaseUrl: string;
  private ws: WebSocket | null = null;
  private listenKey: string | null = null;
  private keepAliveInterval: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private onOrderFill: OnOrderFillCallback | null = null;
  private isClosing = false;

  constructor(credentials: ExchangeCredentials) {
    this.apiKey = credentials.apiKey;
    this.apiSecret = credentials.apiSecret;

    // REST API URL
    this.baseUrl = credentials.testnet
      ? 'https://testnet.binancefuture.com'
      : 'https://fapi.binance.com';

    // WebSocket URL
    this.wsBaseUrl = credentials.testnet
      ? 'wss://testnet.binancefuture.com'
      : 'wss://fstream.binance.com';

    logger.info({ testnet: credentials.testnet ?? false }, 'WebSocket client initialized');
  }

  /**
   * Register callback for order fill events
   */
  onFill(callback: OnOrderFillCallback): void {
    this.onOrderFill = callback;
  }

  /**
   * Connect to User Data Stream
   */
  async connect(): Promise<void> {
    try {
      // Create listen key via REST API
      this.listenKey = await this.createListenKey();
      logger.info({ listenKey: this.listenKey.substring(0, 10) + '...' }, 'Listen key created');

      // Connect WebSocket
      await this.connectWebSocket();

      // Start keep-alive interval
      this.startKeepAlive();

      logger.info('WebSocket connected to User Data Stream');
    } catch (error) {
      logger.error({ error }, 'Failed to connect WebSocket');
      throw error;
    }
  }

  /**
   * Disconnect and cleanup
   */
  disconnect(): void {
    this.isClosing = true;

    if (this.keepAliveInterval) {
      clearInterval(this.keepAliveInterval);
      this.keepAliveInterval = null;
    }

    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }

    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }

    if (this.listenKey) {
      this.deleteListenKey().catch((err) => {
        logger.warn({ err }, 'Failed to delete listen key on disconnect');
      });
    }

    logger.info('WebSocket disconnected');
  }

  // ============================================================================
  // Private Methods
  // ============================================================================

  private sign(queryString: string): string {
    return crypto
      .createHmac('sha256', this.apiSecret)
      .update(queryString)
      .digest('hex');
  }

  private async createListenKey(): Promise<string> {
    const timestamp = Date.now();
    const queryString = `timestamp=${timestamp}`;
    const signature = this.sign(queryString);

    const response = await fetch(`${this.baseUrl}/fapi/v1/listenKey?${queryString}&signature=${signature}`, {
      method: 'POST',
      headers: {
        'X-MBX-APIKEY': this.apiKey,
      },
    });

    if (!response.ok) {
      const error = await response.json();
      throw new Error(`Failed to create listen key: ${JSON.stringify(error)}`);
    }

    const data = await response.json() as { listenKey: string };
    return data.listenKey;
  }

  private async refreshListenKey(): Promise<void> {
    if (!this.listenKey) return;

    const timestamp = Date.now();
    const queryString = `timestamp=${timestamp}`;
    const signature = this.sign(queryString);

    const response = await fetch(`${this.baseUrl}/fapi/v1/listenKey?${queryString}&signature=${signature}`, {
      method: 'PUT',
      headers: {
        'X-MBX-APIKEY': this.apiKey,
      },
    });

    if (!response.ok) {
      const error = await response.json();
      logger.error({ error }, 'Failed to refresh listen key');
      // Force reconnect on refresh failure
      this.scheduleReconnect();
    } else {
      logger.debug('Listen key refreshed');
    }
  }

  private async deleteListenKey(): Promise<void> {
    if (!this.listenKey) return;

    const timestamp = Date.now();
    const queryString = `timestamp=${timestamp}`;
    const signature = this.sign(queryString);

    await fetch(`${this.baseUrl}/fapi/v1/listenKey?${queryString}&signature=${signature}`, {
      method: 'DELETE',
      headers: {
        'X-MBX-APIKEY': this.apiKey,
      },
    });
  }

  private async connectWebSocket(): Promise<void> {
    return new Promise((resolve, reject) => {
      const wsUrl = `${this.wsBaseUrl}/ws/${this.listenKey}`;
      this.ws = new WebSocket(wsUrl);

      this.ws.on('open', () => {
        this.reconnectAttempts = 0;
        logger.debug('WebSocket connection opened');
        resolve();
      });

      this.ws.on('message', (data: WebSocket.Data) => {
        this.handleMessage(data);
      });

      this.ws.on('ping', () => {
        this.ws?.pong();
      });

      this.ws.on('error', (error) => {
        logger.error({ error }, 'WebSocket error');
        reject(error);
      });

      this.ws.on('close', (code, reason) => {
        logger.warn({ code, reason: reason.toString() }, 'WebSocket closed');
        if (!this.isClosing) {
          this.scheduleReconnect();
        }
      });
    });
  }

  private handleMessage(data: WebSocket.Data): void {
    try {
      const event = JSON.parse(data.toString()) as UserDataEvent;

      if (event.e === 'ORDER_TRADE_UPDATE') {
        this.handleOrderUpdate(event as OrderTradeUpdateEvent);
      } else if (event.e === 'ACCOUNT_UPDATE') {
        // Could handle position changes here if needed
        logger.debug('Account update received');
      }
    } catch (error) {
      logger.error({ error, data: data.toString().substring(0, 100) }, 'Failed to parse WebSocket message');
    }
  }

  private handleOrderUpdate(event: OrderTradeUpdateEvent): void {
    const order = event.o;

    logger.debug({
      symbol: order.s,
      orderId: order.i,
      status: order.X,
      type: order.o,
      side: order.S,
    }, 'Order update received');

    // Only emit for FILLED orders
    if (order.X !== 'FILLED') {
      return;
    }

    const fillEvent: OrderFillEvent = {
      symbol: order.s,
      orderId: order.i,
      side: order.S.toLowerCase() as 'buy' | 'sell',
      orderType: order.o,
      status: order.X,
      price: parseFloat(order.p),
      avgPrice: parseFloat(order.ap),
      quantity: parseFloat(order.q),
      filledQuantity: parseFloat(order.z),
      realizedProfit: parseFloat(order.rp),
      isClosePosition: order.cp,
    };

    logger.info({
      symbol: fillEvent.symbol,
      orderId: fillEvent.orderId,
      side: fillEvent.side,
      avgPrice: fillEvent.avgPrice,
    }, 'Order FILLED');

    if (this.onOrderFill) {
      Promise.resolve(this.onOrderFill(fillEvent)).catch((error) => {
        logger.error({ error, fillEvent }, 'Error in order fill callback');
      });
    }
  }

  private startKeepAlive(): void {
    this.keepAliveInterval = setInterval(() => {
      this.refreshListenKey().catch((error) => {
        logger.error({ error }, 'Keep-alive failed');
      });
    }, KEEP_ALIVE_INTERVAL_MS);
  }

  private scheduleReconnect(): void {
    if (this.isClosing) return;

    const delay = Math.min(
      INITIAL_RECONNECT_DELAY_MS * Math.pow(2, this.reconnectAttempts),
      MAX_RECONNECT_DELAY_MS
    );

    logger.info({ delay, attempt: this.reconnectAttempts + 1 }, 'Scheduling reconnect');

    this.reconnectTimeout = setTimeout(async () => {
      this.reconnectAttempts++;
      try {
        await this.connect();
      } catch (error) {
        logger.error({ error }, 'Reconnect failed');
        this.scheduleReconnect();
      }
    }, delay);
  }
}

/**
 * Create WebSocket instance
 */
export function createBinanceWebSocket(credentials: ExchangeCredentials): BinanceWebSocket {
  return new BinanceWebSocket(credentials);
}
