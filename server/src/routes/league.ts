import { Router } from "express";
import rateLimit from "express-rate-limit";
import {
  CreateLeagueChallengeRequestSchema,
  LeagueChallengeLeaderboardResponseSchema,
  LeagueChallengeSchema,
  LeagueChallengesResponseSchema,
  LeagueResponseSchema,
  TradeQuerySchema
} from "@tradewise/shared";
import type { TradeQuery } from "@tradewise/shared";
import type { Pool } from "pg";
import { databaseInteger } from "../db/values.js";
import { validateBody, validateParams, validateQuery, validatedBody, validatedParams, validatedQuery } from "../http-validation.js";
import { authenticate, requireRole } from "../middleware/authenticate.js";
import { ConflictError, ForbiddenError, NotFoundError, UnprocessableEntityError } from "../services/errors.js";
import { z } from "zod";

interface LeagueEntryRow {
  rank: string | number;
  display_name: string;
  current_equity_paise: string | number;
  return_pct: string | number;
  max_drawdown_pct: string | number;
  risk_adjusted_score: string | number;
  updated_at: Date;
}

const ChallengeParamsSchema = z.object({ challengeId: z.uuid() });
const ChallengeRowSchema = z.object({
  id: z.uuid(), name: z.string(), description: z.string(), starts_at: z.union([z.date(), z.iso.datetime()]),
  ends_at: z.union([z.date(), z.iso.datetime()]), activated_at: z.union([z.date(), z.iso.datetime()]).nullable(),
  completed_at: z.union([z.date(), z.iso.datetime()]).nullable(), status: z.enum(["scheduled", "active", "completed"]),
  created_by: z.uuid(), participant_count: z.union([z.string(), z.number()]), entry_id: z.uuid().nullable(),
  disqualified_at: z.union([z.date(), z.iso.datetime()]).nullable()
});
const ChallengeEntryRowSchema = z.object({
  rank: z.union([z.string(), z.number()]), display_name: z.string(), current_equity_paise: z.union([z.string(), z.number()]).nullable(),
  return_pct: z.union([z.string(), z.number()]).nullable(), max_drawdown_pct: z.union([z.string(), z.number()]).nullable(),
  risk_adjusted_score: z.union([z.string(), z.number()]).nullable(), disqualified: z.boolean()
});
const botEmail = "liquidity-bot@tradewise.internal";

function iso(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function mapChallenge(rowValue: unknown, userId: string, role: "user" | "admin") {
  const row = ChallengeRowSchema.parse(rowValue);
  const startsAt = new Date(row.starts_at).toISOString();
  const canEnter = row.status === "scheduled" && Date.parse(startsAt) > Date.now();
  const entryStatus = row.entry_id === null ? "not_joined" : row.disqualified_at === null ? "joined" : "disqualified";
  return LeagueChallengeSchema.parse({
    id: row.id,
    name: row.name,
    description: row.description,
    startsAt,
    endsAt: new Date(row.ends_at).toISOString(),
    activatedAt: iso(row.activated_at),
    completedAt: iso(row.completed_at),
    status: row.status,
    participantCount: databaseInteger(row.participant_count, "challenge participant count"),
    entryStatus,
    canJoin: role === "user" && row.created_by !== userId && row.entry_id === null && canEnter,
    canLeave: role === "user" && entryStatus === "joined" && canEnter
  });
}

function validateSchedule(startsAt: string, endsAt: string): void {
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  const now = Date.now();
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (start < now + 5 * minute || start > now + 90 * day) {
    throw new UnprocessableEntityError("Challenge start must be at least 5 minutes and no more than 90 days away", "INVALID_CHALLENGE_START");
  }
  if (end < start + hour || end > start + 30 * day) {
    throw new UnprocessableEntityError("Challenge duration must be between 1 hour and 30 days", "INVALID_CHALLENGE_DURATION");
  }
}

export function createLeagueRouter(pool: Pool, secret: string): Router {
  const router = Router();
  router.use(authenticate(secret));
  const challengeWriteLimiter = rateLimit({
    windowMs: 60_000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (request) => request.auth!.id
  });

  router.get("/challenges", challengeWriteLimiter, async (request, response) => {
    const result = await pool.query(
      `SELECT challenge.id, challenge.name, challenge.description, challenge.starts_at, challenge.ends_at,
              challenge.activated_at, challenge.completed_at, challenge.status, challenge.created_by,
              (SELECT COUNT(*) FROM trading_challenge_entries AS entry
               JOIN accounts AS participant ON participant.id = entry.account_id
               JOIN users AS participant_user ON participant_user.id = participant.user_id
               WHERE entry.challenge_id = challenge.id AND participant_user.email <> $2) AS participant_count,
              own_entry.id AS entry_id, own_entry.disqualified_at
       FROM trading_challenges AS challenge
       LEFT JOIN accounts AS viewer_account ON viewer_account.user_id = $1
       LEFT JOIN trading_challenge_entries AS own_entry
         ON own_entry.challenge_id = challenge.id AND own_entry.account_id = viewer_account.id
       ORDER BY CASE challenge.status WHEN 'scheduled' THEN 0 WHEN 'active' THEN 1 ELSE 2 END,
                challenge.starts_at DESC, challenge.id` ,
      [request.auth!.id, botEmail]
    );
    response.json(LeagueChallengesResponseSchema.parse({
      challenges: result.rows.map((row) => mapChallenge(row, request.auth!.id, request.auth!.role))
    }));
  });

  router.post("/challenges", requireRole("admin"), challengeWriteLimiter,
    validateBody(CreateLeagueChallengeRequestSchema), async (request, response) => {
      const input = validatedBody<z.infer<typeof CreateLeagueChallengeRequestSchema>>(response);
      validateSchedule(input.startsAt, input.endsAt);
      const result = await pool.query(
        `INSERT INTO trading_challenges (name, description, starts_at, ends_at, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, description, starts_at, ends_at, activated_at, completed_at, status, created_by,
                   0::bigint AS participant_count, NULL::uuid AS entry_id, NULL::timestamptz AS disqualified_at`,
        [input.name, input.description, input.startsAt, input.endsAt, request.auth!.id]
      );
      response.status(201).json(mapChallenge(result.rows[0], request.auth!.id, request.auth!.role));
    }
  );

  router.post("/challenges/:challengeId/join", challengeWriteLimiter, validateParams(ChallengeParamsSchema), async (request, response) => {
    const { challengeId } = validatedParams<z.infer<typeof ChallengeParamsSchema>>(response);
    if (request.auth!.role !== "user") throw new ForbiddenError("Only regular trader accounts can enter challenges");
    const challengeResult = await pool.query<{ status: string; starts_at: Date; created_by: string }>(
      "SELECT status, starts_at, created_by FROM trading_challenges WHERE id = $1",
      [challengeId]
    );
    const challenge = challengeResult.rows[0];
    if (challenge === undefined) throw new NotFoundError("Challenge was not found");
    if (challenge.created_by === request.auth!.id) throw new ForbiddenError("Challenge creators cannot enter their own challenge");
    if (challenge.status !== "scheduled" || challenge.starts_at.getTime() <= Date.now()) {
      throw new ConflictError("Enrollment is closed for this challenge", "CHALLENGE_ENROLLMENT_CLOSED");
    }
    let inserted;
    try {
      inserted = await pool.query(
        `INSERT INTO trading_challenge_entries (challenge_id, account_id)
         SELECT challenge.id, account.id
         FROM trading_challenges AS challenge
         JOIN accounts AS account ON account.user_id = $2
         JOIN users ON users.id = account.user_id
         WHERE challenge.id = $1 AND challenge.status = 'scheduled' AND challenge.starts_at > now()
           AND challenge.created_by <> $2 AND users.role = 'user' AND users.email <> $3
         RETURNING id`,
        [challengeId, request.auth!.id, botEmail]
      );
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
        throw new ConflictError("You already have an entry in this challenge", "CHALLENGE_ALREADY_JOINED");
      }
      throw error;
    }
    if (inserted.rows[0] === undefined) throw new ConflictError("Challenge enrollment closed before the entry was saved", "CHALLENGE_ENROLLMENT_CLOSED");
    response.status(201).json({ joined: true });
  });

  router.delete("/challenges/:challengeId/join", challengeWriteLimiter, validateParams(ChallengeParamsSchema), async (request, response) => {
    const { challengeId } = validatedParams<z.infer<typeof ChallengeParamsSchema>>(response);
    if (request.auth!.role !== "user") throw new ForbiddenError("Only regular trader accounts can leave challenges");
    const deleted = await pool.query(
      `DELETE FROM trading_challenge_entries AS entry
       USING trading_challenges AS challenge, accounts AS account
       WHERE entry.challenge_id = challenge.id AND entry.account_id = account.id
         AND challenge.id = $1 AND account.user_id = $2
         AND challenge.status = 'scheduled' AND challenge.starts_at > now()
       RETURNING entry.id`,
      [challengeId, request.auth!.id]
    );
    if (deleted.rows[0] === undefined) {
      const exists = await pool.query<{ status: string; starts_at: Date }>(
        "SELECT status, starts_at FROM trading_challenges WHERE id = $1", [challengeId]
      );
      if (exists.rows[0] === undefined) throw new NotFoundError("Challenge was not found");
      if (exists.rows[0].status !== "scheduled" || exists.rows[0].starts_at.getTime() <= Date.now()) {
        throw new ConflictError("Entries cannot be changed after challenge activation", "CHALLENGE_ENROLLMENT_CLOSED");
      }
      throw new NotFoundError("Challenge entry was not found");
    }
    response.status(204).end();
  });

  router.get("/challenges/:challengeId/leaderboard", challengeWriteLimiter,
    validateParams(ChallengeParamsSchema), validateQuery(TradeQuerySchema), async (request, response) => {
      const { challengeId } = validatedParams<z.infer<typeof ChallengeParamsSchema>>(response);
      const { limit, offset } = validatedQuery<TradeQuery>(response);
      const [challengeResult, entriesResult, countResult] = await Promise.all([
        pool.query(
          `SELECT challenge.id, challenge.name, challenge.description, challenge.starts_at, challenge.ends_at,
                  challenge.activated_at, challenge.completed_at, challenge.status, challenge.created_by,
                  (SELECT COUNT(*) FROM trading_challenge_entries AS entry
                   JOIN accounts AS participant ON participant.id = entry.account_id
                   JOIN users AS participant_user ON participant_user.id = participant.user_id
                   WHERE entry.challenge_id = challenge.id AND participant_user.email <> $2) AS participant_count,
                  own_entry.id AS entry_id, own_entry.disqualified_at
           FROM trading_challenges AS challenge
           LEFT JOIN accounts AS viewer_account ON viewer_account.user_id = $3
           LEFT JOIN trading_challenge_entries AS own_entry
             ON own_entry.challenge_id = challenge.id AND own_entry.account_id = viewer_account.id
           WHERE challenge.id = $1`,
          [challengeId, botEmail, request.auth!.id]
        ),
        pool.query(
          `WITH ranked AS (
             SELECT ROW_NUMBER() OVER (
               ORDER BY entry.risk_adjusted_score DESC, entry.return_pct DESC,
                        entry.max_drawdown_pct ASC, entry.account_id ASC
             ) AS rank, users.display_name, entry.current_equity_paise, entry.return_pct,
                    entry.max_drawdown_pct, entry.risk_adjusted_score, false AS disqualified
             FROM trading_challenge_entries AS entry
             JOIN accounts AS account ON account.id = entry.account_id
             JOIN users ON users.id = account.user_id
             WHERE entry.challenge_id = $1 AND entry.disqualified_at IS NULL
               AND entry.starting_equity_paise IS NOT NULL AND users.email <> $4
           )
           SELECT rank, display_name, current_equity_paise, return_pct, max_drawdown_pct, risk_adjusted_score, disqualified
           FROM ranked ORDER BY rank LIMIT $2 OFFSET $3`,
          [challengeId, limit, offset, botEmail]
        ),
        pool.query<{ total: string | number }>(
          `SELECT COUNT(*)::bigint AS total FROM trading_challenge_entries AS entry
           JOIN accounts AS account ON account.id = entry.account_id
           JOIN users ON users.id = account.user_id
           WHERE entry.challenge_id = $1 AND entry.disqualified_at IS NULL
             AND entry.starting_equity_paise IS NOT NULL AND users.email <> $2`,
          [challengeId, botEmail]
        )
      ]);
      const challengeRow = challengeResult.rows[0];
      if (challengeRow === undefined) throw new NotFoundError("Challenge was not found");
      response.json(LeagueChallengeLeaderboardResponseSchema.parse({
        challenge: mapChallenge(challengeRow, request.auth!.id, request.auth!.role),
        entries: entriesResult.rows.map((value) => {
          const row = ChallengeEntryRowSchema.parse(value);
          return {
            rank: databaseInteger(row.rank, "challenge rank"),
            displayName: row.display_name,
            currentEquityPaise: row.current_equity_paise === null ? null : databaseInteger(row.current_equity_paise, "challenge equity"),
            returnPct: row.return_pct === null ? null : Number(row.return_pct),
            maxDrawdownPct: row.max_drawdown_pct === null ? null : Number(row.max_drawdown_pct),
            riskAdjustedScore: row.risk_adjusted_score === null ? null : Number(row.risk_adjusted_score),
            disqualified: row.disqualified
          };
        }),
        pagination: { limit, offset, total: databaseInteger(countResult.rows[0]?.total ?? 0, "challenge entries") }
      }));
    }
  );
  router.get(
    "/",
    rateLimit({
      windowMs: 60_000,
      limit: 60,
      standardHeaders: "draft-8",
      legacyHeaders: false,
      keyGenerator: (request) => request.auth!.id
    }),
    validateQuery(TradeQuerySchema),
    async (_request, response) => {
      const { limit, offset } = validatedQuery<TradeQuery>(response);
      const [entriesResult, countResult] = await Promise.all([
        pool.query<LeagueEntryRow>(
          `WITH ranked AS (
             SELECT ROW_NUMBER() OVER (
                      ORDER BY ranking.risk_adjusted_score DESC, ranking.return_pct DESC,
                               ranking.max_drawdown_pct ASC, ranking.account_id ASC
                    ) AS rank,
                    users.display_name, ranking.current_equity_paise, ranking.return_pct,
                    ranking.max_drawdown_pct, ranking.risk_adjusted_score, ranking.updated_at
             FROM league_rankings AS ranking
             JOIN accounts AS account ON account.id = ranking.account_id
             JOIN users ON users.id = account.user_id
             WHERE users.email <> 'liquidity-bot@tradewise.internal'
           )
           SELECT rank, display_name, current_equity_paise, return_pct,
                  max_drawdown_pct, risk_adjusted_score, updated_at
           FROM ranked
           ORDER BY rank
           LIMIT $1 OFFSET $2`,
          [limit, offset]
        ),
        pool.query<{ total: string | number }>(
          `SELECT COUNT(*)::bigint AS total
           FROM league_rankings AS ranking
           JOIN accounts AS account ON account.id = ranking.account_id
           JOIN users ON users.id = account.user_id
           WHERE users.email <> 'liquidity-bot@tradewise.internal'`
        )
      ]);
      response.json(LeagueResponseSchema.parse({
        entries: entriesResult.rows.map((row) => ({
          rank: databaseInteger(row.rank, "leaderboard rank"),
          displayName: row.display_name,
          currentEquityPaise: databaseInteger(row.current_equity_paise, "leaderboard equity"),
          returnPct: Number(row.return_pct),
          maxDrawdownPct: Number(row.max_drawdown_pct),
          riskAdjustedScore: Number(row.risk_adjusted_score),
          updatedAt: row.updated_at.toISOString()
        })),
        pagination: {
          limit,
          offset,
          total: databaseInteger(countResult.rows[0]?.total ?? 0, "leaderboard size")
        }
      }));
    }
  );
  return router;
}
