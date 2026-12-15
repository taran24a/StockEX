import express from "express";
import type { Pool } from "pg";
import jwt from "jsonwebtoken";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { errorHandler } from "../middleware/error-handler.js";
import { createWatchlistsRouter } from "./watchlists.js";

const secret = "unit-test-secret-with-at-least-32-characters";
const userId = "bbdf32c0-1138-4eba-bad1-95f8d1c29a13";
const otherUsersListId = "6c69d530-ce18-4543-a41a-ef904c81db66";

function watchlistsApp(pool: Pool) {
  const app = express();
  app.use(express.json());
  app.use("/watchlists", createWatchlistsRouter(pool, secret));
  app.use(errorHandler);
  return app;
}

const watchlistId = "927a6950-df0f-42cf-9a4c-8e08624bb00e";
const alertId = "6c69d530-ce18-4543-a41a-ef904c81db66";
const alertRow = {
  id: alertId,
  watchlist_id: watchlistId,
  watchlist_name: "Markets",
  symbol: "ALFA",
  instrument_name: "Alfa Industries",
  condition: "above" as const,
  target_price_paise: "12500",
  enabled: true,
  triggered_at: null,
  triggered_price_paise: null,
  created_at: new Date("2026-12-10T10:00:00.000Z")
};

function authorization() {
  const token = jwt.sign({ sub: userId, role: "user" }, secret);
  return { Authorization: `Bearer ${token}` };
}

describe("watchlist ownership", () => {
  it("does not expose another account's watchlist", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const token = jwt.sign({ sub: userId, role: "user" }, secret);

    const response = await request(watchlistsApp({ query } as unknown as Pool))
      .get(`/watchlists/${otherUsersListId}`)
      .set("Authorization", `Bearer ${token}`);

    expect(response.status).toBe(404);
    expect(response.body.error.code).toBe("NOT_FOUND");
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[1]).toEqual([otherUsersListId, userId]);
  });
});

describe("watchlist price alerts", () => {
  it("creates an alert only for an instrument in an owned watchlist", async () => {
    const query = vi.fn((sql: string) => {
      if (sql.includes("FROM watchlists") && sql.includes("WHERE watchlists.id = $1")) {
        return Promise.resolve({ rows: [{ id: watchlistId, account_id: "aa", name: "Markets", created_at: new Date(), updated_at: new Date() }] });
      }
      if (sql.includes("INSERT INTO watchlist_price_alerts")) return Promise.resolve({ rows: [{ id: alertId }] });
      if (sql.includes("FROM watchlist_price_alerts AS alert")) return Promise.resolve({ rows: [alertRow] });
      throw new Error(`Unexpected query: ${sql}`);
    });

    const response = await request(watchlistsApp({ query } as unknown as Pool))
      .post(`/watchlists/${watchlistId}/alerts`)
      .set(authorization())
      .send({ symbol: "ALFA", condition: "above", targetPricePaise: 12_500 });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      id: alertId,
      watchlistId,
      watchlistName: "Markets",
      symbol: "ALFA",
      instrumentName: "Alfa Industries",
      condition: "above",
      targetPricePaise: 12_500,
      enabled: true,
      triggeredAt: null,
      triggeredPricePaise: null,
      createdAt: "2026-12-10T10:00:00.000Z"
    });
    expect(query.mock.calls.some(([sql]) => sql.includes("INSERT INTO watchlist_price_alerts"))).toBe(true);
  });

  it("rejects malformed price configuration before querying the database", async () => {
    const query = vi.fn();
    const response = await request(watchlistsApp({ query } as unknown as Pool))
      .post(`/watchlists/${watchlistId}/alerts`)
      .set(authorization())
      .send({ symbol: "lowercase", condition: "equal", targetPricePaise: -2 });
    expect(response.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("lists only the authenticated user's alerts", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [alertRow] });
    const response = await request(watchlistsApp({ query } as unknown as Pool))
      .get("/watchlists/alerts")
      .set(authorization());
    expect(response.status).toBe(200);
    expect(response.body.alerts).toHaveLength(1);
    expect(query.mock.calls[0]?.[1]).toEqual([userId]);
    expect(query.mock.calls[0]?.[0]).toContain("account.user_id = $1");
  });

  it("allows disabling and deleting an untriggered owned alert", async () => {
    const disabled = { ...alertRow, enabled: false };
    const query = vi.fn((sql: string) => {
      if (sql.includes("FROM watchlists") && sql.includes("WHERE watchlists.id = $1")) {
        return Promise.resolve({ rows: [{ id: watchlistId, account_id: "aa", name: "Markets", created_at: new Date(), updated_at: new Date() }] });
      }
      if (sql.includes("UPDATE watchlist_price_alerts")) return Promise.resolve({ rows: [{ id: alertId }], rowCount: 1 });
      if (sql.includes("FROM watchlist_price_alerts AS alert")) return Promise.resolve({ rows: [disabled] });
      if (sql.startsWith("DELETE FROM watchlist_price_alerts")) return Promise.resolve({ rows: [], rowCount: 1 });
      throw new Error(`Unexpected query: ${sql}`);
    });
    const app = watchlistsApp({ query } as unknown as Pool);
    const patchResponse = await request(app)
      .patch(`/watchlists/${watchlistId}/alerts/${alertId}`)
      .set(authorization())
      .send({ enabled: false });
    const deleteResponse = await request(app)
      .delete(`/watchlists/${watchlistId}/alerts/${alertId}`)
      .set(authorization());

    expect(patchResponse.status).toBe(200);
    expect(patchResponse.body.enabled).toBe(false);
    expect(deleteResponse.status).toBe(204);
  });

  it("does not allow a triggered alert to be re-armed", async () => {
    const triggered = {
      ...alertRow,
      enabled: false,
      triggered_at: new Date("2026-12-10T10:01:00.000Z"),
      triggered_price_paise: "12700"
    };
    const query = vi.fn((sql: string) => {
      if (sql.includes("FROM watchlists") && sql.includes("WHERE watchlists.id = $1")) {
        return Promise.resolve({ rows: [{ id: watchlistId, account_id: "aa", name: "Markets", created_at: new Date(), updated_at: new Date() }] });
      }
      if (sql.includes("UPDATE watchlist_price_alerts")) return Promise.resolve({ rows: [], rowCount: 0 });
      if (sql.includes("FROM watchlist_price_alerts AS alert")) return Promise.resolve({ rows: [triggered] });
      throw new Error(`Unexpected query: ${sql}`);
    });
    const response = await request(watchlistsApp({ query } as unknown as Pool))
      .patch(`/watchlists/${watchlistId}/alerts/${alertId}`)
      .set(authorization())
      .send({ enabled: true });
    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("WATCHLIST_ALERT_ALREADY_TRIGGERED");
  });
});
