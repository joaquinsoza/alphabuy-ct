# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

AlphaBuy V3 is a Telegram signal copy trading bot that monitors a VIP trading channel via MTProto and automatically executes trades on Binance Futures. It parses Spanish-language trading signals and manages positions with risk-based sizing and trailing stop loss.

## Commands

```bash
# Development
pnpm run dev              # Start with tsx watch (hot reload)
pnpm run build            # Compile TypeScript
pnpm run start            # Run compiled dist/index.js

# Testing & Linting
pnpm run test             # Run vitest
pnpm run lint             # ESLint on src/
pnpm run typecheck        # TypeScript check (no emit)

# Database (Drizzle ORM + PostgreSQL)
pnpm run db:push          # Push schema directly to database
pnpm run db:generate      # Generate migrations
pnpm run db:migrate       # Run migrations
pnpm run db:studio        # Open Drizzle Studio GUI

# Utility Scripts
pnpm run test-signals     # Test signal parser on last 100 channel messages
pnpm run get-chat-id      # Get your Telegram chat ID for notifications
pnpm run export           # Export messages from channel
```

## Architecture

### Core Flow
1. **TelegramListener** (`src/telegram/listener.ts`) - Connects via MTProto, monitors VIP channel for new messages
2. **SignalParser** (`src/parser/signal-parser.ts`) - Parses Spanish trading signals into typed objects
3. **OrderHandler** (`src/trading/order-handler.ts`) - Processes parsed signals, places orders via exchange client
4. **FillHandler** (`src/trading/fill-handler.ts`) - Handles WebSocket order fill events
5. **PositionTracker** (`src/trading/position-tracker.ts`) - Polls for trailing stop loss updates
6. **TelegramNotifier** (`src/telegram/notifier.ts`) - Sends notifications via bot, handles commands

### Signal Types (Spanish)
- **CREADA** - Limit order created, places pending order
- **EJECUTADA** - Order executed, marks position active
- **SL Update** - Stop loss moved (only applied when in profit)
- **Cierre** - Position closed
- **Compra/Venta** - Direct buy/sell signals

### Key Modules
- `src/core/` - Config (Zod schema), types, logger (pino)
- `src/database/` - Drizzle schema and repository pattern
- `src/exchange/binance/` - REST client and WebSocket for order fills
- `src/risk/calculator.ts` - Position sizing based on account balance, SL distance, lot size

### Type System
All parsed messages conform to `ParsedMessage` union type in `src/core/types.ts`:
- `TradingSignal` - Order with status (created/executed/direct)
- `StopLossUpdate` - SL move for existing position
- `PositionClose` - Close signal
- `PendingOrdersSummary` - Multi-order summary
- `UnknownMessage` - Unparseable message

### Database
PostgreSQL with Drizzle ORM. Schema in `src/database/schema.ts`:
- `positions` - Tracked positions with status, SL levels, PnL
- `messages` - Raw message logging
- `dailyStats` - Daily trading statistics

### Symbol Mapping
Signals use format like `BTCUSD`, mapped to Binance perpetuals as `BTC/USDT:USDT` via `mapInstrumentToSymbol()`.

## Environment Variables

Required in `.env` (see `.env.example`):
- Telegram MTProto: `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_PHONE`
- Telegram Bot: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `TELEGRAM_CHANNEL`
- Binance: `BINANCE_API_KEY`, `BINANCE_API_SECRET`, `BINANCE_TESTNET`
- Risk: `RISK_PER_TRADE_PERCENT`, `MAX_OPEN_POSITIONS`, `DEFAULT_LEVERAGE`
- Lot Size Multipliers: `LOTAJE_BAJO_RISK_PERCENT`, `LOTAJE_MEDIO_RISK_PERCENT`, `LOTAJE_ALTO_RISK_PERCENT`
- Database: `DATABASE_URL` (PostgreSQL connection string)

## Path Alias

`@/*` maps to `./src/*` (configured in tsconfig.json).
