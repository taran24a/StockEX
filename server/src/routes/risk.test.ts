import express from "express";
import jwt from "jsonwebtoken";
import type { Pool } from "pg";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { errorHandler } from "../middleware/error-handler.js";
import { createRiskRouter } from "./risk.js";

const secret = "test-secret-long-enough-for-the-risk-suite";
const userId = "4b8fbe96-52f4-45b9-a373-195af22bcf22";
const accountId = "ac8fbe96-52f4-45b9-a373-195af22bcf22";
const alertId = "bc8fbe96-52f4-45b9-a373-195af22bcf22";

function riskApp(query: ReturnType<typeof vi.fn>) {
  const app = express();
  app.use(express.json());
  app.use("/api/v1/risk", createRiskRouter({ query } as unknown as Pool, secret));
  app.use(errorHandler);
  return app;
}

function authorization() {
  const token = jwt.sign({ role: "user" }, secret, { subject: userId, expiresIn: "1h" });
  return { Authorization: `Bearer ${token}` };
}

function rulesRow() {
  return {
    id: alertId,
    account_id: accountId,
    max_order_notional: "1000000",
    max_concentration_pct: "45",
    max_sector_concentration_pct: "45",
    created_at: new Date("2026-10-25T10:00:00.000Z"),
    updated_at: new Date("2026-10-25T10:00:00.000Z")
  };
}

describe("risk routes", () => {
  it("previews projected stock and sector concentration without placing an order", async () => {
    const query = vi.fn((sql: string) => {
      if (sql.includes("SELECT id FROM accounts")) return Promise.resolve({ rows: [{ id: accountId }] });
      if (sql.includes("INSERT INTO risk_rules")) return Promise.resolve({ rows: [rulesRow()] });
      if (sql.includes("SELECT symbol, sector, last_price")) {
        return Promise.resolve({ rows: [{ symbol: "ALFA", sector: "Technology", last_price: "1000" }] });
      }
      if (sql.includes("SELECT cash_balance FROM accounts")) return Promise.resolve({ rows: [{ cash_balance: "80000" }] });
      if (sql.includes("FROM positions AS position")) {
        return Promise.resolve({ rows: [{ symbol: "ALFA", sector: "Technology", market_value: "20000" }] });
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const response = await request(riskApp(query))
      .post("/api/v1/risk/preview")
      .set(authorization())
      .send({ symbol: "ALFA", side: "buy", quantity: 50 });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      symbol: "ALFA",
      sector: "Technology",
      side: "buy",
      quantity: 50,
      pricePaise: 1000,
      orderNotionalPaise: 50000,
      totalEquityPaise: 100000,
      currentStockPct: 20,
      projectedStockPct: 70,
      currentSectorPct: 20,
      projectedSectorPct: 70,
      rejection: "This trade would raise ALFA from 20% to 70%, exceeding your 45% limit"
    });
    expect(query.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO orders"))).toBe(false);
  });

  it("rejects invalid preview input before querying account data", async () => {
    const query = vi.fn();
    const response = await request(riskApp(query))
      .post("/api/v1/risk/preview")
      .set(authorization())
      .send({ symbol: "alfa", side: "buy", quantity: 0 });

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(query).not.toHaveBeenCalled();
  });

  it("updates read state only for an alert belonging to the signed-in account", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: accountId }] })
      .mockResolvedValueOnce({
        rows: [{
          id: alertId,
          account_id: accountId,
          rule_id: null,
          order_id: null,
          alert_type: "CONCENTRATION_WARNING",
          severity: "warning",
          message: "Exposure is near the configured limit",
          details: {},
          acknowledged_at: new Date("2026-10-25T11:00:00.000Z"),
          created_at: new Date("2026-10-25T10:00:00.000Z")
        }]
      });

    const response = await request(riskApp(query))
      .patch(`/api/v1/risk/alerts/${alertId}`)
      .set(authorization())
      .send({ acknowledged: true });

    expect(response.status).toBe(200);
    expect(response.body.acknowledgedAt).toBe("2026-10-25T11:00:00.000Z");
    expect(query.mock.calls[1]?.[1]).toEqual([alertId, accountId, true]);
  });

  function guardianRulesRow(overrides: Record<string, unknown> = {}) {
    return {
      ...rulesRow(),
      max_position_quantity: null,
      max_daily_loss: null,
      max_drawdown_pct: null,
      ...overrides
    };
  }

  it("returns the guardian report from persisted rows and records findings once per day", async () => {
    const query = vi.fn((sql: string) => {
      if (sql.includes("SELECT id FROM accounts")) return Promise.resolve({ rows: [{ id: accountId }] });
      if (sql.includes("SELECT cash_balance, reserved_balance FROM accounts")) {
        return Promise.resolve({ rows: [{ cash_balance: "40000", reserved_balance: "5000" }] });
      }
      if (sql.includes("INSERT INTO risk_rules")) return Promise.resolve({ rows: [guardianRulesRow({ max_daily_loss: "10000" })] });
      if (sql.includes("position.quantity > 0")) {
        return Promise.resolve({ rows: [
          { symbol: "ALFA", sector: "Technology", quantity: "50", last_price: "1000" },
          { symbol: "BETA", sector: "Energy", quantity: "10", last_price: "1000" }
        ] });
      }
      if (sql.includes("side = 'buy'")) return Promise.resolve({ rows: [{ symbol: "ALFA", remaining: "5" }] });
      if (sql.includes("WITH reset AS")) {
        return Promise.resolve({ rows: [{ before_day: "108000", first_today: null, peak: "120000", max_drawdown_bp: "1000" }] });
      }
      if (sql.includes("INSERT INTO risk_alerts")) return Promise.resolve({ rows: [], rowCount: 1 });
      throw new Error(`Unexpected query: ${sql}`);
    });

    const response = await request(riskApp(query)).get("/api/v1/risk/guardian").set(authorization());

    expect(response.status).toBe(200);
    // Equity = 40,000 cash + 50,000 ALFA + 10,000 BETA = 100,000.
    expect(response.body).toMatchObject({
      equityPaise: 100_000,
      buyingPowerPaise: 35_000,
      investedPct: 60,
      dailyLoss: { startOfDayEquityPaise: 108_000, pnlPaise: -8_000, lossPaise: 8_000, limitPaise: 10_000, status: "warning" },
      drawdown: { peakEquityPaise: 120_000, currentPct: 16.67, maxPct: 16.67, limitPct: null, status: "not_set" },
      rules: { maxDailyLossPaise: 10_000, maxPositionQuantity: null }
    });
    expect(response.body.stocks[0]).toMatchObject({ symbol: "ALFA", concentrationPct: 50, status: "breach" });
    expect(response.body.findings).toBeUndefined();
    const alertTypes = query.mock.calls
      .filter(([sql]) => String(sql).includes("INSERT INTO risk_alerts"))
      .map((call) => (call as unknown[] as [string, unknown[]])[1][2]);
    // Technology (ALFA only) is 50% against a 45% sector limit, so it is a breach too.
    expect(alertTypes).toEqual(["STOCK_CONCENTRATION_BREACH", "SECTOR_CONCENTRATION_BREACH", "DAILY_LOSS_LIMIT_WARNING"]);
    const alertSql = String(query.mock.calls.find(([sql]) => String(sql).includes("INSERT INTO risk_alerts"))?.[0]);
    expect(alertSql).toContain("ON CONFLICT");
    expect(alertSql).toContain("DO NOTHING");
  });

  it("requires authentication for the guardian report", async () => {
    const query = vi.fn();
    const response = await request(riskApp(query)).get("/api/v1/risk/guardian");
    expect(response.status).toBe(401);
    expect(query).not.toHaveBeenCalled();
  });

  it("saves guardian limits, keeping omitted ones and clearing null ones", async () => {
    const query = vi.fn((sql: string, params?: unknown[]) => {
      if (sql.includes("SELECT id FROM accounts")) return Promise.resolve({ rows: [{ id: accountId }] });
      if (sql.includes("INSERT INTO risk_rules")) {
        return Promise.resolve({ rows: [guardianRulesRow({ max_daily_loss: params?.[5] ?? "7000", max_drawdown_pct: params?.[6] })] });
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const response = await request(riskApp(query)).put("/api/v1/risk/rules").set(authorization()).send({
      maxOrderNotionalPaise: 1_000_000,
      maxSingleStockConcentrationPct: 45,
      maxSectorConcentrationPct: 45,
      maxDrawdownPct: null
    });

    expect(response.status).toBe(200);
    const params = query.mock.calls[1]?.[1] as unknown[];
    // [5..7] values, [8..10] "was this field sent" flags: position omitted, daily loss omitted, drawdown sent as null.
    expect(params.slice(4)).toEqual([null, null, null, false, false, true]);
    expect(response.body).toMatchObject({ maxDailyLossPaise: 7_000, maxDrawdownPct: null, maxPositionQuantity: null });
  });

  it("rejects invalid guardian limits", async () => {
    const query = vi.fn();
    const response = await request(riskApp(query)).put("/api/v1/risk/rules").set(authorization()).send({
      maxOrderNotionalPaise: 1_000_000,
      maxSingleStockConcentrationPct: 45,
      maxSectorConcentrationPct: 45,
      maxDrawdownPct: 150,
      maxPositionQuantity: 0
    });
    expect(response.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("explains a position-limit rejection in the preview using open buy orders", async () => {
    const query = vi.fn((sql: string) => {
      if (sql.includes("SELECT id FROM accounts")) return Promise.resolve({ rows: [{ id: accountId }] });
      if (sql.includes("INSERT INTO risk_rules")) return Promise.resolve({ rows: [guardianRulesRow({ max_position_quantity: "100", max_concentration_pct: "100", max_sector_concentration_pct: "100" })] });
      if (sql.includes("SELECT symbol, sector, last_price")) {
        return Promise.resolve({ rows: [{ symbol: "ALFA", sector: "Technology", last_price: "10" }] });
      }
      if (sql.includes("SELECT cash_balance FROM accounts")) return Promise.resolve({ rows: [{ cash_balance: "1000000" }] });
      if (sql.includes("GROUP BY instrument.symbol, instrument.sector")) {
        return Promise.resolve({ rows: [{ symbol: "ALFA", sector: "Technology", market_value: "800" }] });
      }
      if (sql.includes("SELECT position.quantity FROM positions")) return Promise.resolve({ rows: [{ quantity: "80" }] });
      if (sql.includes("side = 'buy'")) return Promise.resolve({ rows: [{ symbol: "ALFA", remaining: "15" }] });
      if (sql.includes("WITH reset AS")) return Promise.resolve({ rows: [{ before_day: null, first_today: null, peak: null, max_drawdown_bp: null }] });
      throw new Error(`Unexpected query: ${sql}`);
    });

    const response = await request(riskApp(query)).post("/api/v1/risk/preview").set(authorization())
      .send({ symbol: "ALFA", side: "buy", quantity: 6 });

    expect(response.status).toBe(200);
    expect(response.body.rejection).toBe(
      "This trade would take ALFA to 101 shares including open buy orders, above your 100-share position limit"
    );
  });
});
