import express from "express";
import jwt from "jsonwebtoken";
import type { Pool } from "pg";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { errorHandler } from "../middleware/error-handler.js";
import { calculateLeaguePerformance } from "../services/league-snapshot.js";
import { createLeagueRouter } from "./league.js";

const secret = "test-secret-long-enough-for-the-league-routes";
const userId = "4b8fbe96-52f4-45b9-a373-195af22bcf22";
const token = jwt.sign({ role: "user" }, secret, { subject: userId, expiresIn: "1h" });
const adminId = "ae508904-20e8-494d-a68e-7fa859ed0b08";
const adminToken = jwt.sign({ role: "admin" }, secret, { subject: adminId, expiresIn: "1h" });

function leagueApp(query: ReturnType<typeof vi.fn>) {
  const app = express();
  app.use(express.json());
  app.use("/api/league", createLeagueRouter({ query } as unknown as Pool, secret));
  app.use(errorHandler);
  return app;
}

describe("league leaderboard", () => {
  it("calculates return, maximum drawdown, and drawdown-adjusted score", () => {
    expect(calculateLeaguePerformance(100_000n, 120_000n, [110_000n, 90_000n, 120_000n])).toEqual({
      returnPct: 20,
      maxDrawdownPct: 18.1818,
      riskAdjustedScore: 1.1
    });
  });

  it("requires auth and returns a paginated ranking with ranked order", async () => {
    const query = vi.fn((sql: string) => sql.includes("COUNT(*)")
      ? Promise.resolve({ rows: [{ total: "41" }] })
      : Promise.resolve({
        rows: [{
          rank: "21",
          display_name: "Trader 21",
          current_equity_paise: "120000000",
          return_pct: "20.25",
          max_drawdown_pct: "5.50",
          risk_adjusted_score: "3.6818",
          updated_at: new Date("2026-10-25T05:00:00.000Z")
        }]
      }));
    const app = leagueApp(query);
    expect((await request(app).get("/api/league")).status).toBe(401);

    const response = await request(app)
      .get("/api/league?limit=20&offset=20")
      .set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(200);
    expect(response.body.pagination).toEqual({ limit: 20, offset: 20, total: 41 });
    expect(response.body.entries[0]).toMatchObject({
      rank: 21,
      displayName: "Trader 21",
      returnPct: 20.25,
      maxDrawdownPct: 5.5,
      riskAdjustedScore: 3.6818
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("ROW_NUMBER() OVER"), [20, 20]);
  });

  it("validates pagination inputs", async () => {
    const query = vi.fn();
    const response = await request(leagueApp(query))
      .get("/api/league?limit=101")
      .set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
});

describe("trading challenges", () => {
  const challengeId = "8a90b645-9222-4f70-99c5-8602dd1ae90a";
  const futureStart = () => new Date(Date.now() + 60 * 60_000);
  const challengeRow = (overrides: Record<string, unknown> = {}) => ({
    id: challengeId, name: "Spring Sprint", description: "A fair paper challenge",
    starts_at: futureStart(), ends_at: new Date(Date.now() + 25 * 60 * 60_000),
    activated_at: null, completed_at: null, status: "scheduled", created_by: adminId,
    participant_count: "4", entry_id: null, disqualified_at: null, ...overrides
  });

  it("only lets admins create valid scheduled challenges", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [challengeRow()] });
    const app = leagueApp(query);
    const denied = await request(app).post("/api/league/challenges").set("Authorization", `Bearer ${token}`).send({
      name: "Spring Sprint", description: "A fair paper challenge", startsAt: futureStart().toISOString(),
      endsAt: new Date(Date.now() + 25 * 60 * 60_000).toISOString()
    });
    expect(denied.status).toBe(403);
    expect(query).not.toHaveBeenCalled();

    const response = await request(app).post("/api/league/challenges").set("Authorization", `Bearer ${adminToken}`).send({
      name: "Spring Sprint", description: "A fair paper challenge", startsAt: futureStart().toISOString(),
      endsAt: new Date(Date.now() + 25 * 60 * 60_000).toISOString()
    });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body).toMatchObject({ id: challengeId, status: "scheduled", participantCount: 4, canJoin: false });
  });

  it("rejects malformed challenge scheduling before querying", async () => {
    const query = vi.fn();
    const response = await request(leagueApp(query)).post("/api/league/challenges").set("Authorization", `Bearer ${adminToken}`).send({
      name: "x", description: "", startsAt: new Date().toISOString(), endsAt: new Date(Date.now() + 30_000).toISOString()
    });
    expect(response.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("allows eligible users to join once and returns a conflict when enrollment closes", async () => {
    const query = vi.fn((sql: string) => {
      if (sql.includes("SELECT status, starts_at, created_by")) return Promise.resolve({ rows: [{ status: "scheduled", starts_at: futureStart(), created_by: adminId }] });
      return Promise.resolve({ rows: [{ id: "entry-id" }] });
    });
    const app = leagueApp(query);
    const response = await request(app).post(`/api/league/challenges/${challengeId}/join`).set("Authorization", `Bearer ${token}`);
    expect(response.status).toBe(201);
    expect(response.body).toEqual({ joined: true });
    expect(query.mock.calls[1]?.[0]).toContain("INSERT INTO trading_challenge_entries");

    query.mockImplementationOnce(() => Promise.resolve({ rows: [{ status: "active", starts_at: new Date(Date.now() - 60_000), created_by: adminId }] }));
    const closed = await request(app).post(`/api/league/challenges/${challengeId}/join`).set("Authorization", `Bearer ${token}`);
    expect(closed.status).toBe(409);
  });

  it("exposes challenge list and leaderboard through the authenticated API", async () => {
    const query = vi.fn((sql: string) => {
      if (sql.includes("ROW_NUMBER() OVER")) return Promise.resolve({ rows: [{
        rank: "1", display_name: "Trader", current_equity_paise: "105000000", return_pct: "5",
        max_drawdown_pct: "1", risk_adjusted_score: "5", disqualified: false
      }] });
      if (sql.includes("COUNT(*)::bigint AS total")) return Promise.resolve({ rows: [{ total: "1" }] });
      if (sql.includes("WHERE challenge.id = $1")) return Promise.resolve({ rows: [challengeRow({ entry_id: "b4e2b8e9-2f66-44a8-b56b-2c93f9b1b59f" })] });
      return Promise.resolve({ rows: [challengeRow({ entry_id: "b4e2b8e9-2f66-44a8-b56b-2c93f9b1b59f" })] });
    });
    const app = leagueApp(query);
    const list = await request(app).get("/api/league/challenges").set("Authorization", `Bearer ${token}`);
    expect(list.status).toBe(200);
    expect(list.body.challenges[0]).toMatchObject({ name: "Spring Sprint", canJoin: false, entryStatus: "joined" });
    const standings = await request(app).get(`/api/league/challenges/${challengeId}/leaderboard`).set("Authorization", `Bearer ${token}`);
    expect(standings.status).toBe(200);
    expect(standings.body.entries[0]).toMatchObject({ rank: 1, displayName: "Trader", currentEquityPaise: 105000000 });
  });
});
