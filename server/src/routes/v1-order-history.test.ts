import express from "express";
import jwt from "jsonwebtoken";
import type { Pool } from "pg";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { errorHandler } from "../middleware/error-handler.js";
import { createV1OrdersRouter } from "./v1-orders.js";

const secret = "test-secret-long-enough-for-order-history";
const userId = "4b8fbe96-52f4-45b9-a373-195af22bcf22";
const accountId = "ac8fbe96-52f4-45b9-a373-195af22bcf22";
const orderId = "bc8fbe96-52f4-45b9-a373-195af22bcf22";
const fillId = "dc8fbe96-52f4-45b9-a373-195af22bcf22";

function historyApp(query: ReturnType<typeof vi.fn>) {
  const app = express();
  app.use("/api/v1/orders", createV1OrdersRouter({ query } as unknown as Pool, secret));
  app.use(errorHandler);
  return app;
}

function authorization(role: "user" | "admin" = "user", subject = userId) {
  const token = jwt.sign({ role }, secret, { subject, expiresIn: "1h" });
  return { Authorization: `Bearer ${token}` };
}

const adminId = "9b8fbe96-52f4-45b9-a373-195af22bcf22";

function investigationQuery(ownerId: string) {
  return vi.fn((sql: string, values: unknown[]) => {
    if (sql.includes("FROM orders WHERE id = $1 AND (user_id = $2 OR $3::boolean)")) {
      const [, viewerId, isAdmin] = values as [string, string, boolean];
      return Promise.resolve({
        rows: viewerId === ownerId || isAdmin ? [{
          id: orderId,
          account_id: accountId,
          instrument_id: fillId,
          user_id: ownerId,
          symbol: "ALFA",
          side: "buy",
          type: "limit",
          quantity: "150",
          limit_price: "120000",
          filled_quantity: "100",
          status: "partially_filled",
          idempotency_key: "key",
          created_at: new Date("2026-12-10T10:00:00.000Z"),
          cancel_reason: null,
          reserved_amount: "6000000"
        }] : []
      });
    }
    if (sql.includes("FROM ledger_entries AS entry")) {
      return Promise.resolve({ rows: [{
        id: "2c8fbe96-52f4-45b9-a373-195af22bcf22",
        fill_id: fillId,
        entry_type: "trade_debit",
        amount: "-10010000",
        balance_after: "89990000",
        realized_pnl_paise: "0",
        created_at: new Date("2026-12-10T10:00:00.000Z")
      }] });
    }
    if (sql.includes("FROM domain_events")) {
      return Promise.resolve({ rows: [{
        id: "00000000-0000-4000-8000-000000000001",
        aggregate_id: orderId,
        event_type: "ORDER_VALIDATED",
        sequence_number: "1",
        payload: { symbol: "ALFA", quantity: 150 },
        request_id: "1c8fbe96-52f4-45b9-a373-195af22bcf22",
        created_at: new Date("2026-12-10T10:00:00.000Z")
      }] });
    }
    if (sql.includes("FROM fills WHERE order_id = $1 OR counter_order_id = $1")) {
      return Promise.resolve({ rows: [{
        id: fillId,
        order_id: orderId,
        price: "100100",
        quantity: "100",
        executed_at: new Date("2026-12-10T10:00:00.000Z"),
        execution_sequence: "4"
      }] });
    }
    return Promise.reject(new Error(`Unexpected query: ${sql}`));
  });
}

describe("v1 order timeline and replay routes", () => {
  it("returns recent persisted order notifications scoped to the authenticated user", async () => {
    const query = vi.fn((sql: string, _values: unknown[]) => {
      if (!sql.includes("JOIN orders AS owned_order")) {
        return Promise.reject(new Error(`Unexpected query: ${sql}`));
      }
      return Promise.resolve({ rows: [{
        id: "00000000-0000-4000-8000-000000000001",
        aggregate_id: orderId,
        event_type: "ORDER_FILLED",
        sequence_number: "3",
        payload: { symbol: "ALFA", quantity: 2 },
        created_at: new Date("2026-12-10T10:00:00.000Z")
      }] });
    });
    const response = await request(historyApp(query))
      .get("/api/v1/orders/events/recent?limit=10&offset=0")
      .set(authorization());

    expect(response.status).toBe(200);
    expect(response.body.events).toMatchObject([{
      id: "00000000-0000-4000-8000-000000000001",
      orderId,
      eventType: "ORDER_FILLED",
      message: expect.any(String)
    }]);
    expect(query.mock.calls[0]?.[0]).toContain("owned_order.user_id = $1");
    expect(query.mock.calls[0]?.[1]).toEqual([userId, 10, 0]);
  });

  it("requires authentication and validates recent-event pagination", async () => {
    const query = vi.fn();
    const app = historyApp(query);
    expect((await request(app).get("/api/v1/orders/events/recent")).status).toBe(401);
    expect((await request(app).get("/api/v1/orders/events/recent?limit=0").set(authorization())).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("filters order history by date without changing the pagination contract", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ total: "1" }] })
      .mockResolvedValueOnce({
        rows: [{
          id: orderId,
          account_id: accountId,
          instrument_id: fillId,
          symbol: "ALFA",
          side: "buy",
          type: "limit",
          quantity: "2",
          limit_price: "100",
          filled_quantity: "0",
          status: "open",
          idempotency_key: "test-key",
          created_at: new Date("2026-10-25T10:00:00.000Z")
        }]
      });

    const response = await request(historyApp(query))
      .get("/api/v1/orders?date=2026-10-25&limit=20&offset=0")
      .set(authorization());

    expect(response.status).toBe(200);
    expect(response.body.orders).toHaveLength(1);
    expect(response.body.pagination).toEqual({ limit: 20, offset: 0, total: 1 });
    expect(query.mock.calls[0]?.[0]).toContain("created_at >= $2::date AND created_at < $2::date + INTERVAL '1 day'");
    expect(query.mock.calls[0]?.[1]).toEqual([userId, "2026-10-25", 20, 0]);
    expect(query.mock.calls[1]?.[1]).toEqual([userId, "2026-10-25", 20, 0]);
  });

  it("returns the ordered, human-readable event timeline for an owned order", async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ id: orderId }] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: fillId,
            aggregate_id: orderId,
            event_type: "ORDER_VALIDATED",
            sequence_number: "1",
            payload: { symbol: "ALFA", quantity: 2 },
            created_at: new Date("2026-10-25T10:00:00.000Z")
          },
          {
            id: "ec8fbe96-52f4-45b9-a373-195af22bcf22",
            aggregate_id: orderId,
            event_type: "RISK_CHECK_PASSED",
            sequence_number: "2",
            payload: { symbol: "ALFA" },
            created_at: new Date("2026-10-25T10:00:01.000Z")
          }
        ]
      });

    const response = await request(historyApp(query))
      .get(`/api/v1/orders/${orderId}/timeline`)
      .set(authorization());

    expect(response.status).toBe(200);
    expect(response.body.orderId).toBe(orderId);
    expect(response.body.events.map((event: { eventType: string; message: string }) => [
      event.eventType,
      event.message
    ])).toEqual([
      ["ORDER_VALIDATED", "Order validation passed for ALFA (2 shares)"],
      ["RISK_CHECK_PASSED", "Pre-trade risk checks passed for ALFA"]
    ]);
  });

  it("replays each order event with the account cash and holdings projection", async () => {
    const timestamps = [
      "2026-10-25T10:00:00.000Z",
      "2026-10-25T10:00:01.000Z",
      "2026-10-25T10:00:02.000Z",
      "2026-10-25T10:00:03.000Z",
      "2026-10-25T10:00:04.000Z"
    ];
    const eventTypes = [
      "ORDER_VALIDATED",
      "RISK_CHECK_PASSED",
      "ORDER_ACCEPTED",
      "ORDER_MATCHED",
      "ORDER_FILLED"
    ];
    const events = eventTypes.map((eventType, index) => ({
      id: `00000000-0000-4000-8000-00000000000${index + 1}`,
      aggregate_id: orderId,
      event_type: eventType,
      sequence_number: String(index + 1),
      payload: eventType === "ORDER_FILLED"
        ? { fillId, quantity: 10, pricePaise: 100 }
        : { symbol: "ALFA", quantity: 10 },
      created_at: new Date(timestamps[index]!)
    }));
    const query = vi.fn((sql: string) => {
      if (sql.includes("SELECT orders.id, orders.account_id")) {
        return Promise.resolve({ rows: [{ id: orderId, account_id: accountId, opening_balance: "10000" }] });
      }
      if (sql.includes("FROM domain_events") && sql.includes("aggregate_id = $1")) {
        return Promise.resolve({ rows: events });
      }
      if (sql.includes("JOIN orders AS owned_order")) {
        return Promise.resolve({ rows: events });
      }
      if (sql.includes("FROM ledger_entries")) {
        return Promise.resolve({
          rows: [
            { fill_id: fillId, entry_type: "trade_debit", amount: "-1000" },
            { fill_id: fillId, entry_type: "fee", amount: "-1" }
          ]
        });
      }
      return Promise.resolve({
        rows: [{
          id: fillId,
          symbol: "ALFA",
          side: "buy",
          quantity: "10",
          price: "100",
          executed_at: new Date(timestamps[4]!),
          execution_sequence: "1"
        }]
      });
    });

    const response = await request(historyApp(query))
      .get(`/api/v1/orders/${orderId}/replay`)
      .set(authorization());

    expect(response.status).toBe(200);
    expect(response.body.frames).toHaveLength(5);
    expect(response.body.frames[0]).toMatchObject({
      eventType: "ORDER_VALIDATED",
      cashBalancePaise: 10_000,
      holdings: []
    });
    expect(response.body.frames[4]).toMatchObject({
      eventType: "ORDER_FILLED",
      cashBalancePaise: 8_999,
      holdings: [{ symbol: "ALFA", quantity: 10, averageCostPaise: 100 }]
    });
  });

  it("returns the investigation for the order owner with fills, ledger and stages", async () => {
    const query = investigationQuery(userId);
    const response = await request(historyApp(query))
      .get(`/api/v1/orders/${orderId}/investigation`)
      .set(authorization());

    expect(response.status).toBe(200);
    expect(response.body.viewer).toBe("owner");
    expect(response.body.order).toMatchObject({ id: orderId, remainingQuantity: 50, averageFillPricePaise: 100_100 });
    expect(response.body.fills).toEqual([expect.objectContaining({ id: fillId, role: "taker", quantity: 100 })]);
    expect(response.body.ledger).toEqual([expect.objectContaining({ entryType: "trade_debit", linkedBy: "fill" })]);
    expect(response.body.stages.map((stage: { key: string }) => stage.key))
      .toEqual(["placement", "authentication", "validation", "risk", "matching", "outcome"]);
    expect(query.mock.calls[0]?.[1]).toEqual([orderId, userId, false]);
  });

  it("lets an administrator inspect another user's order", async () => {
    const query = investigationQuery(userId);
    const response = await request(historyApp(query))
      .get(`/api/v1/orders/${orderId}/investigation`)
      .set(authorization("admin", adminId));

    expect(response.status).toBe(200);
    expect(response.body.viewer).toBe("admin");
    expect(query.mock.calls[0]?.[1]).toEqual([orderId, adminId, true]);
  });

  it("hides another user's order from a non-admin without revealing that it exists", async () => {
    const query = investigationQuery(adminId);
    const response = await request(historyApp(query))
      .get(`/api/v1/orders/${orderId}/investigation`)
      .set(authorization());

    expect(response.status).toBe(404);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("requires authentication", async () => {
    const response = await request(historyApp(investigationQuery(userId)))
      .get(`/api/v1/orders/${orderId}/investigation`);
    expect(response.status).toBe(401);
  });
});
