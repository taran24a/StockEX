import { describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { calculateChallengePerformance, refreshChallengeSnapshots } from "./challenge-snapshot.js";

describe("challenge performance scoring", () => {
  it("scores return against the largest observed peak-to-trough drawdown", () => {
    expect(calculateChallengePerformance(100_000_000n, 110_000_000n, 120_000_000n, 18.1818)).toEqual({
      returnPct: 10,
      maxDrawdownPct: 18.1818,
      riskAdjustedScore: 0.55,
      peakEquityPaise: 120_000_000n
    });
  });

  it("uses a one percent drawdown floor when equity has no drawdown", () => {
    expect(calculateChallengePerformance(100n, 105n, 105n, 0).riskAdjustedScore).toBe(5);
  });

  it("rejects a zero starting equity", () => {
    expect(() => calculateChallengePerformance(0n, 5n, 5n, 0)).toThrow(RangeError);
  });

  it("does not count reserved cash a second time in starting or sampled equity", async () => {
    const statements: string[] = [];
    const client = {
      query: async (sql: string) => {
        statements.push(sql);
        if (sql.includes("SELECT id, ends_at FROM trading_challenges") && sql.includes("status = 'scheduled'")) {
          return { rows: [{ id: "challenge-1", ends_at: new Date(Date.now() + 60_000) }] };
        }
        if (sql.includes("SELECT id, ends_at FROM trading_challenges WHERE status = 'active'")) {
          return { rows: [{ id: "challenge-1", ends_at: new Date(Date.now() + 60_000) }] };
        }
        return { rows: [] };
      }
    } as unknown as PoolClient;

    await refreshChallengeSnapshots(client);

    const baselineSql = statements.find((sql) => sql.includes("SET starting_equity_paise"));
    const snapshotSql = statements.find((sql) => sql.includes("INSERT INTO trading_challenge_equity_snapshots (entry_id, equity_paise)")
      && sql.includes("account.cash_balance + COALESCE(position_values.market_value, 0)"));
    expect(baselineSql).toContain("account.cash_balance + COALESCE(position_values.market_value, 0)");
    expect(baselineSql).not.toContain("account.reserved_balance");
    expect(snapshotSql).toContain("account.cash_balance + COALESCE(position_values.market_value, 0)");
    expect(snapshotSql).not.toContain("account.reserved_balance");
  });
});
