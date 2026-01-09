import { createLogger } from '../core/logger.js';
import type {
  ParsedMessage,
  TradingSignal,
  StopLossUpdate,
  PositionClose,
  PendingOrdersSummary,
  OrderSide,
  OrderType,
  SignalStatus,
  LotSize,
} from '../core/types.js';

const logger = createLogger('signal-parser');

/**
 * Signal Parser
 *
 * Parses raw Telegram messages into structured signal objects.
 *
 * Message formats (from docs):
 * 1. Order: "Buy limit Creada/Ejecutada BTCUSD $112764.51, Sl: 73700; Lotaje: Medio"
 * 2. SL Update: "SL BTCUSD $112880"
 * 3. Close: "Cierre BTCUSD $114580"
 * 4. Pending Summary: Multi-line list starting with "ORDENES PENDIENTES"
 */

// Remove emojis, markdown, and extra whitespace
function cleanMessage(text: string): string {
  return text
    .replace(/\*\*/g, '')                    // Remove markdown bold
    .replace(/[\u{1F300}-\u{1F9FF}]/gu, '')  // Remove emojis
    .replace(/[\u{2600}-\u{26FF}]/gu, '')    // Remove misc symbols
    .replace(/[\u{2700}-\u{27BF}]/gu, '')    // Remove dingbats
    .replace(/[\u{2300}-\u{23FF}]/gu, '')    // Remove misc technical (⏱️, etc.)
    .replace(/[\u{FE00}-\u{FE0F}]/gu, '')    // Remove variation selectors
    .replace(/\s+/g, ' ')                    // Normalize whitespace
    .trim();
}

// Extract numbers from string (handles both $93145.02 and 93145.02 formats)
function extractPrice(str: string): number | null {
  const match = str.match(/\$?([\d,]+\.?\d*)/);
  if (!match?.[1]) return null;
  return parseFloat(match[1].replace(/,/g, ''));
}

// Parse lot size from Spanish
function parseLotSize(str: string): LotSize | undefined {
  const lower = str.toLowerCase();
  if (lower.includes('bajo')) return 'bajo';
  if (lower.includes('medio')) return 'medio';
  if (lower.includes('alto')) return 'alto';
  return undefined;
}

// Parse order side (English and Spanish)
function parseOrderSide(str: string): OrderSide | null {
  const lower = str.toLowerCase();
  if (lower.includes('buy') || lower.includes('compra')) return 'buy';
  if (lower.includes('sell') || lower.includes('venta')) return 'sell';
  return null;
}

// Parse order type
function parseOrderType(str: string): OrderType {
  const lower = str.toLowerCase();
  if (lower.includes('market')) return 'market';
  return 'limit'; // Default to limit
}

// Parse signal status
function parseSignalStatus(str: string): SignalStatus | null {
  const lower = str.toLowerCase();
  if (lower.includes('creada')) return 'created';
  if (lower.includes('ejecutada')) return 'executed';
  // For signals without explicit status (like "Compra TSLA $437"), treat as direct entry
  // These are immediate buy/sell signals that don't have a prior CREADA
  if (lower.includes('compra') || lower.includes('venta')) return 'direct';
  return null;
}

// Parse instrument (BTCUSD, ETHUSD, TSLA, etc.)
function parseInstrument(str: string): string | null {
  // Match common patterns: BTCUSD, ETHUSD, TSLA, etc.
  // Exclude common non-instrument words
  const excludeWords = ['SL', 'TP', 'USD', 'USDT', 'BUY', 'SELL', 'LIMIT', 'MARKET', 'CREADA', 'EJECUTADA', 'CIERRE', 'COMPRA', 'VENTA'];

  // Find all potential instrument matches
  const matches = str.match(/\b([A-Z]{2,10}(?:USD)?)\b/g);
  if (!matches) return null;

  // Return first match that's not in exclude list
  for (const match of matches) {
    if (!excludeWords.includes(match.toUpperCase())) {
      return match;
    }
  }
  return null;
}

// Parse multiple stop loss levels
function parseStopLossLevels(str: string): number[] {
  // Match "Sl: 64800, 73700, 79000" or "SL: 73700"
  const slMatch = str.match(/[Ss][Ll]:\s*([\d,.\s]+)/);
  if (!slMatch?.[1]) return [];

  const levels = slMatch[1]
    .split(/[,;]/)
    .map((s) => parseFloat(s.replace(/\s/g, '')))
    .filter((n) => !isNaN(n) && n > 0);

  return levels;
}

// Parse take profit if present
function parseTakeProfit(str: string): number | undefined {
  const tpMatch = str.match(/[Tt][Pp]:\s*\$?([\d,]+\.?\d*)/);
  if (!tpMatch?.[1]) return undefined;
  return parseFloat(tpMatch[1].replace(/,/g, ''));
}

/**
 * Parse a trading signal (CREADA or EJECUTADA)
 * Format: "Buy limit Creada BTCUSD $112764.51, Sl: 73700; Lotaje: Medio"
 * Also handles: "**⏱️📈** Buy limit **Creada** BTCUSD $93818.56, Sl: 64800, 73700, 79000; Lotaje: **Medio**"
 */
function parseTradingSignal(
  text: string,
  timestamp: Date,
  messageId: number
): TradingSignal | null {
  const cleaned = cleanMessage(text);

  const side = parseOrderSide(cleaned);
  const status = parseSignalStatus(cleaned);
  const instrument = parseInstrument(cleaned);

  if (!side || !status || !instrument) {
    return null;
  }

  // Extract entry price - look for the price that comes AFTER the instrument and BEFORE "Sl:"
  // Pattern: BTCUSD $93818.56, Sl: or BTCUSD $93818.56 Sl:
  const pricePattern = new RegExp(`${instrument}\\s*\\$?\\s*([\\d,]+\\.?\\d*)`, 'i');
  const priceMatch = cleaned.match(pricePattern);
  const price = priceMatch?.[1] ? parseFloat(priceMatch[1].replace(/,/g, '')) : null;

  if (!price) {
    logger.warn({ text: cleaned }, 'Could not extract price from signal');
    return null;
  }

  const stopLossLevels = parseStopLossLevels(cleaned);
  const takeProfit = parseTakeProfit(cleaned);
  const lotSize = parseLotSize(cleaned);
  const orderType = parseOrderType(cleaned);

  return {
    type: 'order',
    status,
    side,
    orderType,
    instrument,
    price,
    stopLossLevels,
    takeProfit,
    lotSize,
    rawMessage: text,
    timestamp,
    messageId,
  };
}

/**
 * Parse stop loss update
 * Format: "SL BTCUSD $112880"
 * Also handles: "**🚀** SL **BTCUSD** $93600"
 */
function parseStopLossUpdate(
  text: string,
  timestamp: Date,
  messageId: number
): StopLossUpdate | null {
  const cleaned = cleanMessage(text);

  // Check for SL update pattern - can start with emoji or directly with SL
  // Pattern: SL followed by instrument and price
  // Examples: "🚀 SL BTCUSD $93600", "SL BTCUSD $112880"
  if (!cleaned.match(/\bSL\s+[A-Z]/i)) {
    return null;
  }

  // Make sure this isn't part of a trading signal (which has "Sl:" with colon for stop loss levels)
  if (cleaned.match(/\bSl:/i) || cleaned.match(/\b(creada|ejecutada|compra|venta|buy|sell)\b/i)) {
    return null;
  }

  const instrument = parseInstrument(cleaned);
  const newStopLoss = extractPrice(cleaned);

  if (!instrument || !newStopLoss) {
    return null;
  }

  return {
    type: 'sl_update',
    instrument,
    newStopLoss,
    rawMessage: text,
    timestamp,
    messageId,
  };
}

/**
 * Parse position close
 * Format: "Cierre BTCUSD $114580"
 */
function parsePositionClose(
  text: string,
  timestamp: Date,
  messageId: number
): PositionClose | null {
  const cleaned = cleanMessage(text);

  if (!cleaned.toLowerCase().includes('cierre')) {
    return null;
  }

  const instrument = parseInstrument(cleaned);
  const closePrice = extractPrice(cleaned);

  if (!instrument || !closePrice) {
    return null;
  }

  return {
    type: 'close',
    instrument,
    closePrice,
    rawMessage: text,
    timestamp,
    messageId,
  };
}

/**
 * Parse pending orders summary
 * Format: Multi-line starting with "ORDENES PENDIENTES"
 */
function parsePendingOrdersSummary(
  text: string,
  timestamp: Date,
  messageId: number
): PendingOrdersSummary | null {
  if (!text.toUpperCase().includes('ORDENES PENDIENTES')) {
    return null;
  }

  const lines = text.split('\n').filter((line) => line.trim());
  const orders: PendingOrdersSummary['orders'] = [];

  for (const line of lines) {
    // Skip the header line
    if (line.toUpperCase().includes('ORDENES PENDIENTES')) continue;

    const side = parseOrderSide(line);
    const instrument = parseInstrument(line);

    if (!side || !instrument) continue;

    // Extract price - number before "SL:"
    const priceMatch = line.match(/([A-Z]+)\s+([\d.]+)\s+SL:/i);
    const price = priceMatch?.[2] ? parseFloat(priceMatch[2]) : null;

    // Extract SL
    const slMatch = line.match(/SL:\s*([\d.]+)/i);
    const stopLoss = slMatch?.[1] ? parseFloat(slMatch[1]) : null;

    if (price && stopLoss) {
      orders.push({
        side,
        orderType: 'limit',
        instrument,
        price,
        stopLoss,
      });
    }
  }

  if (orders.length === 0) {
    return null;
  }

  return {
    type: 'pending_summary',
    orders,
    rawMessage: text,
    timestamp,
    messageId,
  };
}

/**
 * Main parser function - attempts to parse message into known types
 */
export function parseMessage(
  text: string,
  timestamp: Date,
  messageId: number
): ParsedMessage {
  // Try each parser in order of specificity

  // 1. Check for pending orders summary (multi-line)
  const pendingSummary = parsePendingOrdersSummary(text, timestamp, messageId);
  if (pendingSummary) {
    logger.debug({ type: 'pending_summary', count: pendingSummary.orders.length }, 'Parsed pending summary');
    return pendingSummary;
  }

  // 2. Check for position close
  const close = parsePositionClose(text, timestamp, messageId);
  if (close) {
    logger.debug({ type: 'close', instrument: close.instrument }, 'Parsed close');
    return close;
  }

  // 3. Check for SL update (before trading signal to avoid false matches)
  const slUpdate = parseStopLossUpdate(text, timestamp, messageId);
  if (slUpdate) {
    logger.debug({ type: 'sl_update', instrument: slUpdate.instrument }, 'Parsed SL update');
    return slUpdate;
  }

  // 4. Check for trading signal (CREADA/EJECUTADA)
  const signal = parseTradingSignal(text, timestamp, messageId);
  if (signal) {
    logger.debug(
      { type: 'order', status: signal.status, instrument: signal.instrument },
      'Parsed trading signal'
    );
    return signal;
  }

  // Unknown message type
  logger.debug({ text: text.substring(0, 100) }, 'Unknown message type');
  return {
    type: 'unknown',
    rawMessage: text,
    timestamp,
    messageId,
  };
}

/**
 * Check if a parsed message is actionable (requires bot action)
 */
export function isActionableMessage(parsed: ParsedMessage): boolean {
  return parsed.type !== 'unknown';
}

/**
 * Map instrument from signal format to exchange format
 * BTCUSD -> BTC/USDT:USDT (CCXT unified format for Binance linear perpetuals)
 */
export function mapInstrumentToSymbol(
  instrument: string,
  exchange: 'binance' | 'bybit' = 'binance'
): string {
  // Remove USD suffix to get base asset (e.g., BTCUSD -> BTC)
  const base = instrument.replace(/USD$/, '');

  switch (exchange) {
    case 'binance':
      // CCXT unified format for linear perpetuals: BASE/USDT:USDT
      return `${base}/USDT:USDT`;
    case 'bybit':
      return `${base}/USDT:USDT`;
    default:
      return `${base}/USDT:USDT`;
  }
}
