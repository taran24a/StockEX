import { randomUUID } from "node:crypto";
import jwt from "jsonwebtoken";
import * as Minio from "minio";
import { Pool } from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.js";
import { loadEnvironment } from "./config/index.js";

// Database-backed matching-engine integration tests. Like the smoke test, they only run when
// SMOKE_DATABASE_URL points at the dedicated tradewise_test database. They trade a private
// instrument created for this run, so the market maker and other data never interfere.
const databaseUrl = process.env.SMOKE_DATABASE_URL;
const suite = databaseUrl === undefined ? describe.skip : describe;

if (databaseUrl !== undefined) {
  const target = new URL(databaseUrl);
  if (decodeURIComponent(target.pathname.slice(1)) !== "tradewise_test" ||
      !["localhost", "127.0.0.1", "postgres"].includes(target.hostname)) {
    throw new Error("Engine integration tests only permit the dedicated tradewise_test database");
  }
}

interface Trader {
  id: string;
  token: string;
}

suite("matching engine against PostgreSQL", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 20 });
  const environment = loadEnvironment({
    NODE_ENV: "test",
    DATABASE_URL: databaseUrl ?? "postgresql://postgres:postgres@localhost:5432/tradewise_test",
    JWT_SECRET: "engine-integration-jwt-secret-long-enough",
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
  const symbol = `ZT${randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
  const price = 10_000;
  const traders: string[] = [];
  let testInstrumentCreated = false;

  // Traders are created directly in the database the same way registration does (user, wallet-synced
  // account, opening deposit in the ledger) and signed with the test JWT secret. Registering through the
  // HTTP endpoint would hit its per-IP rate limit (20 per 15 minutes) long before these tests finish.
  // Orders, cancellations and verification all go through the real API.
  async function trader(cashPaise = 100_000_000): Promise<Trader> {
    const email = `engine-${randomUUID()}@tradewise.test`;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const user = await client.query<{ id: string }>(
        "INSERT INTO users (email, display_name, password_hash) VALUES ($1, 'Engine Trader', 'not-a-login-hash') RETURNING id",
        [email]
      );
      const id = user.rows[0]!.id;
      await client.query("INSERT INTO wallets (user_id, balance_paise) VALUES ($1, $2)", [id, cashPaise]);
      await client.query(
        `INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after)
         SELECT id, 'deposit', cash_balance, cash_balance FROM accounts WHERE user_id = $1`,
        [id]
      );
      await client.query(
        `INSERT INTO risk_rules (account_id, max_order_notional, max_concentration_pct, max_sector_concentration_pct)
         SELECT id, 90000000, 100, 100 FROM accounts WHERE user_id = $1`,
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

  let issuer: Trader | undefined;

  // Gives a trader shares through real trades: a dedicated issuer, whose inventory was created once
  // before any trading, rests a sell at the reference price and the trader buys it with a market order.
  // Every share then exists as a fill and ledger entry, so portfolio verification stays meaningful.
  async function giveShares(owner: Trader, quantity: number): Promise<void> {
    const ask = await place(issuer!, { side: "sell", type: "limit", quantity, limitPricePaise: price });
    expect(ask.status).toBe(201);
    const buy = await place(owner, { side: "buy", type: "market", quantity });
    expect(buy.status).toBe(201);
    expect(buy.body.order).toMatchObject({ status: "filled", filledQuantity: quantity });
    expect(buy.body.fills.map((fill: { makerOrderId: string }) => fill.makerOrderId)).toEqual([ask.body.order.id]);
  }

  function place(owner: Trader, body: Record<string, unknown>, key = randomUUID()) {
    return request(app).post("/api/v1/orders")
      .set("Authorization", `Bearer ${owner.token}`)
      .set("Idempotency-Key", key)
      .send({ symbol, ...body });
  }

  async function account(owner: Trader) {
    const result = await pool.query<{ cash: string; reserved: string }>(
      "SELECT cash_balance AS cash, reserved_balance AS reserved FROM accounts WHERE user_id = $1",
      [owner.id]
    );
    return { cash: Number(result.rows[0]!.cash), reserved: Number(result.rows[0]!.reserved) };
  }

  async function shares(owner: Trader): Promise<number> {
    const result = await pool.query<{ quantity: string }>(
      "SELECT quantity FROM positions WHERE user_id = $1 AND symbol = $2",
      [owner.id, symbol]
    );
    return Number(result.rows[0]?.quantity ?? 0);
  }

  async function verify(owner: Trader): Promise<void> {
    const verification = await request(app).get("/api/v1/portfolio/verify")
      .set("Authorization", `Bearer ${owner.token}`);
    expect(verification.status).toBe(200);
    expect(verification.body).toEqual({ match: true, differences: [] });
  }

  beforeAll(async () => {
    const instrument = await pool.query(
      `INSERT INTO instruments (symbol, name, sector, tick_size, last_price, exchange, provider_symbol)
       VALUES ($1, 'Engine Test Instrument', 'Testing', 1, $2, 'NSE', $1)
       RETURNING symbol`,
      [symbol, price]
    );
    testInstrumentCreated = instrument.rowCount === 1;
    if (!testInstrumentCreated) throw new Error("Test instrument fixture was not created");
    // The issuer is the only account whose holding is created outside trading (like the market maker's
    // inventory). It is excluded from ledger verification for that reason; every other trader is verified.
    issuer = await trader();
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
        // Domain events have no foreign key to orders, so remove only events belonging to this run's
        // freshly created traders before their cascaded order rows are deleted.
        await pool.query(
          `DELETE FROM domain_events AS event
           USING orders AS order_row
           WHERE event.aggregate_type = 'order' AND event.aggregate_id = order_row.id
             AND order_row.user_id = ANY($1::uuid[])`,
          [traders]
        );
        await pool.query("DELETE FROM users WHERE id = ANY($1::uuid[])", [traders]);
      }
      if (testInstrumentCreated) {
        await pool.query("DELETE FROM instruments WHERE symbol = $1", [symbol]);
      }
    } finally {
      await pool.end();
    }
  });

  it("fills by best price then arrival time and records maker prices", async () => {
    const sellerA = await trader();
    const sellerB = await trader();
    const sellerC = await trader();
    const buyer = await trader();
    for (const seller of [sellerA, sellerB, sellerC]) await giveShares(seller, 10);

    const first = await place(sellerA, { side: "sell", type: "limit", quantity: 5, limitPricePaise: price + 20 });
    const second = await place(sellerB, { side: "sell", type: "limit", quantity: 5, limitPricePaise: price + 20 });
    const best = await place(sellerC, { side: "sell", type: "limit", quantity: 5, limitPricePaise: price + 10 });
    for (const response of [first, second, best]) expect(response.status).toBe(201);

    const taker = await place(buyer, { side: "buy", type: "limit", quantity: 12, limitPricePaise: price + 30 });
    expect(taker.status).toBe(201);
    expect(taker.body.fills.map((fill: { makerOrderId: string; pricePaise: number; quantity: number }) =>
      [fill.makerOrderId, fill.pricePaise, fill.quantity])).toEqual([
      [best.body.order.id, price + 10, 5],
      [first.body.order.id, price + 20, 5],
      [second.body.order.id, price + 20, 2]
    ]);
    expect(taker.body.order).toMatchObject({ status: "filled", filledQuantity: 12 });
    const makers = await pool.query<{ id: string; status: string; filled_quantity: string }>(
      "SELECT id, status, filled_quantity FROM orders WHERE id = ANY($1::uuid[]) ORDER BY created_at",
      [[first.body.order.id, second.body.order.id, best.body.order.id]]
    );
    expect(Object.fromEntries(makers.rows.map((row) => [row.id, [row.status, Number(row.filled_quantity)]]))).toEqual({
      [first.body.order.id]: ["filled", 5],
      [second.body.order.id]: ["partially_filled", 2],
      [best.body.order.id]: ["filled", 5]
    });
    const eventCounts = await pool.query<{ aggregate_id: string; event_type: string; total: number }>(
      `SELECT aggregate_id, event_type, COUNT(*)::int AS total
       FROM domain_events
       WHERE aggregate_id = ANY($1::uuid[])
         AND event_type IN ('ORDER_FILLED', 'ORDER_PARTIALLY_FILLED', 'ORDER_FILL_DETAIL')
       GROUP BY aggregate_id, event_type`,
      [[taker.body.order.id, first.body.order.id, second.body.order.id, best.body.order.id]]
    );
    const eventCountMap = new Map(eventCounts.rows.map((row) => [`${row.aggregate_id}:${row.event_type}`, row.total]));
    expect(eventCountMap.get(`${taker.body.order.id}:ORDER_FILLED`)).toBe(1);
    expect(eventCountMap.get(`${taker.body.order.id}:ORDER_FILL_DETAIL`)).toBe(3);
    for (const maker of [first, second, best]) {
      const stateEvent = maker.body.order.id === second.body.order.id
        ? "ORDER_PARTIALLY_FILLED"
        : "ORDER_FILLED";
      expect(eventCountMap.get(`${maker.body.order.id}:${stateEvent}`)).toBe(1);
      expect(eventCountMap.get(`${maker.body.order.id}:ORDER_FILL_DETAIL`)).toBe(1);
    }
    expect(await shares(buyer)).toBe(12);
    for (const owner of [sellerA, sellerB, sellerC, buyer]) await verify(owner);

    const cleanup = await request(app).post(`/api/v1/orders/${second.body.order.id}/cancel`)
      .set("Authorization", `Bearer ${sellerB.token}`);
    expect(cleanup.status).toBe(200);
  });

  it("cancels the unfilled part of a market order and never trades through a limit", async () => {
    const seller = await trader();
    const buyer = await trader();
    await giveShares(seller, 10);
    expect((await place(seller, { side: "sell", type: "limit", quantity: 4, limitPricePaise: price + 50 })).status).toBe(201);

    const passive = await place(buyer, { side: "buy", type: "limit", quantity: 3, limitPricePaise: price + 49 });
    expect(passive.status).toBe(201);
    expect(passive.body.fills).toEqual([]);
    expect(passive.body.order.status).toBe("open");

    const market = await place(buyer, { side: "buy", type: "market", quantity: 6 });
    expect(market.status).toBe(201);
    expect(market.body.order).toMatchObject({ status: "cancelled", filledQuantity: 4 });
    expect(market.body.fills).toEqual([expect.objectContaining({ pricePaise: price + 50, quantity: 4 })]);
    const stored = await pool.query<{ cancel_reason: string }>("SELECT cancel_reason FROM orders WHERE id = $1", [market.body.order.id]);
    expect(stored.rows[0]?.cancel_reason).toBe("NO_LIQUIDITY");

    const cancel = await request(app).post(`/api/v1/orders/${passive.body.order.id}/cancel`)
      .set("Authorization", `Bearer ${buyer.token}`);
    expect(cancel.status).toBe(200);
    const again = await request(app).post(`/api/v1/orders/${passive.body.order.id}/cancel`)
      .set("Authorization", `Bearer ${buyer.token}`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe("ORDER_NOT_CANCELLABLE");
    expect(await account(buyer)).toMatchObject({ reserved: 0 });
    await verify(buyer);
    await verify(seller);
  });

  it("replays duplicate submissions and rejects a reused key with a different body", async () => {
    const buyer = await trader();
    const key = randomUUID();
    const body = { side: "buy", type: "limit", quantity: 2, limitPricePaise: price - 500 };
    const attempts = await Promise.all(Array.from({ length: 8 }, () => place(buyer, body, key)));

    expect(attempts.map((attempt) => attempt.status)).toEqual(Array(8).fill(201));
    expect(new Set(attempts.map((attempt) => attempt.body.order.id)).size).toBe(1);
    const stored = await pool.query<{ count: string }>("SELECT COUNT(*) AS count FROM orders WHERE user_id = $1", [buyer.id]);
    expect(Number(stored.rows[0]?.count)).toBe(1);

    const conflict = await place(buyer, { ...body, quantity: 3 }, key);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("IDEMPOTENCY_KEY_REUSED");
    await verify(buyer);
  });

  it("never lets concurrent buys overspend cash or reservations", async () => {
    // Cash for exactly 5 resting reservations of 1 share at the limit price (plus fee headroom).
    const perOrderReserve = price + Math.ceil(price * 0.0003) + 100;
    const buyer = await trader(perOrderReserve * 5);
    const attempts = await Promise.all(Array.from({ length: 12 }, () =>
      place(buyer, { side: "buy", type: "limit", quantity: 1, limitPricePaise: price - 1_000 })));

    const accepted = attempts.filter((attempt) => attempt.status === 201);
    const refused = attempts.filter((attempt) => attempt.status === 422);
    expect(accepted.length + refused.length).toBe(12);
    expect(refused.every((attempt) => attempt.body.error.code === "INSUFFICIENT_FUNDS")).toBe(true);
    const state = await account(buyer);
    const reservedByOrders = await pool.query<{ total: string }>(
      "SELECT COALESCE(SUM(reserved_amount), 0) AS total FROM orders WHERE user_id = $1 AND status IN ('open', 'partially_filled')",
      [buyer.id]
    );
    expect(state.reserved).toBe(Number(reservedByOrders.rows[0]?.total));
    expect(state.reserved).toBeLessThanOrEqual(state.cash);
    expect(accepted.length).toBeGreaterThan(0);
    await verify(buyer);
  });

  it("never lets concurrent sells oversell held shares", async () => {
    const seller = await trader();
    await giveShares(seller, 5);
    const attempts = await Promise.all(Array.from({ length: 10 }, () =>
      place(seller, { side: "sell", type: "limit", quantity: 1, limitPricePaise: price + 5_000 })));

    expect(attempts.filter((attempt) => attempt.status === 201)).toHaveLength(5);
    const refused = attempts.filter((attempt) => attempt.status !== 201);
    expect(refused.every((attempt) => attempt.status === 422 && attempt.body.error.code === "INSUFFICIENT_SHARES")).toBe(true);
    expect(await shares(seller)).toBe(5);
  });

  it("keeps cash, shares and the ledger consistent under concurrent crossing orders", async () => {
    // Remove resting liquidity left by earlier tests so every fill in this test is between its own traders.
    const leftovers = await pool.query<{ id: string; user_id: string }>(
      "SELECT id, user_id FROM orders WHERE symbol = $1 AND status IN ('open', 'partially_filled')",
      [symbol]
    );
    for (const order of leftovers.rows) {
      const token = jwt.sign({ role: "user" }, environment.JWT_SECRET, { subject: order.user_id, expiresIn: "1h" });
      const cancelled = await request(app).post(`/api/v1/orders/${order.id}/cancel`).set("Authorization", `Bearer ${token}`);
      expect(cancelled.status).toBe(200);
    }
    const sellers = await Promise.all(Array.from({ length: 4 }, () => trader()));
    const buyers = await Promise.all(Array.from({ length: 4 }, () => trader()));
    for (const seller of sellers) await giveShares(seller, 20);
    const before = new Map<string, { cash: number; shares: number }>();
    for (const owner of [...sellers, ...buyers]) {
      before.set(owner.id, { cash: (await account(owner)).cash, shares: await shares(owner) });
    }

    const orders = [
      ...sellers.flatMap((seller, index) => [
        place(seller, { side: "sell", type: "limit", quantity: 7, limitPricePaise: price + index }),
        place(seller, { side: "sell", type: "limit", quantity: 6, limitPricePaise: price + 10 + index })
      ]),
      ...buyers.flatMap((buyer, index) => [
        place(buyer, { side: "buy", type: "limit", quantity: 9, limitPricePaise: price + 20 - index }),
        place(buyer, { side: "buy", type: "market", quantity: 5 })
      ])
    ];
    const results = await Promise.all(orders);
    expect(results.every((result) => result.status === 201)).toBe(true);
    // Only fills taken by this batch count; setup trades in giveShares happened before the snapshot.
    const batchIds = results.map((result) => result.body.order.id as string);

    const fills = await pool.query<{ quantity: string; price: string; fee: string; maker_side: string; maker_limit: string; taker_side: string; taker_limit: string | null; maker_user: string }>(
      `SELECT fill.quantity, fill.price, fill.fee, maker.user_id AS maker_user,
              maker.side AS maker_side, maker.limit_price AS maker_limit,
              taker.side AS taker_side, taker.limit_price AS taker_limit
       FROM fills AS fill
       JOIN orders AS taker ON taker.id = fill.order_id
       JOIN orders AS maker ON maker.id = fill.counter_order_id
       WHERE taker.id = ANY($1::uuid[])`,
      [batchIds]
    );
    expect(fills.rows.length).toBeGreaterThan(0);
    const group = new Set([...sellers, ...buyers].map((owner) => owner.id));
    expect(fills.rows.every((fill) => group.has(fill.maker_user))).toBe(true);
    for (const fill of fills.rows) {
      expect(fill.maker_side).not.toBe(fill.taker_side);
      expect(Number(fill.price)).toBe(Number(fill.maker_limit));
      if (fill.taker_limit !== null) {
        if (fill.taker_side === "buy") expect(Number(fill.price)).toBeLessThanOrEqual(Number(fill.taker_limit));
        else expect(Number(fill.price)).toBeGreaterThanOrEqual(Number(fill.taker_limit));
      }
    }

    const orderRows = await pool.query<{ quantity: string; filled_quantity: string; status: string; id: string }>(
      "SELECT id, quantity, filled_quantity, status FROM orders WHERE id = ANY($1::uuid[])",
      [batchIds]
    );
    expect(orderRows.rows).toHaveLength(batchIds.length);
    const filledByFills = await pool.query<{ id: string; total: string }>(
      `SELECT order_id AS id, SUM(quantity) AS total FROM (
         SELECT order_id, quantity FROM fills UNION ALL SELECT counter_order_id, quantity FROM fills
       ) AS legs WHERE order_id = ANY($1::uuid[]) GROUP BY order_id`,
      [orderRows.rows.map((row) => row.id)]
    );
    const filledMap = new Map(filledByFills.rows.map((row) => [row.id, Number(row.total)]));
    for (const row of orderRows.rows) {
      const filled = Number(row.filled_quantity);
      expect(filled).toBe(filledMap.get(row.id) ?? 0);
      expect(filled).toBeLessThanOrEqual(Number(row.quantity));
      if (row.status === "filled") expect(filled).toBe(Number(row.quantity));
      if (row.status === "open") expect(filled).toBe(0);
      if (row.status === "partially_filled") expect(filled).toBeGreaterThan(0);
    }

    let totalShares = 0;
    let totalCash = 0;
    let totalFees = 0;
    for (const owner of [...sellers, ...buyers]) {
      const after = await account(owner);
      expect(after.cash).toBeGreaterThanOrEqual(0);
      expect(after.reserved).toBeLessThanOrEqual(after.cash);
      const start = before.get(owner.id)!;
      totalShares += (await shares(owner)) - start.shares;
      totalCash += after.cash - start.cash;
      await verify(owner);
    }
    for (const fill of fills.rows) totalFees += Number(fill.fee);
    expect(totalShares).toBe(0);
    expect(totalCash).toBe(-totalFees);

    const ledgerSum = await pool.query<{ account_id: string; cash: string; ledger: string }>(
      `SELECT account.id AS account_id, account.cash_balance AS cash,
              account.opening_balance + COALESCE(SUM(entry.amount) FILTER (
                WHERE entry.entry_type NOT IN ('reserve', 'release')), 0) AS ledger
       FROM accounts AS account
       LEFT JOIN ledger_entries AS entry ON entry.account_id = account.id
       WHERE account.user_id = ANY($1::uuid[])
       GROUP BY account.id`,
      [[...sellers, ...buyers].map((owner) => owner.id)]
    );
    for (const row of ledgerSum.rows) {
      expect(Number(row.ledger)).toBe(Number(row.cash));
    }
  });
});
