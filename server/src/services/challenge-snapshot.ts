import type { Pool, PoolClient } from "pg";
import { withTransaction } from "../db/transaction.js";
import { databaseInteger } from "../db/values.js";
import { logger } from "../logger.js";

const botEmail = "liquidity-bot@tradewise.internal";

export interface ChallengePerformance {
  returnPct: number;
  maxDrawdownPct: number;
  riskAdjustedScore: number;
  peakEquityPaise: bigint;
}

function ratioPercent(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) return 0;
  return Number((numerator * 1_000_000n) / denominator) / 10_000;
}

export function calculateChallengePerformance(
  startingEquityPaise: bigint,
  currentEquityPaise: bigint,
  previousPeakPaise: bigint,
  previousMaxDrawdownPct: number
): ChallengePerformance {
  if (startingEquityPaise <= 0n || currentEquityPaise < 0n || previousPeakPaise < 0n) {
    throw new RangeError("Challenge equity values are outside the supported range");
  }
  const peakEquityPaise = currentEquityPaise > previousPeakPaise ? currentEquityPaise : previousPeakPaise;
  const returnPct = ratioPercent(currentEquityPaise - startingEquityPaise, startingEquityPaise);
  const drawdown = peakEquityPaise === 0n ? 0 : ratioPercent(peakEquityPaise - currentEquityPaise, peakEquityPaise);
  const maxDrawdownPct = Math.max(previousMaxDrawdownPct, Math.min(100, drawdown));
  const riskAdjustedScore = Math.round((returnPct / Math.max(maxDrawdownPct, 1)) * 10_000) / 10_000;
  return { returnPct, maxDrawdownPct, riskAdjustedScore, peakEquityPaise };
}

interface ScheduleRow { id: string; ends_at: Date; }
interface EquityRow { entry_id: string; equity_paise: string | number; }
interface EntryScoreRow {
  id: string;
  starting_equity_paise: string | number;
  peak_equity_paise: string | number;
  max_drawdown_pct: string | number;
}

async function recordEquitySnapshot(client: PoolClient, challengeId: string): Promise<void> {
  const inserted = await client.query<EquityRow>(
    `INSERT INTO trading_challenge_equity_snapshots (entry_id, equity_paise)
     SELECT entry.id, account.cash_balance + COALESCE(position_values.market_value, 0)
     FROM trading_challenge_entries AS entry
     JOIN trading_challenges AS challenge ON challenge.id = entry.challenge_id
     JOIN accounts AS account ON account.id = entry.account_id
     JOIN users ON users.id = account.user_id
     LEFT JOIN LATERAL (
       SELECT SUM(position.quantity * instrument.last_price) AS market_value
       FROM positions AS position
       JOIN instruments AS instrument ON instrument.id = position.instrument_id
       WHERE position.account_id = account.id
     ) AS position_values ON true
     WHERE challenge.id = $1 AND challenge.status = 'active' AND challenge.ends_at > now()
       AND entry.starting_equity_paise IS NOT NULL AND entry.disqualified_at IS NULL
       AND users.email <> $2
     RETURNING entry_id, equity_paise`,
    [challengeId, botEmail]
  );

  for (const snapshot of inserted.rows) {
    const entryResult = await client.query<EntryScoreRow>(
      `SELECT id, starting_equity_paise, peak_equity_paise, max_drawdown_pct
       FROM trading_challenge_entries WHERE id = $1 FOR UPDATE`,
      [snapshot.entry_id]
    );
    const entry = entryResult.rows[0];
    if (entry === undefined) continue;
    const current = BigInt(databaseInteger(snapshot.equity_paise, "challenge equity"));
    const score = calculateChallengePerformance(
      BigInt(databaseInteger(entry.starting_equity_paise, "challenge starting equity")),
      current,
      BigInt(databaseInteger(entry.peak_equity_paise, "challenge peak equity")),
      Number(entry.max_drawdown_pct)
    );
    await client.query(
      `UPDATE trading_challenge_entries
       SET current_equity_paise = $2, peak_equity_paise = $3, return_pct = $4,
           max_drawdown_pct = $5, risk_adjusted_score = $6
       WHERE id = $1 AND disqualified_at IS NULL`,
      [snapshot.entry_id, current.toString(), score.peakEquityPaise.toString(), score.returnPct,
        score.maxDrawdownPct, score.riskAdjustedScore]
    );
  }
}

export async function refreshChallengeSnapshots(client: PoolClient): Promise<void> {
  const starting = await client.query<ScheduleRow>(
    `SELECT id, ends_at FROM trading_challenges
     WHERE status = 'scheduled' AND starts_at <= now() AND ends_at > now()
     ORDER BY starts_at, id FOR UPDATE`
  );
  for (const challenge of starting.rows) {
    await client.query(
      `UPDATE trading_challenges SET status = 'active', activated_at = now()
       WHERE id = $1 AND status = 'scheduled'`,
      [challenge.id]
    );
    await client.query(
      `UPDATE trading_challenge_entries AS entry
       SET starting_equity_paise = account.cash_balance + COALESCE(position_values.market_value, 0),
           peak_equity_paise = account.cash_balance + COALESCE(position_values.market_value, 0),
           current_equity_paise = account.cash_balance + COALESCE(position_values.market_value, 0),
           return_pct = 0, max_drawdown_pct = 0, risk_adjusted_score = 0,
           disqualified_at = CASE WHEN account.cash_balance + COALESCE(position_values.market_value, 0) <= 0 THEN now() ELSE NULL END,
           disqualification_reason = CASE WHEN account.cash_balance + COALESCE(position_values.market_value, 0) <= 0
             THEN 'No positive equity at challenge start' ELSE NULL END
       FROM accounts AS account
       LEFT JOIN LATERAL (
         SELECT SUM(position.quantity * instrument.last_price) AS market_value
         FROM positions AS position
         JOIN instruments AS instrument ON instrument.id = position.instrument_id
         WHERE position.account_id = account.id
       ) AS position_values ON true
       WHERE entry.challenge_id = $1 AND entry.account_id = account.id
         AND entry.starting_equity_paise IS NULL AND entry.disqualified_at IS NULL`,
      [challenge.id]
    );
    await client.query(
      `INSERT INTO trading_challenge_equity_snapshots (entry_id, equity_paise)
       SELECT entry.id, entry.starting_equity_paise
       FROM trading_challenge_entries AS entry
       WHERE entry.challenge_id = $1 AND entry.starting_equity_paise > 0 AND entry.disqualified_at IS NULL`,
      [challenge.id]
    );
  }

  const active = await client.query<ScheduleRow>(
    `SELECT id, ends_at FROM trading_challenges WHERE status = 'active' ORDER BY ends_at, id FOR UPDATE`
  );
  for (const challenge of active.rows) {
    await client.query(
      `UPDATE trading_challenge_entries AS entry
       SET disqualified_at = now(), disqualification_reason = 'Virtual account reset during the challenge'
       FROM accounts AS account, trading_challenges AS challenge
       WHERE entry.challenge_id = $1 AND entry.account_id = account.id
         AND challenge.id = entry.challenge_id AND entry.disqualified_at IS NULL
         AND account.last_virtual_reset_at > challenge.activated_at`,
      [challenge.id]
    );
    await recordEquitySnapshot(client, challenge.id);
    if (challenge.ends_at <= new Date()) {
      await client.query(
        `UPDATE trading_challenge_entries AS entry
         SET ending_equity_paise = entry.current_equity_paise
         WHERE entry.challenge_id = $1 AND entry.disqualified_at IS NULL`,
        [challenge.id]
      );
      await client.query(
        `UPDATE trading_challenges SET status = 'completed', completed_at = now()
         WHERE id = $1 AND status = 'active'`,
        [challenge.id]
      );
    }
  }
  await client.query(
    `UPDATE trading_challenges SET status = 'completed', completed_at = now()
     WHERE status = 'scheduled' AND ends_at <= now()`
  );
}

export function startChallengeSnapshotJob(pool: Pool, intervalMs = 60_000): () => void {
  let stopped = false;
  let running = false;
  const refresh = async (): Promise<void> => {
    if (stopped || running) return;
    running = true;
    try {
      await withTransaction(pool, refreshChallengeSnapshots);
    } catch (error) {
      logger.error({ err: error }, "Trading challenge snapshot refresh failed");
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void refresh(), intervalMs);
  void refresh();
  return () => { stopped = true; clearInterval(timer); };
}
