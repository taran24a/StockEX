import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import * as Minio from "minio";
import { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { loadEnvironment } from "./config/index.js";
import { evaluateAccountRisk } from "./services/risk-guardian-data.js";

// Database-backed risk guardian tests. Like the smoke test they only run when SMOKE_DATABASE_URL
// points at the dedicated tradewise_test database, and they trade a private instrument created per run.
const databaseUrl = process.env.SMOKE_DATABASE_URL;
const suite = databaseUrl === undefined ? describe.skip : describe;

if (databaseUrl !== undefined) {
  const target = new URL(databaseUrl);
  if (decodeURIComponent(target.pathname.slice(1)) !== "tradewise_test" ||
      !["localhost", "127.0.0.1", "postgres"].includes(target.hostname)) {
    throw new Error("Risk guardian integration tests only permit the dedicated tradewise_test database");
  }
}

interface Trader {
  id: string;
  token: string;
}

suite("risk guardian against PostgreSQL", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 10 });
  const environment = loadEnvironment({
    NODE_ENV: "test",
    DATABASE_URL: databaseUrl ?? "postgresql://postgres:postgres@localhost:5432/tradewise_test",
    JWT_SECRET: "risk-guardian-integration-secret-long-enough",
    CLIENT_ORIGIN: "http://localhost:5173",
    MOCK_FEED_URL: "http://localhost:4000"
  });
  const app = createApp({
    pool,
    environment,
    objectStorage: new Minio.Client({
      endPoint: environment.MINIO_ENDPOINT,
      port: environment.MINIO_PORT,
      useSSL: environment.MINIO_USE_SSL,
      accessKey: environment.MINIO_ACCESS_KEY,
      secretKey: environment.MINIO_SECRET_KEY
    })
  });
  const symbol = `ZR${randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
  const price = 10_000;
  const traders: string[] = [];
  let issuer: Trader | undefined;
  let testInstrumentCreated = false;

  // Traders are created the way registration does (user, wallet-synced account, opening deposit) to avoid
  // the registration rate limit; every order and risk call then goes through the real API.
  async function trader(): Promise<Trader> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const user = await client.query<{ id: string }>(
        "INSERT INTO users (email, display_name, password_hash) VALUES ($1, 'Risk Trader', 'not-a-login-hash') RETURNING id",
        [`risk-${randomUUID()}@tradewise.test`]
      );
      const id = user.rows[0]!.id;
      await client.query("INSERT INTO wallets (user_id, balance_paise) VALUES ($1, 100000000)", [id]);
      await client.query(
        `INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after)
         SELECT id, 'deposit', cash_balance, cash_balance FROM accounts WHERE user_id = $1`,
        [id]
      );
      await client.query("COMMIT");
      traders.push(id);
      return { id, token: jwt.sign({ role: "user" }, environment.JWT_SECRET, { subject: id, expiresIn: "1h" }) };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  const auth = (owner: Trader) => ({ Authorization: `Bearer ${owner.token}` });

  function place(owner: Trader, body: Record<string, unknown>) {
    return request(app).post("/api/v1/orders").set(auth(owner)).set("Idempotency-Key", randomUUID()).send({ symbol, ...body });
  }

  function setRules(owner: Trader, extra: Record<string, unknown>) {
    return request(app).put("/api/v1/risk/rules").set(auth(owner)).send({
      maxOrderNotionalPaise: 90_000_000,
      maxSingleStockConcentrationPct: 100,
      maxSectorConcentrationPct: 100,
      ...extra
    });
  }

  async function buyFromIssuer(owner: Trader, quantity: number): Promise<void> {
    const ask = await place(issuer!, { side: "sell", type: "limit", quantity, limitPricePaise: price });
    expect(ask.status).toBe(201);
    const buy = await place(owner, { side: "buy", type: "market", quantity });
    expect(buy.status).toBe(201);
    expect(buy.body.order).toMatchObject({ status: "filled", filledQuantity: quantity });
  }

  async function accountId(owner: Trader): Promise<string> {
    const result = await pool.query<{ id: string }>("SELECT id FROM accounts WHERE user_id = $1", [owner.id]);
    return result.rows[0]!.id;
  }

  beforeAll(async () => {
    const instrument = await pool.query(
      `INSERT INTO instruments (symbol, name, sector, tick_size, last_price, exchange, provider_symbol)
       VALUES ($1, 'Risk Test Instrument', 'Risk Testing', 1, $2, 'NSE', $1)`,
      [symbol, price]
    );
    testInstrumentCreated = instrument.rowCount === 1;
    if (!testInstrumentCreated) throw new Error("Risk test instrument fixture was not created");
    issuer = await trader();
    await setRules(issuer, {});
    await pool.query(
      `INSERT INTO positions (user_id, symbol, quantity, average_cost_paise, account_id, instrument_id, avg_cost)
       SELECT $1, $2::text, 100000, $3, account.id, instrument.id, $3
       FROM accounts AS account, instruments AS instrument
       WHERE account.user_id = $1 AND instrument.symbol = $2::text`,
      [issuer.id, symbol, price]
    );
  });

  afterAll(async () => {
    try {
      if (testInstrumentCreated && traders.length > 0) {
        await pool.query(
          `DELETE FROM positions
           WHERE instrument_id = (SELECT id FROM instruments WHERE symbol = $1)
             AND user_id = ANY($2::uuid[])`,
          [symbol, traders]
        );
      }
      if (traders.length > 0) {
        await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [traders]);
      }
      if (testInstrumentCreated) {
        await pool.query("DELETE FROM instruments WHERE symbol = $1", [symbol]);
      }
    } finally {
      await pool.end();
    }
  });

  it("reports guardian figures that match the account's persisted cash, holdings and reservations", async () => {
    const owner = await trader();
    expect((await setRules(owner, { maxPositionQuantity: 1_000 })).status).toBe(200);
    await buyFromIssuer(owner, 40);
    const resting = await place(owner, { side: "buy", type: "limit", quantity: 5, limitPricePaise: price - 2_000 });
    expect(resting.status).toBe(201);

    const response = await request(app).get("/api/v1/risk/guardian").set(auth(owner));
    expect(response.status).toBe(200);

    const truth = await pool.query<{ cash: string; reserved: string; quantity: string; last_price: string }>(
      `SELECT account.cash_balance AS cash, account.reserved_balance AS reserved, position.quantity, instrument.last_price
       FROM accounts AS account
       JOIN positions AS position ON position.account_id = account.id
       JOIN instruments AS instrument ON instrument.id = position.instrument_id
       WHERE account.user_id = $1 AND instrument.symbol = $2`,
      [owner.id, symbol]
    );
    const row = truth.rows[0]!;
    const holdingValue = Number(row.quantity) * Number(row.last_price);
    const equity = Number(row.cash) + holdingValue;
    expect(response.body).toMatchObject({
      cashPaise: Number(row.cash),
      reservedPaise: Number(row.reserved),
      buyingPowerPaise: Number(row.cash) - Number(row.reserved),
      investedPaise: holdingValue,
      equityPaise: equity
    });
    expect(Number(row.reserved)).toBeGreaterThan(0);
    expect(response.body.stocks).toEqual([expect.objectContaining({ symbol, quantity: 40, marketValuePaise: holdingValue })]);
    expect(response.body.positions).toEqual([
      expect.objectContaining({ symbol, quantity: 40, pendingBuyQuantity: 5, limit: 1_000, status: "ok" })
    ]);
    expect(response.body.diversification).toMatchObject({ holdingsCount: 1, hhi: 1, effectiveHoldings: 1, rating: "concentrated" });
    // Bought today, so the start-of-day equity is the opening deposit.
    expect(response.body.dailyLoss.startOfDayEquityPaise).toBe(100_000_000);
    expect(response.body.dailyLoss.pnlPaise).toBe(equity - 100_000_000);
  });

  it("enforces the position limit on order placement, counting open buy orders", async () => {
    const owner = await trader();
    expect((await setRules(owner, { maxPositionQuantity: 10 })).status).toBe(200);
    await buyFromIssuer(owner, 6);
    expect((await place(owner, { side: "buy", type: "limit", quantity: 3, limitPricePaise: price - 3_000 })).status).toBe(201);

    const over = await place(owner, { side: "buy", type: "limit", quantity: 2, limitPricePaise: price - 3_000 });
    expect(over.status).toBe(422);
    expect(over.body.error).toEqual({
      code: "RISK_REJECTED",
      message: `This trade would take ${symbol} to 11 shares including open buy orders, above your 10-share position limit`
    });
    const exact = await place(owner, { side: "buy", type: "limit", quantity: 1, limitPricePaise: price - 3_000 });
    expect(exact.status).toBe(201);
    const sell = await place(owner, { side: "sell", type: "limit", quantity: 6, limitPricePaise: price + 5_000 });
    expect(sell.status).toBe(201);

    const rejected = await pool.query<{ status: string; cancel_reason: string }>(
      "SELECT status, cancel_reason FROM orders WHERE user_id = $1 AND status = 'rejected'",
      [owner.id]
    );
    expect(rejected.rows).toEqual([{ status: "rejected", cancel_reason: over.body.error.message }]);
    const alert = await pool.query<{ alert_type: string }>(
      "SELECT alert_type FROM risk_alerts WHERE account_id = $1 AND order_id IS NOT NULL",
      [await accountId(owner)]
    );
    expect(alert.rows).toEqual([{ alert_type: "MAX_POSITION_QUANTITY" }]);
  });

  it("blocks new buys after the daily loss and drawdown limits are hit, still allows sells, and alerts once per day", async () => {
    const owner = await trader();
    await buyFromIssuer(owner, 1_000);
    // Equity is now 100,000,000 minus fees. A 20% price fall loses 2,000,000 paise of holding value.
    await pool.query("UPDATE instruments SET last_price = $2 WHERE symbol = $1", [symbol, price * 0.8]);
    try {
      expect((await setRules(owner, { maxDailyLossPaise: 1_500_000 })).status).toBe(200);
      const blocked = await place(owner, { side: "buy", type: "limit", quantity: 1, limitPricePaise: price - 3_000 });
      expect(blocked.status).toBe(422);
      // Loss = 1,000 shares × ₹20 price fall + ₹30 buy fee (0.03% of ₹1,00,000) = ₹20,030.00.
      expect(blocked.body.error).toEqual({
        code: "RISK_REJECTED",
        message: "Today's loss of ₹20030.00 has reached your ₹15000.00 daily loss limit; new buys are blocked until tomorrow"
      });

      const sell = await place(owner, { side: "sell", type: "limit", quantity: 10, limitPricePaise: price + 5_000 });
      expect(sell.status).toBe(201);

      expect((await setRules(owner, { maxDailyLossPaise: null, maxDrawdownPct: 1.5 })).status).toBe(200);
      const drawdownBlocked = await place(owner, { side: "buy", type: "limit", quantity: 1, limitPricePaise: price - 3_000 });
      expect(drawdownBlocked.status).toBe(422);
      expect(drawdownBlocked.body.error.message).toMatch(/below its peak, at or beyond your 1.5% drawdown limit/);

      const first = await request(app).get("/api/v1/risk/guardian").set(auth(owner));
      expect(first.status).toBe(200);
      expect(first.body.drawdown).toMatchObject({ peakEquityPaise: 100_000_000, limitPct: 1.5, status: "breach" });
      expect(first.body.drawdown.currentPct).toBeGreaterThan(1.9);
      expect(first.body.recommendations.map((item: { id: string }) => item.id)).toContain("drawdown");

      const id = await accountId(owner);
      const countMonitoringAlerts = async () => Number((await pool.query<{ count: string }>(
        "SELECT COUNT(*) AS count FROM risk_alerts WHERE account_id = $1 AND details ? 'day'",
        [id]
      )).rows[0]!.count);
      const afterFirst = await countMonitoringAlerts();
      expect(afterFirst).toBeGreaterThan(0);
      await request(app).get("/api/v1/risk/guardian").set(auth(owner));
      const again = await evaluateAccountRisk(pool, id, new Date(), { record: true });
      expect(again.newAlerts).toBe(0);
      expect(await countMonitoringAlerts()).toBe(afterFirst);
      const types = await pool.query<{ alert_type: string }>(
        "SELECT alert_type FROM risk_alerts WHERE account_id = $1 AND details ? 'day' ORDER BY alert_type",
        [id]
      );
      expect(types.rows.map((row) => row.alert_type)).toContain("DRAWDOWN_LIMIT_BREACH");
    } finally {
      await pool.query("UPDATE instruments SET last_price = $2 WHERE symbol = $1", [symbol, price]);
    }
  });

  it("keeps each user's guardian report private", async () => {
    const owner = await trader();
    const other = await trader();
    await buyFromIssuer(owner, 3);
    const report = await request(app).get("/api/v1/risk/guardian").set(auth(other));
    expect(report.status).toBe(200);
    expect(report.body.stocks).toEqual([]);
    expect(report.body.equityPaise).toBe(100_000_000);
    expect((await request(app).get("/api/v1/risk/guardian")).status).toBe(401);
  });
});
