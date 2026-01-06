# VIP Trading Signal Strategy Documentation

## Overview

This bot copies trades from a VIP Telegram trading channel. The channel owner shares their real Exness account trades, which we replicate on Binance Futures.

---

## Signal Message Types

### 1. Order Created (CREADA) - Pending Limit Order

```
Buy limit Creada BTCUSD $112764.51, Sl: 73700; Lotaje: Medio
```

| Field | Description |
|-------|-------------|
| `Buy/Sell limit` | Order direction and type |
| `Creada` | Status: Order placed, NOT yet filled |
| `BTCUSD` | Trading instrument |
| `$112764.51` | Entry price (limit price) |
| `Sl: 73700` | Stop Loss level(s) - may have multiple options |
| `Lotaje: Medio` | Position size hint (Bajo/Medio/Alto) |

**Bot Action:** Place a limit order at the specified price with SL.

---

### 2. Order Executed (EJECUTADA) - Filled Order

```
Buy limit Ejecutada BTCUSD $112764.51, Sl: 73700
```

| Field | Description |
|-------|-------------|
| `Ejecutada` | Status: Order has been FILLED |

**Bot Action:**
- If we have a pending order at this price → Confirm it filled
- If we missed the entry → Consider market order entry (configurable)

---

### 3. Stop Loss Update

```
SL BTCUSD $112880
```

**Meaning:** Move Stop Loss to $112,880 for ALL profitable BTCUSD positions.

**Important Rules:**
- Only update SL for positions currently in PROFIT
- Positions in LOSS keep their original structural SL
- This is how trailing stops work in this strategy

**Bot Action:** Update SL only for positions where `current_price > entry_price` (for longs).

---

### 4. Position Closed (Cierre) - Informational

```
Cierre BTCUSD $114580
```

**Meaning:** Position was closed at $114,580.

**Note:** Most closes via SL are NOT announced. This is informational only.

**Bot Action:** Log and reconcile with our position state.

---

### 5. Pending Orders Summary (Daily)

```
ORDENES PENDIENTES

Buy Limit BTCUSD 104543.02 SL: 73700
Buy Limit BTCUSD 106296.44 SL: 73700
Buy Limit ETHUSD 3524.49 SL: 2300
Buy Limit TSLA 292.29 SL: 198
```

**Timing:** Sent twice daily (start and end of day).

**Bot Action:** Reconcile our pending orders with this list. Cancel/add as needed.

---

## Multiple Stop Loss Levels

When a signal shows multiple SL values like `Sl: 64800, 73700, 79000`:

| SL Level | Risk Profile | Distance from Entry |
|----------|--------------|---------------------|
| 64800 | Conservative | Farthest (safest) |
| 73700 | Moderate | Middle |
| 79000 | Aggressive | Closest (riskier) |

**These are OPTIONS, not sequential levels.** Choose based on your risk tolerance.

**Recommendation:** Use the middle or farthest SL for automation to avoid premature stops.

---

## Position Sizing (Lotaje)

| Level | Meaning | Suggested % of Account |
|-------|---------|----------------------|
| `Bajo` | Low importance | 0.5-1% risk |
| `Medio` | Medium importance | 1-2% risk |
| `Alto` | High importance | 2-3% risk |

**Note:** The original signals don't share exact lot sizes. These are just hints.

---

## Strategy Rules

### Bull Market Phase (Current: 2025-2026)

1. **Primary Direction:** Long only (buys)
2. **Entry:** On retests of support levels
3. **Structural SL:** Currently $67,000 (major cycle support)
4. **SL Management:**
   - Start with structural SL (far from entry)
   - Move to breakeven when in profit
   - Trail up as price advances
5. **Accumulation:** Open additional positions on new dips

### Bear Market Phase (Future)

1. **Primary Direction:** Short only (sells)
2. **Entry:** On retests of resistance levels
3. **Mirror opposite of bull strategy**

### Phase Detection

The cycle phase is determined by:
- **Power Law Oscillator:** > 0.35-0.5 = cycle top approaching
- **RSI (EMA 50):** > 73 = near maximum
- Source: https://charts.bitbo.io/power-law-oscillator/

---

## Instruments Traded

| Symbol | Asset | Notes |
|--------|-------|-------|
| BTCUSD | Bitcoin | Primary focus |
| ETHUSD | Ethereum | Secondary |
| TSLA | Tesla Stock | Occasional |

**For Binance Futures:** Map to `BTCUSDT`, `ETHUSDT`, etc.

---

## Bot Behavior Summary

```
On CREADA message:
  1. Parse signal details
  2. Calculate position size based on Lotaje + account balance
  3. Place limit order with SL
  4. Store in database as "pending"
  5. Notify user: "Limit order placed"

On EJECUTADA message:
  1. Check if we have matching pending order
  2. If yes → Mark as "active", notify user
  3. If no → Option to market enter (configurable)
  4. Activate position monitoring

On SL Update message:
  1. Get all active positions for that instrument
  2. Filter to only positions in PROFIT
  3. Update their SL to new level
  4. Notify user of updated positions

On Cierre message:
  1. Log the close
  2. If we still have position → close it too
  3. Calculate and log P&L

On Pending Summary:
  1. Compare with our pending orders
  2. Cancel orders not in list
  3. Add orders we're missing
  4. Log reconciliation report
```

---

## Risk Management Notes

1. **Max risk per trade:** < 4% of account (ideal)
2. **Leverage:** Configurable, but be conservative
3. **Never remove structural SL** on losing positions
4. **Only trail SL** when in profit

---

## Emojis in Messages

| Emoji | Meaning |
|-------|---------|
| Stopwatch + Chart | Standard signal prefix |
| Rocket | SL update message |
| Lock | Position closed |
| Bell | Pending orders summary |
