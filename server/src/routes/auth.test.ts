import bcrypt from "bcrypt";
import express from "express";
import * as Minio from "minio";
import type { Pool } from "pg";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { loadEnvironment } from "../config/index.js";
import { errorHandler } from "../middleware/error-handler.js";
import { createAuthRouter } from "./auth.js";
import { openGoogleFlowState } from "../services/google-oauth.js";

const environment = loadEnvironment({
  DATABASE_URL: "postgres://tradewise:tradewise@localhost:5432/tradewise",
  JWT_SECRET: "test-secret-that-is-long-enough-for-this-suite"
});
const userId = "4b8fbe96-52f4-45b9-a373-195af22bcf22";
const googleEnvironment = loadEnvironment({
  DATABASE_URL: "postgres://tradewise:tradewise@localhost:5432/tradewise",
  JWT_SECRET: "test-secret-that-is-long-enough-for-this-suite",
  GOOGLE_CLIENT_ID: "test-google-client-id",
  GOOGLE_CLIENT_SECRET: "test-google-client-secret",
  GOOGLE_REDIRECT_URI: "http://localhost:3000/api/v1/auth/google/callback"
});

interface TestUser {
  id: string;
  email: string;
  display_name: string;
  role: "user" | "admin";
  password_hash?: string;
}

function createApp(pool: Pool) {
  const objectStorage = new Minio.Client({
    endPoint: environment.MINIO_ENDPOINT,
    port: environment.MINIO_PORT,
    useSSL: environment.MINIO_USE_SSL,
    accessKey: environment.MINIO_ACCESS_KEY,
    secretKey: environment.MINIO_SECRET_KEY
  });
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter(pool, environment, objectStorage));
  app.use(errorHandler);
  return app;
}

function createGoogleApp(pool: Pool, factory: typeof import("../services/google-oauth.js").createGoogleOAuthClient) {
  const objectStorage = new Minio.Client({
    endPoint: environment.MINIO_ENDPOINT, port: environment.MINIO_PORT,
    useSSL: environment.MINIO_USE_SSL, accessKey: environment.MINIO_ACCESS_KEY, secretKey: environment.MINIO_SECRET_KEY
  });
  const app = express();
  app.use(express.json());
  app.use("/api/v1/auth", createAuthRouter(pool, googleEnvironment, objectStorage, factory));
  app.use(errorHandler);
  return app;
}

function createPool(queryHandler: (query: string, values?: unknown[]) => Promise<{ rows: unknown[] }>): Pool {
  const client = {
    query: vi.fn(queryHandler),
    release: vi.fn()
  };
  return {
    connect: vi.fn(async () => client),
    query: vi.fn(queryHandler),
    end: vi.fn()
  } as unknown as Pool;
}

describe("auth routes", () => {
  it("returns a readable callback route when Google is not configured", async () => {
    const objectStorage = new Minio.Client({
      endPoint: environment.MINIO_ENDPOINT, port: environment.MINIO_PORT, useSSL: environment.MINIO_USE_SSL,
      accessKey: environment.MINIO_ACCESS_KEY, secretKey: environment.MINIO_SECRET_KEY
    });
    const app = express();
    app.use(express.json());
    app.use("/api/v1/auth", createAuthRouter(createPool(async () => ({ rows: [] })), environment, objectStorage));
    app.use(errorHandler);
    const response = await request(app).get("/api/v1/auth/google");
    expect(response.status).toBe(302);
    expect(response.headers.location).toContain("error=not_configured");
  });

  it("rejects OAuth callbacks with mismatched state before exchanging a code", async () => {
    const clientFactory = vi.fn(() => ({ generateAuthUrl: ({ state }: { state: string }) => `https://accounts.google.com/auth?state=${state}` }) as never);
    const app = createGoogleApp(createPool(async () => ({ rows: [] })), clientFactory as never);
    const start = await request(app).get("/api/v1/auth/google");
    const cookie = start.headers["set-cookie"]?.[0];
    if (cookie === undefined) throw new Error("Google start response did not set state cookie");
    const encoded = cookie.split(";")[0]!.split("=").slice(1).join("=");
    const callback = await request(app).get("/api/v1/auth/google/callback?state=attacker&code=sample")
      .set("Cookie", `${cookie.split(";")[0]!.split("=")[0]}=${encoded}`);

    expect(start.status).toBe(302);
    expect(start.headers.location).toContain("accounts.google.com");
    expect(callback.headers.location).toContain("error=state_invalid");
    expect(clientFactory).toHaveBeenCalledTimes(1);
  });

  it("does not auto-link an existing email account without its Google subject", async () => {
    const queries: string[] = [];
    let expectedNonce = "";
    const pool = createPool(async (query) => {
      queries.push(query);
      if (query.includes("WHERE google_sub")) return { rows: [] };
      if (query.includes("WHERE email")) return { rows: [{ id: userId }] };
      return { rows: [] };
    });
    const factory = (() => ({
      generateAuthUrl: ({ state }: { state: string }) => `https://accounts.google.com/auth?state=${state}`,
      getToken: vi.fn(async () => ({ tokens: { id_token: "verified-token" } })),
      verifyIdToken: vi.fn(async () => ({ getPayload: () => ({
        iss: "https://accounts.google.com", aud: "test-google-client-id", exp: Math.floor(Date.now() / 1000) + 60, nonce: expectedNonce,
        sub: "google-sub", email: "existing@tradewise.dev", email_verified: true, name: "Existing"
      }) }))
    })) as never;
    const app = createGoogleApp(pool, factory);
    const started = await request(app).get("/api/v1/auth/google");
    const state = new URL(started.headers.location as string).searchParams.get("state");
    const cookie = started.headers["set-cookie"]?.[0];
    if (cookie === undefined) throw new Error("Google start response did not set state cookie");
    const signed = decodeURIComponent(cookie.split(";")[0]!.split("=").slice(1).join("="));
    const flow = openGoogleFlowState(signed, googleEnvironment.JWT_SECRET);
    if (flow === null) throw new Error("Test setup did not recover OAuth flow state");
    expectedNonce = flow.nonce;
    const callback = await request(app).get(`/api/v1/auth/google/callback?state=${state}&code=authorization-code`)
      .set("Cookie", `tradewise.google-oauth-state=${encodeURIComponent(signed)}`);

    expect(callback.status).toBe(303);
    expect(callback.headers.location).toContain("account_link_required");
    expect(queries.some((query) => query.includes("UPDATE users"))).toBe(false);
    expect(queries.some((query) => query.includes("INSERT INTO users"))).toBe(false);
    expect(cookie).toContain("HttpOnly");
  });

  it("issues and consumes a single-use handoff for a new Google user", async () => {
    const newUser: TestUser = { id: userId, email: "new-google@tradewise.dev", display_name: "Google Trader", role: "user" };
    const queries: Array<{ query: string; values?: unknown[] }> = [];
    let handoffConsumed = false;
    let expectedNonce = "";
    let expectedVerifier = "";
    const pool = createPool(async (query, values) => {
      queries.push({ query, values });
      if (query.includes("WHERE google_sub") || query.includes("WHERE email")) return { rows: [] };
      if (query.includes("INSERT INTO users")) return { rows: [newUser] };
      if (query.includes("DELETE FROM google_oauth_handoffs")) {
        if (handoffConsumed) return { rows: [] };
        handoffConsumed = true;
        return { rows: [{ user_id: userId }] };
      }
      if (query.includes("SELECT id, email, display_name, role FROM users WHERE id")) return { rows: [newUser] };
      return { rows: [] };
    });
    const factory = (() => ({
      generateAuthUrl: ({ state }: { state: string }) => `https://accounts.google.com/auth?state=${state}`,
      getToken: vi.fn(async (options: { codeVerifier: string }) => {
        expect(options.codeVerifier).toBe(expectedVerifier);
        return { tokens: { id_token: "verified-token" } };
      }),
      verifyIdToken: vi.fn(async (options: { audience: string }) => {
        expect(options.audience).toBe(googleEnvironment.GOOGLE_CLIENT_ID);
        return { getPayload: () => ({
          iss: "https://accounts.google.com", aud: googleEnvironment.GOOGLE_CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 60,
          nonce: expectedNonce, sub: "new-google-sub", email: newUser.email,
          email_verified: true, name: newUser.display_name
        }) };
      })
    })) as never;
    const app = createGoogleApp(pool, factory);
    const started = await request(app).get("/api/v1/auth/google");
    const state = new URL(started.headers.location as string).searchParams.get("state");
    const cookie = started.headers["set-cookie"]?.[0];
    if (cookie === undefined) throw new Error("Google start response did not set state cookie");
    const signed = decodeURIComponent(cookie.split(";")[0]!.split("=").slice(1).join("="));
    const flow = openGoogleFlowState(signed, googleEnvironment.JWT_SECRET);
    if (flow === null) throw new Error("Test setup did not recover OAuth flow state");
    expectedNonce = flow.nonce;
    expectedVerifier = flow.codeVerifier;
    const signedCookie = `tradewise.google-oauth-state=${encodeURIComponent(signed)}`;
    const callback = await request(app).get(`/api/v1/auth/google/callback?state=${state}&code=authorization-code`).set("Cookie", signedCookie);
    const handoff = new URL(callback.headers.location as string).hash.slice(1).replace(/^handoff=/, "");
    const exchange = () => request(app).post("/api/v1/auth/google/exchange").set("Origin", googleEnvironment.CLIENT_ORIGIN).send({ handoff });
    const first = await exchange();
    const replay = await exchange();

    expect(callback.status).toBe(303);
    expect(queries.some((entry) => entry.query.includes("INSERT INTO wallets"))).toBe(true);
    expect(queries.some((entry) => entry.query.includes("INSERT INTO ledger_entries"))).toBe(true);
    expect(first.status).toBe(200);
    expect(first.body.user.email).toBe(newUser.email);
    expect(replay.status).toBe(401);
    expect(queries.filter((entry) => entry.query.includes("DELETE FROM google_oauth_handoffs"))).toHaveLength(2);
    const storedHandoffHash = queries.find((entry) => entry.query.includes("INSERT INTO google_oauth_handoffs"))?.values?.[0];
    expect(storedHandoffHash).not.toBe(handoff);
    expect(storedHandoffHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("registers a user and funds their wallet within one transaction", async () => {
    const queries: Array<{ query: string; values?: unknown[] }> = [];
    const user: TestUser = {
      id: userId,
      email: "new@tradewise.dev",
      display_name: "New Trader",
      role: "user"
    };
    const pool = createPool(async (query, values) => {
      queries.push({ query, values });
      if (query.includes("INSERT INTO users")) {
        return { rows: [user] };
      }
      return { rows: [] };
    });
    const app = createApp(pool);

    const response = await request(app)
      .post("/api/v1/auth/register")
      .send({ email: user.email, displayName: "New Trader", password: "Trader@123456" });

    expect(response.status).toBe(201);
    expect(response.body.user).toEqual({
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      role: "user"
    });
    expect(response.body.expiresAt).toEqual(expect.any(String));
    expect(response.body.token).toEqual(expect.any(String));
    expect(queries[0]?.query).toBe("BEGIN");
    expect(queries[1]?.query).toContain("INSERT INTO users");
    expect(queries[2]?.values).toEqual([user.id, 100_000_000]);
    expect(queries.at(-1)?.query).toBe("COMMIT");

    const logout = await request(app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${response.body.token}`);
    expect(logout.status).toBe(204);
  });

  it("returns a conflict for a duplicate email and rolls back the transaction", async () => {
    const queries: string[] = [];
    const pool = createPool(async (query) => {
      queries.push(query);
      if (query.includes("INSERT INTO users")) {
        throw Object.assign(new Error("duplicate key"), { code: "23505" });
      }
      return { rows: [] };
    });

    const response = await request(createApp(pool))
      .post("/api/v1/auth/register")
      .send({ email: "duplicate@tradewise.dev", displayName: "Duplicate", password: "Trader@123456" });

    expect(response.status).toBe(409);
    expect(response.body.error.code).toBe("EMAIL_ALREADY_REGISTERED");
    expect(queries).toContain("ROLLBACK");
    expect(queries).not.toContain("COMMIT");
  });

  it("rejects an incorrect password", async () => {
    const passwordHash = await bcrypt.hash("Correct@1234", 4);
    const user: TestUser = {
      id: userId,
      email: "demo@tradewise.dev",
      display_name: "Demo",
      role: "user",
      password_hash: passwordHash
    };
    const pool = createPool(async () => ({ rows: [user] }));

    const response = await request(createApp(pool))
      .post("/api/v1/auth/login")
      .send({ email: user.email, password: "Wrong@1234" });

    expect(response.status).toBe(401);
    expect(response.body.error.code).toBe("INVALID_CREDENTIALS");
  });

  it("logs in, serves the current profile, logs out, and protects authenticated routes", async () => {
    const passwordHash = await bcrypt.hash("Correct@1234", 4);
    const user: TestUser = {
      id: userId,
      email: "demo@tradewise.dev",
      display_name: "Demo",
      role: "user",
      password_hash: passwordHash
    };
    const pool = createPool(async (query) => ({
      rows: [query.includes("password_hash") ? user : {
        id: user.id,
        email: user.email,
        display_name: user.display_name,
        role: user.role,
        avatar_object_key: null
      }]
    }));
    const app = createApp(pool);
    const login = await request(app)
      .post("/api/v1/auth/login")
      .send({ email: user.email, password: "Correct@1234" });

    expect(login.status).toBe(200);
    expect(login.body.token).toEqual(expect.any(String));

    const currentUser = await request(app)
      .get("/api/v1/auth/me")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(currentUser.status).toBe(200);
    expect(currentUser.body.user).toEqual({
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      role: user.role
    });

    const logout = await request(app)
      .post("/api/v1/auth/logout")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(logout.status).toBe(204);

    const protectedProfile = await request(app).get("/api/v1/auth/me");
    expect(protectedProfile.status).toBe(401);
  });
});
