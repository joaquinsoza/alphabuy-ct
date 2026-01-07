# AlphaBuy V3

Automated copy trading bot for the **Nicolas Palacios VIP Trading Channel**. Monitors Telegram signals and executes trades on Binance Futures.

## Features

- Real-time Telegram channel monitoring via MTProto
- Automatic order execution on Binance Futures
- Risk-based position sizing (% of account per trade)
- Dynamic stop loss updates (only when in profit)
- Telegram bot notifications for all trading activity
- PostgreSQL database for position tracking
- Support for multiple instruments (BTCUSD, ETHUSD, TSLA, etc.)

## Signal Types Supported

| Signal | Description |
|--------|-------------|
| **CREADA** | Limit order created - places pending order |
| **EJECUTADA** | Order executed - marks position as active |
| **SL Update** | Stop loss moved (applied only if position is in profit) |
| **Cierre** | Position closed |
| **Compra/Venta** | Direct buy/sell signals (stocks) |

## Prerequisites

- Node.js 18+
- PostgreSQL database
- Telegram API credentials (api_id, api_hash)
- Telegram Bot token
- Binance Futures API keys

## Installation

```bash
# Clone the repository
git clone <repo-url>
cd alphabuy

# Install dependencies
pnpm install

# Set up environment variables
cp .env.example .env
# Edit .env with your credentials

# Push database schema
pnpm run db:push

# Start the bot
pnpm tsx src/index.ts
```

## Configuration

Create a `.env` file with the following variables:

```env
# Telegram MTProto (get from https://my.telegram.org)
TELEGRAM_API_ID=your_api_id
TELEGRAM_API_HASH=your_api_hash
TELEGRAM_PHONE=+1234567890

# Telegram Bot (create via @BotFather)
TELEGRAM_BOT_TOKEN=your_bot_token
TELEGRAM_CHAT_ID=your_chat_id

# Channel to monitor (use -100 prefix for supergroups)
TELEGRAM_CHANNEL=-1001234567890

# Binance Futures API
BINANCE_API_KEY=your_api_key
BINANCE_API_SECRET=your_api_secret
BINANCE_TESTNET=false

# Risk Management
DEFAULT_LEVERAGE=2
MAX_LEVERAGE=3
RISK_PER_TRADE_PERCENT=2
MAX_OPEN_POSITIONS=10

# Lot Size Risk Multipliers
LOTAJE_BAJO_RISK_PERCENT=1
LOTAJE_MEDIO_RISK_PERCENT=2
LOTAJE_ALTO_RISK_PERCENT=3

# Stop Loss Selection (1=closest, 2=middle, 3=farthest)
PREFERRED_SL_INDEX=2

# Database
DATABASE_URL=postgresql://user:password@localhost:5432/alphabuy

# Logging
LOG_LEVEL=info
```

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm run dev` | Start bot in development mode (watch) |
| `pnpm run build` | Compile TypeScript to JavaScript |
| `pnpm run start` | Start compiled bot (production) |
| `pnpm run test-signals` | Test signal parser on last 100 channel messages |
| `pnpm run get-chat-id` | Get your Telegram chat ID for notifications |
| `pnpm run export` | Export messages from channel |
| `pnpm run db:generate` | Generate database migrations |
| `pnpm run db:migrate` | Run database migrations |
| `pnpm run db:push` | Push schema directly to database |
| `pnpm run db:studio` | Open Drizzle Studio (database GUI) |
| `pnpm run test` | Run tests |
| `pnpm run lint` | Run ESLint |
| `pnpm run typecheck` | Run TypeScript type checking |

## Bot Commands

Once running, interact with the bot via Telegram:

| Command | Description |
|---------|-------------|
| `/help` | Show available commands |
| `/status` | Show today's trading statistics |
| `/balance` | Show account balance |
| `/positions` | Show open positions count |

## Risk Management

The bot calculates position sizes based on:

1. **Account Balance** - Your available USDT
2. **Risk Percentage** - Determined by signal's lotaje (bajo=1%, medio=2%, alto=3%)
3. **Stop Loss Distance** - Wider SL = smaller position
4. **Leverage** - Default 2x (configurable)

### Safety Features

- **Liquidation Check**: Rejects trades where SL would trigger AFTER liquidation
- **Max Positions Limit**: Won't open more than configured max positions
- **Balance Check**: Ensures sufficient margin before placing orders
- **Profit-Only SL Updates**: Only moves SL when position is in profit

## VPS Deployment

### Using PM2 (Recommended)

```bash
# Install PM2
npm install -g pm2

# Start bot
pm2 start "pnpm tsx src/index.ts" --name alphabuy

# Auto-start on reboot
pm2 startup
pm2 save

# View logs
pm2 logs alphabuy
```

### Using Systemd

```bash
# Create service file
sudo nano /etc/systemd/system/alphabuy.service
```

```ini
[Unit]
Description=AlphaBuy Trading Bot
After=network.target

[Service]
Type=simple
User=your_user
WorkingDirectory=/opt/alphabuy
ExecStart=/usr/bin/npx tsx src/index.ts
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable alphabuy
sudo systemctl start alphabuy
```

## Project Structure

```
src/
├── core/           # Config, types, logger
├── database/       # PostgreSQL with Drizzle ORM
├── exchange/       # Binance Futures client
├── parser/         # Signal parsing logic
├── position/       # Position management
├── risk/           # Risk calculation
├── telegram/       # Telegram listener & notifier
└── scripts/        # Utility scripts
```

## Important Notes

- **Never commit `.env`** - Contains sensitive API keys
- **Backup `data/telegram-session.txt`** - Required for Telegram auth (but don't commit it)
- **Start with small amounts** - Test thoroughly before scaling up
- **Monitor logs** - Watch for errors and unexpected behavior

## Disclaimer

This bot is for educational purposes. Trading cryptocurrencies involves significant risk. Only trade with money you can afford to lose. The authors are not responsible for any financial losses.

## License

MIT
