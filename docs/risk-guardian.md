# Risk Guardian

The risk guardian reports an account's concentration, sector exposure, diversification, position limits,
buying power, daily loss and drawdown, and raises explainable recommendations. Every figure is computed from
persisted rows: cash and reservations from `accounts`, holdings from `positions` valued at
`instruments.last_price`, open buy quantities from `orders`, and equity history from `ledger_entries`
(`equity_after`) plus `league_equity_snapshots`.

Money is integer paise. Percentages are rounded half-up to two decimals using exact integer arithmetic.

## Formulas

| Measure | Formula |
| --- | --- |
| Total equity | cash + Σ holding market values |
| Buying power | cash − reserved cash for open buys |
| Stock concentration | holding market value ÷ total equity |
| Sector concentration | Σ holding market values in the sector ÷ total equity |
| HHI | Σ (valueᵢ ÷ invested)² over holdings |
| Effective holdings | 1 ÷ HHI |
| Diversification rating | < 2 concentrated; < 5 moderate; otherwise diversified; no holdings reported as `no_holdings` |
| Position utilisation | (held quantity + open buy remaining) ÷ position limit |
| Daily loss | max(0, start-of-day equity − current equity) |
| Drawdown | (peak equity − current equity) ÷ peak equity, peak measured since the last virtual reset |

## Status thresholds

- Concentration, sector and position limits: `warning` at 80% of the limit, `breach` above it.
- Daily loss and drawdown: `breach` at or above the limit (inclusive).
- A limit that is not set reports `not_set` and raises no finding.

## Trading day

The trading day is the Asia/Kolkata calendar day. Start-of-day equity is the last equity point before that
day's midnight IST, or the first point of the day if there is none.

## Pre-trade enforcement

Buy orders are checked against the guardian rules inside the order placement transaction, under the
per-symbol advisory lock and the account row lock:

- `MAX_POSITION_QUANTITY`: held plus open buy quantity including the new order must not exceed the limit.
- `DAILY_LOSS_LIMIT`: buys are rejected once today's loss reaches the limit.
- `MAX_DRAWDOWN`: buys are rejected once drawdown reaches the limit.

Sell orders are never blocked by these rules.

## Alerts

Findings are written to `risk_alerts`. Monitoring alerts carry a `day` and `subject` in `details`, and a
partial unique index on `(account_id, alert_type, details->>'subject', details->>'day')` makes each finding
insert at most once per trading day (`ON CONFLICT DO NOTHING`).

The background monitor (`startRiskMonitorJob`, every 60 seconds) evaluates accounts that hold positions or
have a daily-loss or drawdown limit set.

## Rules

Guardian limits are optional columns on `risk_rules`: `max_position_quantity`, `max_daily_loss`
(paise) and `max_drawdown_pct`. Omitting a field on `PUT /api/v1/risk/rules` keeps the saved value; sending
`null` clears it.

## Endpoints

- `GET /api/v1/risk/guardian`: full report for the authenticated user.
- `PUT /api/v1/risk/rules`: updates limits.
- `POST /api/v1/risk/preview`: pre-trade check, applying guardian context to buys.
