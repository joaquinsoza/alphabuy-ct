# AlphaBuy as a Service - Multi-User Architecture Plan

This document outlines the feasibility and implementation approach for converting AlphaBuy V3 from a single-user trading bot to a multi-user service that executes trades simultaneously across multiple Binance accounts.

## Executive Summary

**Viability: High** - The current architecture is modular and well-suited for multi-user extension. Core components (signal parsing, risk calculation) are stateless and can be shared, while user-specific components (exchange clients, position tracking) can be instantiated per user.

## Current Architecture Analysis

### Components That Can Be Shared (Single Instance)
| Component | Location | Reason |
|-----------|----------|--------|
| TelegramListener | `src/telegram/listener.ts` | Single signal source for all users |
| SignalParser | `src/parser/signal-parser.ts` | Stateless - parses text to typed objects |
| RiskCalculator | `src/risk/calculator.ts` | Pure functions - no state, just math |
| TelegramNotifier | `src/telegram/notifier.ts` | Single admin notification channel |

### Components That Need Per-User Instances
| Component | Location | Reason |
|-----------|----------|--------|
| BinanceExchange | `src/exchange/binance/client.ts` | Holds API credentials |
| BinanceWebSocket | `src/exchange/binance/websocket.ts` | User-specific listenKey |
| PositionTracker | `src/trading/position-tracker.ts` | Tracks user's positions |
| OrderHandler | `src/trading/order-handler.ts` | Executes with user's client |

### Why This Is Achievable

1. **Clean Separation of Concerns**: The signal parsing pipeline is completely decoupled from order execution. A `TradingSignal` object is passed to `OrderHandler` - we can simply pass it to multiple handlers.

2. **Stateless Exchange Client**: `BinanceExchange` doesn't maintain global state. Each instance only holds credentials and makes independent API calls.

3. **Repository Pattern**: The database layer uses a repository pattern (`PositionRepository`) which can easily be extended to filter by `userId`.

4. **Event-Driven Fill Handling**: `FillHandler` processes WebSocket events independently - multiple WebSocket connections can each have their own handler.

## Proposed Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                     SHARED LAYER                                 │
├─────────────────────────────────────────────────────────────────┤
│  TelegramListener → SignalParser → Signal Router                │
└─────────────────────────────────────────────────────────────────┘
                              │
                              │ ParsedMessage
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                   USER CLIENT MANAGER                            │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │  Map<userId, UserTradingContext>                         │   │
│  │    - BinanceExchange (credentials)                       │   │
│  │    - BinanceWebSocket (fills)                            │   │
│  │    - PositionTracker (trailing SL)                       │   │
│  │    - OrderHandler (execution)                            │   │
│  └──────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
                              │
                              │ Promise.allSettled()
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                   PARALLEL EXECUTION                             │
│  User 1: placeOrder() ─────────────────────────► Result/Error   │
│  User 2: placeOrder() ─────────────────────────► Result/Error   │
│  User 3: placeOrder() ─────────────────────────► Result/Error   │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                   RESULT AGGREGATION                             │
│  - Log per-user results                                         │
│  - Send aggregated notification                                 │
│  - Handle individual failures gracefully                        │
└─────────────────────────────────────────────────────────────────┘
```

## Database Schema Changes

### New Users Table
```sql
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  binance_api_key TEXT NOT NULL,      -- encrypted
  binance_api_secret TEXT NOT NULL,   -- encrypted
  is_active BOOLEAN DEFAULT true,
  risk_multiplier REAL DEFAULT 1.0,   -- scale position sizes
  created_at TIMESTAMP DEFAULT NOW(),
  updated_at TIMESTAMP DEFAULT NOW()
);
```

### Modified Positions Table
```sql
ALTER TABLE positions ADD COLUMN user_id UUID REFERENCES users(id);
CREATE INDEX idx_positions_user_id ON positions(user_id);
```

### Drizzle Schema
```typescript
// src/database/schema.ts
export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  binanceApiKey: text('binance_api_key').notNull(),
  binanceApiSecret: text('binance_api_secret').notNull(),
  isActive: boolean('is_active').default(true),
  riskMultiplier: real('risk_multiplier').default(1),
  createdAt: timestamp('created_at').defaultNow(),
  updatedAt: timestamp('updated_at').defaultNow(),
});

// Add to existing positions table
userId: uuid('user_id').references(() => users.id).notNull(),
```

## Implementation Plan

### Phase 1: Foundation
1. Add `users` table schema
2. Add `userId` to positions table
3. Create `UserRepository` for CRUD operations
4. Implement credential encryption/decryption utilities

### Phase 2: Multi-Client Manager
1. Create `UserClientManager` class to manage per-user contexts
2. Refactor `OrderHandler` to accept exchange client as parameter
3. Implement user context initialization on startup
4. Add graceful handling for user additions/removals

### Phase 3: Parallel Execution
1. Create `SignalRouter` that distributes signals to all active users
2. Implement `Promise.allSettled()` execution pattern
3. Add per-user error isolation
4. Create aggregated result logging

### Phase 4: Position Tracking
1. Extend `PositionRepository` queries to filter by userId
2. Create per-user `PositionTracker` instances
3. Ensure trailing SL updates are user-scoped

### Phase 5: Notifications & Monitoring
1. Aggregate execution results for admin notifications
2. Add per-user success/failure reporting
3. Implement user-specific error alerting

## Key Code Changes

### UserClientManager
```typescript
// src/services/user-client-manager.ts
interface UserTradingContext {
  user: User;
  exchange: BinanceExchange;
  websocket: BinanceWebSocket;
  orderHandler: OrderHandler;
  positionTracker: PositionTracker;
}

class UserClientManager {
  private contexts = new Map<string, UserTradingContext>();

  async initializeAllUsers(): Promise<void> {
    const users = await userRepository.findAllActive();
    await Promise.all(users.map(u => this.initializeUser(u)));
  }

  async initializeUser(user: User): Promise<void> {
    const credentials = decryptCredentials(user);
    const exchange = new BinanceExchange(credentials);
    await exchange.connect();

    const websocket = new BinanceWebSocket(credentials);
    const fillHandler = new FillHandler(/* ... */);
    await websocket.connect(fillHandler);

    // ... initialize other components

    this.contexts.set(user.id, { user, exchange, websocket, /* ... */ });
  }

  async executeForAllUsers(signal: TradingSignal): Promise<ExecutionResult[]> {
    const executions = Array.from(this.contexts.values())
      .filter(ctx => ctx.user.isActive)
      .map(ctx => this.executeForUser(ctx, signal));

    return Promise.allSettled(executions);
  }
}
```

### Signal Router Integration
```typescript
// src/index.ts (modified)
telegramListener.onMessage(async (message) => {
  const parsed = signalParser.parse(message);

  if (parsed.type === 'order') {
    const results = await userClientManager.executeForAllUsers(parsed);
    await notifier.sendAggregatedResult(results);
  }
  // ... handle other message types
});
```

## Considerations

### Rate Limiting
- Binance allows 1200 requests/minute per IP
- 3 users executing simultaneously = ~3x API calls per signal
- With typical signal frequency (few per hour), this is well within limits
- Consider staggering requests by 50-100ms if scaling to 10+ users

### Error Isolation
- Use `Promise.allSettled()` not `Promise.all()` to prevent cascade failures
- One user's API error (expired key, insufficient balance) must not affect others
- Log and notify per-user failures independently

### Credential Security
- Store encrypted with `crypto.createCipheriv('aes-256-gcm', ...)`
- Encryption key in environment variable, not in database
- Consider key rotation strategy for production

### WebSocket Connections
- Each user needs their own WebSocket for order fill events
- Alternative: Single admin WebSocket won't work (user-specific listenKey required)
- Monitor connection health per user, auto-reconnect on failure

### Position Sizing
- Risk calculation happens per-user based on their account balance
- Optional `riskMultiplier` field allows scaling (e.g., 0.5 = half position sizes)
- Users with insufficient balance will fail gracefully with notification

## MVP Approach (Fastest Path)

For initial testing, skip database user management and use environment variables:

```bash
# .env
USERS_CONFIG='[
  {"id":"user1","name":"Alice","apiKey":"xxx","apiSecret":"yyy"},
  {"id":"user2","name":"Bob","apiKey":"xxx","apiSecret":"yyy"},
  {"id":"user3","name":"Charlie","apiKey":"xxx","apiSecret":"yyy"}
]'
```

This allows testing the parallel execution architecture before building full user CRUD.

## Effort Estimate

| Phase | Effort | Description |
|-------|--------|-------------|
| Phase 1 | 2-3 hours | Database schema + encryption |
| Phase 2 | 3-4 hours | UserClientManager + refactoring |
| Phase 3 | 2-3 hours | Parallel execution + error handling |
| Phase 4 | 2-3 hours | Per-user position tracking |
| Phase 5 | 2-3 hours | Notifications + monitoring |
| Testing | 3-4 hours | Integration testing, edge cases |
| **Total** | **14-20 hours** | Full implementation |

MVP (env-based users, no DB management): **8-10 hours**

## Conclusion

Converting AlphaBuy to a multi-user service is highly feasible due to:

1. **Modular architecture** - Clear separation between shared and user-specific components
2. **Stateless design** - Exchange clients and calculators don't maintain global state
3. **Repository pattern** - Database queries easily extended with userId filtering
4. **Event-driven design** - WebSocket handlers work independently per user

The main work involves creating a `UserClientManager` to orchestrate per-user contexts and wrapping signal handling in parallel execution. The existing code requires minimal modification - primarily adding userId parameters and creating the orchestration layer.
