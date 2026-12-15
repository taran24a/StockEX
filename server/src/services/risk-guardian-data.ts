// Database loaders for the risk guardian. All values come from persisted rows: cash and reservations from
// `accounts`, holdings from `positions` valued at `instruments.last_price`, open buy quantities from `orders`,
// and equity history from ledger `equity_after` snapshots plus the league job's periodic equity snapshots.
import type { Pool, PoolClient } from "pg";
import { databaseInteger } from "../db/values.js";
import { logger } from "../logger.js";
import { NotFoundError } from "./errors.js";
import { DEFAULT_PRE_TRADE_RISK_RULES } from "./pre-trade-risk.js";
import { calculateRiskGuardian, guardianRulesFromRow, tradingDay } from "./risk-guardian.js";
import type { EquityHistory, GuardianHolding, RiskFinding, RiskGuardianReport } from "./risk-guardian.js";

type Queryable = Pick<Pool | PoolClient, "query">;

export async function loadGuardianHoldings(db: Queryable, accountId: string): Promise<GuardianHolding[]> {
  const result = await db.query<{ symbol: string; sector: string; quantity: string | number; last_price: string | number }>(
    `SELECT instrument.symbol, instrument.sector, position.quantity, instrument.last_price
     FROM positions AS position
     JOIN instruments AS instrument ON instrument.id = position.instrument_id
     WHERE position.account_id = $1 AND position.quantity > 0
     ORDER BY instrument.symbol`,
    [accountId]
  );
  return result.rows.map((row) => {
    const quantity = databaseInteger(row.quantity, "position quantity");
    const pricePaise = databaseInteger(row.last_price, "instrument last price");
    const marketValue = BigInt(quantity) * BigInt(pricePaise);
    if (marketValue > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError("Holding market value exceeds the supported integer range");
    }
    return { symbol: row.symbol, sector: row.sector, quantity, pricePaise, marketValuePaise: Number(marketValue) };
  });
}

export async function loadOpenBuyQuantities(db: Queryable, accountId: string, symbol?: string): Promise<Record<string, number>> {
  const result = await db.query<{ symbol: string; remaining: string | number }>(
    `SELECT symbol, SUM(quantity - filled_quantity) AS remaining
     FROM orders
     WHERE account_id = $1 AND side = 'buy' AND status IN ('open', 'partially_filled')
       AND ($2::text IS NULL OR symbol = $2::text)
     GROUP BY symbol`,
    [accountId, symbol ?? null]
  );
  return Object.fromEntries(result.rows.map((row) => [row.symbol, databaseInteger(row.remaining, "open buy quantity")]));
}

// Equity points since the last virtual reset. Ledger rows only count where they carry a full equity figure
// (trade rows record equity_after; deposits and resets happen with no holdings, so their cash balance is the
// equity). Reserve/release rows written without equity_after are excluded because their balance is cash only.
export async function loadEquityHistory(db: Queryable, accountId: string, now: Date): Promise<EquityHistory> {
  const result = await db.query<{
    before_day: string | number | null;
    first_today: string | number | null;
    peak: string | number | null;
    max_drawdown_bp: string | number | null;
  }>(
    `WITH reset AS (
       SELECT MAX(created_at) AS at FROM ledger_entries
       WHERE account_id = $1 AND entry_type = 'virtual_reset'
     ),
     points AS (
       SELECT entry.created_at AS at, COALESCE(entry.equity_after, entry.balance_after) AS equity
       FROM ledger_entries AS entry, reset
       WHERE entry.account_id = $1
         AND (entry.equity_after IS NOT NULL OR entry.entry_type IN ('deposit', 'virtual_reset'))
         AND (reset.at IS NULL OR entry.created_at >= reset.at)
       UNION ALL
       SELECT snapshot.observed_at, snapshot.equity_paise
       FROM league_equity_snapshots AS snapshot, reset
       WHERE snapshot.account_id = $1 AND (reset.at IS NULL OR snapshot.observed_at >= reset.at)
     ),
     bounded AS (SELECT * FROM points WHERE at <= $2::timestamptz),
     running AS (
       SELECT equity, MAX(equity) OVER (ORDER BY at ROWS UNBOUNDED PRECEDING) AS peak FROM bounded
     ),
     day_start AS (
       SELECT (date_trunc('day', $2::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AS at
     )
     SELECT
       (SELECT equity FROM bounded, day_start WHERE bounded.at < day_start.at ORDER BY bounded.at DESC LIMIT 1) AS before_day,
       (SELECT equity FROM bounded, day_start WHERE bounded.at >= day_start.at ORDER BY bounded.at ASC LIMIT 1) AS first_today,
       (SELECT MAX(peak) FROM running) AS peak,
       (SELECT MAX(CASE WHEN peak > 0 THEN round((peak - equity) * 10000 / peak) END) FROM running) AS max_drawdown_bp`,
    [accountId, now.toISOString()]
  );
  const row = result.rows[0];
  const optional = (value: string | number | null | undefined, description: string) =>
    value === null || value === undefined ? null : databaseInteger(value, description);
  return {
    startOfDayEquityPaise: optional(row?.before_day, "start-of-day equity") ?? optional(row?.first_today, "first equity today"),
    peakEquityPaise: optional(row?.peak, "peak equity"),
    historicalMaxDrawdownPct: (optional(row?.max_drawdown_bp, "maximum drawdown") ?? 0) / 100
  };
}

// Records each finding once per account, alert type, subject and trading day. Returns how many were new.
export async function recordRiskFindings(
  db: Queryable,
  accountId: string,
  ruleId: string | null,
  findings: RiskFinding[]
): Promise<number> {
  let inserted = 0;
  for (const finding of findings) {
    const result = await db.query(
      `INSERT INTO risk_alerts (account_id, rule_id, alert_type, severity, message, details)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (account_id, alert_type, (details->>'subject'), (details->>'day')) WHERE details ? 'day'
       DO NOTHING`,
      [accountId, ruleId, finding.alertType, finding.severity, finding.message, JSON.stringify(finding.details)]
    );
    inserted += result.rowCount ?? 0;
  }
  return inserted;
}

export interface RiskRulesRecord {
  id: string;
  account_id: string;
  max_order_notional: string | number;
  max_concentration_pct: string | number;
  max_sector_concentration_pct: string | number;
  max_position_quantity: string | number | null;
  max_daily_loss: string | number | null;
  max_drawdown_pct: string | number | null;
  created_at: Date;
  updated_at: Date;
}

export const RISK_RULE_COLUMNS = `id, account_id, max_order_notional, max_concentration_pct,
  max_sector_concentration_pct, max_position_quantity, max_daily_loss, max_drawdown_pct, created_at, updated_at`;

export async function ensureRiskRules(db: Queryable, accountId: string): Promise<RiskRulesRecord> {
  const result = await db.query<RiskRulesRecord>(
    `INSERT INTO risk_rules
       (account_id, max_order_notional, max_concentration_pct, max_sector_concentration_pct)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (account_id) DO UPDATE SET account_id = EXCLUDED.account_id
     RETURNING ${RISK_RULE_COLUMNS}`,
    [
      accountId,
      DEFAULT_PRE_TRADE_RISK_RULES.maxOrderNotionalPaise,
      DEFAULT_PRE_TRADE_RISK_RULES.maxSingleStockConcentrationPct,
      DEFAULT_PRE_TRADE_RISK_RULES.maxSectorConcentrationPct
    ]
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new Error("Risk rules could not be loaded");
  }
  return row;
}

// Loads everything the guardian needs for one account and runs the calculation. With `record`, findings
// are written to risk_alerts (once per type, subject and trading day).
export async function evaluateAccountRisk(
  db: Queryable,
  accountId: string,
  now: Date,
  options: { record: boolean }
): Promise<{ report: RiskGuardianReport; rules: RiskRulesRecord; day: string; newAlerts: number }> {
  const [accountResult, rules, holdings, openBuys, history] = await Promise.all([
    db.query<{ cash_balance: string | number; reserved_balance: string | number }>(
      "SELECT cash_balance, reserved_balance FROM accounts WHERE id = $1",
      [accountId]
    ),
    ensureRiskRules(db, accountId),
    loadGuardianHoldings(db, accountId),
    loadOpenBuyQuantities(db, accountId),
    loadEquityHistory(db, accountId, now)
  ]);
  const account = accountResult.rows[0];
  if (account === undefined) {
    throw new NotFoundError("Trading account was not found");
  }
  const day = tradingDay(now);
  const report = calculateRiskGuardian({
    cashPaise: databaseInteger(account.cash_balance, "cash balance"),
    reservedPaise: databaseInteger(account.reserved_balance, "reserved balance"),
    holdings,
    openBuyQuantityBySymbol: openBuys,
    history,
    rules: guardianRulesFromRow(rules, databaseInteger),
    day
  });
  const newAlerts = options.record ? await recordRiskFindings(db, accountId, rules.id, report.findings) : 0;
  return { report, rules, day, newAlerts };
}

// Periodic monitor: evaluates every account that holds positions or has a loss or drawdown limit set, so
// alerts are raised even when the user is not looking at the Risk page.
export async function monitorAllAccounts(pool: Pool, now = new Date()): Promise<number> {
  const accounts = await pool.query<{ id: string }>(
    `SELECT DISTINCT account.id
     FROM accounts AS account
     JOIN users ON users.id = account.user_id
     LEFT JOIN risk_rules AS rules ON rules.account_id = account.id
     WHERE users.email <> 'liquidity-bot@tradewise.internal'
       AND (EXISTS (SELECT 1 FROM positions WHERE positions.account_id = account.id AND positions.quantity > 0)
            OR rules.max_daily_loss IS NOT NULL OR rules.max_drawdown_pct IS NOT NULL)`
  );
  let total = 0;
  for (const { id } of accounts.rows) {
    total += (await evaluateAccountRisk(pool, id, now, { record: true })).newAlerts;
  }
  return total;
}

export function startRiskMonitorJob(pool: Pool, intervalMs = 60_000): () => void {
  let stopped = false;
  let running = false;
  const run = async (): Promise<void> => {
    if (stopped || running) return;
    running = true;
    try {
      const created = await monitorAllAccounts(pool);
      if (created > 0) logger.info({ created }, "Risk monitor recorded new alerts");
    } catch (error) {
      logger.error({ err: error }, "Risk monitor run failed");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void run(), intervalMs);
  void run();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

// Daily loss, drawdown and position figures used by the pre-trade check for one symbol.
export async function loadGuardianContext(
  db: Queryable,
  accountId: string,
  symbol: string,
  equityPaise: number,
  now = new Date()
): Promise<{ heldQuantity: number; pendingBuyQuantity: number; dailyLossPaise: number; drawdownPct: number }> {
  const [positionResult, openBuys, history] = await Promise.all([
    db.query<{ quantity: string | number }>(
      `SELECT position.quantity FROM positions AS position
       JOIN instruments AS instrument ON instrument.id = position.instrument_id
       WHERE position.account_id = $1 AND instrument.symbol = $2`,
      [accountId, symbol]
    ),
    loadOpenBuyQuantities(db, accountId, symbol),
    loadEquityHistory(db, accountId, now)
  ]);
  const report = calculateRiskGuardian({
    cashPaise: equityPaise,
    reservedPaise: 0,
    holdings: [],
    openBuyQuantityBySymbol: {},
    history,
    rules: {
      maxOrderNotionalPaise: 1,
      maxSingleStockConcentrationPct: 100,
      maxSectorConcentrationPct: 100,
      maxPositionQuantity: null,
      maxDailyLossPaise: null,
      maxDrawdownPct: null
    },
    day: tradingDay(now)
  });
  return {
    heldQuantity: databaseInteger(positionResult.rows[0]?.quantity ?? 0, "position quantity"),
    pendingBuyQuantity: openBuys[symbol] ?? 0,
    dailyLossPaise: report.dailyLoss.lossPaise,
    drawdownPct: report.drawdown.currentPct
  };
}
