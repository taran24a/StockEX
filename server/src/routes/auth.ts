import { Router } from "express";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import type { Client as MinioClient } from "minio";
import xss from "xss";
import {
  AuthResponseSchema,
  LoginRequestSchema,
  ProfileResponseSchema,
  RegisterRequestSchema,
  UserSchema
} from "@tradewise/shared";
import type { LoginRequest, RegisterRequest } from "@tradewise/shared";
import type { Pool } from "pg";
import type { Environment } from "../config/index.js";
import { ApiError } from "../services/errors.js";
import { validatedBody, validateBody } from "../http-validation.js";
import { authenticate } from "../middleware/authenticate.js";
import { withTransaction } from "../db/transaction.js";
import { createAvatarRouter } from "./avatar.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createGoogleAuthorizationUrl, createGoogleFlowState, createGoogleOAuthClient, openGoogleFlowState, sealGoogleFlowState } from "../services/google-oauth.js";

interface UserRow {
  id: string;
  email: string;
  display_name: string;
  password_hash?: string;
  role: "user" | "admin";
  avatar_object_key?: string | null;
}

const accessTokenLifetimeSeconds = 12 * 60 * 60;

function createToken(user: UserRow, secret: string): { token: string; expiresAt: string } {
  // SYLLABUS: JWT
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + accessTokenLifetimeSeconds;
  return {
    token: jwt.sign({ role: user.role, iat: issuedAt, exp: expiresAt }, secret, { subject: user.id }),
    expiresAt: new Date(expiresAt * 1000).toISOString()
  };
}

function authResponse(user: UserRow, secret: string): unknown {
  const accessToken = createToken(user, secret);
  return AuthResponseSchema.parse({
    ...accessToken,
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      role: user.role
    }
  });
}

async function createRegisteredUser(
  pool: Pool,
  user: { email: string; displayName: string; passwordHash: string; googleSub?: string }
): Promise<UserRow> {
  return withTransaction(pool, async (client) => {
    const inserted = await client.query<UserRow>(
      user.googleSub === undefined
        ? `INSERT INTO users (email, display_name, password_hash) VALUES ($1, $2, $3)
           RETURNING id, email, display_name, role`
        : `INSERT INTO users (email, display_name, password_hash, google_sub) VALUES ($1, $2, $3, $4)
           RETURNING id, email, display_name, role`,
      user.googleSub === undefined
        ? [user.email, user.displayName, user.passwordHash]
        : [user.email, user.displayName, user.passwordHash, user.googleSub]
    );
    const createdUser = inserted.rows[0];
    if (createdUser === undefined) throw new Error("User insert returned no row");
    await client.query("INSERT INTO wallets (user_id, balance_paise) VALUES ($1, $2)", [createdUser.id, 100_000_000]);
    await client.query(
      `INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after)
       SELECT account.id, 'deposit', account.cash_balance, account.cash_balance
       FROM accounts AS account WHERE account.user_id = $1`,
      [createdUser.id]
    );
    return createdUser;
  });
}

const googleStateCookie = "tradewise.google-oauth-state";
const googleHandoffLifetimeMs = 5 * 60_000;

function readCookie(request: import("express").Request, name: string): string | null {
  const cookieHeader = request.headers.cookie;
  if (cookieHeader === undefined) return null;
  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return null; }
  }
  return null;
}

function googleCookieOptions(secure: boolean): string {
  return `Path=/api/auth/google; HttpOnly; SameSite=Lax; Max-Age=600${secure ? "; Secure" : ""}`;
}

function googleCallbackUrl(environment: Environment, error?: string, handoff?: string): string {
  const url = new URL("/auth/google/callback", environment.CLIENT_ORIGIN);
  if (error !== undefined) url.hash = new URLSearchParams({ error }).toString();
  if (handoff !== undefined) url.hash = new URLSearchParams({ handoff }).toString();
  return url.toString();
}

export function createAuthRouter(
  pool: Pool,
  environment: Environment,
  objectStorage: MinioClient,
  googleClientFactory: typeof createGoogleOAuthClient = createGoogleOAuthClient
): Router {
  const router = Router();
  const requireAuth = authenticate(environment.JWT_SECRET);
  router.use(createAvatarRouter(pool, environment, objectStorage, false));

  router.post("/register", validateBody(RegisterRequestSchema), async (_request, response) => {
    // SYLLABUS: validation
    const input = validatedBody<RegisterRequest>(response);
    // SYLLABUS: sanitization
    const displayName = xss(input.displayName, {
      whiteList: {},
      stripIgnoreTag: true,
      stripIgnoreTagBody: ["script", "style"]
    }).trim();
    if (displayName.length < 2) {
      throw new ApiError(400, "VALIDATION_ERROR", "Display name must contain at least two visible characters");
    }

    // SYLLABUS: bcrypt
    const passwordHash = await bcrypt.hash(input.password, 12);
    try {
      const user = await createRegisteredUser(pool, {
        email: input.email.toLowerCase(), displayName, passwordHash
      });
      response.status(201).json(authResponse(user, environment.JWT_SECRET));
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        throw new ApiError(409, "EMAIL_ALREADY_REGISTERED", "An account with this email already exists");
      }
      throw error;
    }
  });

  router.post("/login", validateBody(LoginRequestSchema), async (_request, response) => {
    const input = validatedBody<LoginRequest>(response);
    const result = await pool.query<UserRow>(
      `SELECT id, email, display_name, password_hash, role
       FROM users
       WHERE email = $1`,
      [input.email.toLowerCase()]
    );
    const user = result.rows[0];
    if (user?.password_hash == null || !(await bcrypt.compare(input.password, user.password_hash))) {
      throw new ApiError(401, "INVALID_CREDENTIALS", "Email or password is incorrect");
    }
    response.json(authResponse(user, environment.JWT_SECRET));
  });

  router.get("/google", (_request, response) => {
    if (!environment.GOOGLE_CLIENT_ID || !environment.GOOGLE_CLIENT_SECRET || !environment.GOOGLE_REDIRECT_URI) {
      response.redirect(302, googleCallbackUrl(environment, "not_configured"));
      return;
    }
    const flow = createGoogleFlowState();
    const client = googleClientFactory(environment.GOOGLE_CLIENT_ID, environment.GOOGLE_CLIENT_SECRET, environment.GOOGLE_REDIRECT_URI);
    response.setHeader("Set-Cookie", `${googleStateCookie}=${encodeURIComponent(sealGoogleFlowState(flow, environment.JWT_SECRET))}; ${googleCookieOptions(new URL(environment.GOOGLE_REDIRECT_URI).protocol === "https:")}`);
    response.setHeader("Cache-Control", "no-store");
    response.redirect(302, createGoogleAuthorizationUrl(client, flow));
  });

  router.get("/google/callback", async (request, response) => {
    const clearCookie = `${googleStateCookie}=; ${googleCookieOptions(new URL(environment.GOOGLE_REDIRECT_URI).protocol === "https:").replace("Max-Age=600", "Max-Age=0")}`;
    response.setHeader("Set-Cookie", clearCookie);
    response.setHeader("Cache-Control", "no-store");
    const stateQuery = typeof request.query.state === "string" ? request.query.state : "";
    const flow = openGoogleFlowState(readCookie(request, googleStateCookie) ?? "", environment.JWT_SECRET);
    const stateBytes = Buffer.from(stateQuery);
    const expectedStateBytes = flow === null ? Buffer.alloc(0) : Buffer.from(flow.state);
    if (flow === null || stateBytes.length !== expectedStateBytes.length || !timingSafeEqual(stateBytes, expectedStateBytes)) {
      response.redirect(303, googleCallbackUrl(environment, "state_invalid"));
      return;
    }
    if (typeof request.query.error === "string") {
      response.redirect(303, googleCallbackUrl(environment, "cancelled"));
      return;
    }
    const code = typeof request.query.code === "string" ? request.query.code : "";
    if (!code || code.length > 2048) {
      response.redirect(303, googleCallbackUrl(environment, "provider_error"));
      return;
    }
    try {
      const oauth = googleClientFactory(environment.GOOGLE_CLIENT_ID, environment.GOOGLE_CLIENT_SECRET, environment.GOOGLE_REDIRECT_URI);
      const { tokens } = await oauth.getToken({ code, codeVerifier: flow.codeVerifier });
      const idToken = tokens.id_token;
      if (idToken == null) throw new Error("No ID token returned");
      const ticket = await oauth.verifyIdToken({ idToken, audience: environment.GOOGLE_CLIENT_ID }) as unknown as import("google-auth-library").LoginTicket;
      const claims = ticket.getPayload();
      if (claims === undefined || claims.iss !== "https://accounts.google.com" || claims.aud !== environment.GOOGLE_CLIENT_ID ||
          typeof claims.exp !== "number" || claims.exp <= Date.now() / 1000 || claims.nonce !== flow.nonce ||
          claims.email_verified !== true || typeof claims.email !== "string" || typeof claims.sub !== "string" ||
          typeof claims.name !== "string") {
        throw new Error("Google identity claims did not satisfy policy");
      }
      const email = claims.email.toLowerCase();
      const linked = await pool.query<UserRow>("SELECT id, email, display_name, role FROM users WHERE google_sub = $1", [claims.sub]);
      let user = linked.rows[0];
      if (user === undefined) {
        const emailOwner = await pool.query("SELECT id FROM users WHERE email = $1", [email]);
        if (emailOwner.rows.length > 0) {
          response.redirect(303, googleCallbackUrl(environment, "account_link_required"));
          return;
        }
        const displayName = xss(claims.name, { whiteList: {}, stripIgnoreTag: true, stripIgnoreTagBody: ["script", "style"] }).trim().slice(0, 60) || "Google user";
        const passwordHash = await bcrypt.hash(randomBytes(32).toString("hex"), 12);
        try {
          user = await createRegisteredUser(pool, { email, displayName, passwordHash, googleSub: claims.sub });
        } catch (error) {
          if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
            response.redirect(303, googleCallbackUrl(environment, "account_link_required"));
            return;
          }
          throw error;
        }
      }
      if (user === undefined) throw new Error("Google user resolution failed");
      const handoff = randomBytes(32).toString("base64url");
      const handoffHash = createHash("sha256").update(handoff).digest("hex");
      await pool.query(
        "INSERT INTO google_oauth_handoffs (code_hash, user_id, expires_at) VALUES ($1, $2, $3)",
        [handoffHash, user.id, new Date(Date.now() + googleHandoffLifetimeMs)]
      );
      response.redirect(303, googleCallbackUrl(environment, undefined, handoff));
    } catch {
      response.redirect(303, googleCallbackUrl(environment, "provider_error"));
    }
  });

  router.post("/google/exchange", async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    if (request.get("origin") !== environment.CLIENT_ORIGIN) {
      throw new ApiError(403, "ORIGIN_NOT_ALLOWED", "This origin is not allowed");
    }
    const handoff = typeof request.body?.handoff === "string" ? request.body.handoff : "";
    if (!/^[A-Za-z0-9_-]{40,64}$/.test(handoff)) throw new ApiError(400, "INVALID_GOOGLE_HANDOFF", "Google sign-in could not be completed");
    const handoffHash = createHash("sha256").update(handoff).digest("hex");
    const consumed = await pool.query<{ user_id: string }>(
      "DELETE FROM google_oauth_handoffs WHERE code_hash = $1 AND expires_at > now() RETURNING user_id",
      [handoffHash]
    );
    const userId = consumed.rows[0]?.user_id;
    if (userId === undefined) throw new ApiError(401, "GOOGLE_HANDOFF_EXPIRED", "Google sign-in has expired. Please try again.");
    const result = await pool.query<UserRow>("SELECT id, email, display_name, role FROM users WHERE id = $1", [userId]);
    const user = result.rows[0];
    if (user === undefined) throw new ApiError(401, "GOOGLE_HANDOFF_EXPIRED", "Google sign-in has expired. Please try again.");
    response.setHeader("Cache-Control", "no-store");
    response.json(authResponse(user, environment.JWT_SECRET));
  });

  router.get("/me", requireAuth, async (request, response) => {
    const result = await pool.query<UserRow>(
      "SELECT id, email, display_name, role, avatar_object_key FROM users WHERE id = $1",
      [request.auth?.id]
    );
    const user = result.rows[0];
    if (user === undefined) {
      throw new ApiError(401, "UNAUTHORIZED", "The authenticated account no longer exists");
    }
    const avatarUrl = user.avatar_object_key === undefined || user.avatar_object_key === null
      ? null
      : await objectStorage.presignedGetObject(environment.MINIO_BUCKET, user.avatar_object_key, 15 * 60);
    response.json(ProfileResponseSchema.parse({
      user: UserSchema.parse({
        id: user.id,
        email: user.email,
        displayName: user.display_name,
        role: user.role
      }),
      avatarUrl
    }));
  });

  router.post("/logout", requireAuth, (_request, response) => {
    response.sendStatus(204);
  });

  return router;
}
