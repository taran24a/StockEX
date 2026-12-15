import { Router } from "express";
import {
  CreateWatchlistRequestSchema,
  CreateWatchlistPriceAlertRequestSchema,
  WatchlistDetailSchema,
  WatchlistPriceAlertSchema,
  WatchlistPriceAlertsResponseSchema,
  WatchlistsResponseSchema,
  UpdateWatchlistRequestSchema,
  UpdateWatchlistPriceAlertRequestSchema
} from "@tradewise/shared";
import type { Pool } from "pg";
import { databaseInteger } from "../db/values.js";
import { validateBody, validateParams, validatedBody, validatedParams } from "../http-validation.js";
import { authenticate } from "../middleware/authenticate.js";
import { ConflictError, NotFoundError, UnprocessableEntityError } from "../services/errors.js";
import { z } from "zod";

const WatchlistParamsSchema = z.object({ watchlistId: z.uuid() });
const WatchlistInstrumentParamsSchema = WatchlistParamsSchema.extend({
  symbol: z.string().regex(/^[A-Z][A-Z0-9.-]{0,31}$/)
});
const WatchlistAlertParamsSchema = WatchlistParamsSchema.extend({ alertId: z.uuid() });

interface WatchlistRow {
  id: string;
  account_id: string;
  name: string;
  created_at: Date;
  updated_at: Date;
}

interface WatchlistInstrumentRow {
  symbol: string;
  name: string;
  last_price: string | number;
}

interface WatchlistPriceAlertRow {
  id: string;
  watchlist_id: string;
  watchlist_name: string;
  symbol: string;
  instrument_name: string;
  condition: "above" | "below";
  target_price_paise: string | number;
  enabled: boolean;
  triggered_at: Date | null;
  triggered_price_paise: string | number | null;
  created_at: Date;
}

const watchlistPriceAlertSelect = `
  SELECT alert.id, alert.watchlist_id, watchlist.name AS watchlist_name,
         instrument.symbol, instrument.name AS instrument_name, alert.condition,
         alert.target_price_paise, alert.enabled, alert.triggered_at,
         alert.triggered_price_paise, alert.created_at
  FROM watchlist_price_alerts AS alert
  JOIN watchlists AS watchlist ON watchlist.id = alert.watchlist_id
  JOIN accounts AS account ON account.id = watchlist.account_id
  JOIN instruments AS instrument ON instrument.id = alert.instrument_id`;

function mapPriceAlert(row: WatchlistPriceAlertRow) {
  return WatchlistPriceAlertSchema.parse({
    id: row.id,
    watchlistId: row.watchlist_id,
    watchlistName: row.watchlist_name,
    symbol: row.symbol,
    instrumentName: row.instrument_name,
    condition: row.condition,
    targetPricePaise: databaseInteger(row.target_price_paise, "alert target price"),
    enabled: row.enabled,
    triggeredAt: row.triggered_at?.toISOString() ?? null,
    triggeredPricePaise: row.triggered_price_paise === null
      ? null
      : databaseInteger(row.triggered_price_paise, "alert trigger price"),
    createdAt: row.created_at.toISOString()
  });
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

export function createWatchlistsRouter(pool: Pool, secret: string): Router {
  const router = Router();
  const requireAuth = authenticate(secret);

  async function ownedWatchlist(userId: string, id: string): Promise<WatchlistRow> {
    const result = await pool.query<WatchlistRow>(
      `SELECT watchlists.id, watchlists.account_id, watchlists.name,
              watchlists.created_at, watchlists.updated_at
       FROM watchlists
       JOIN accounts ON accounts.id = watchlists.account_id
       WHERE watchlists.id = $1 AND accounts.user_id = $2`,
      [id, userId]
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new NotFoundError("Watchlist was not found");
    }
    return row;
  }

  async function details(row: WatchlistRow) {
    const instruments = await pool.query<WatchlistInstrumentRow>(
      `SELECT instruments.symbol, instruments.name, instruments.last_price
       FROM watchlist_items
       JOIN instruments ON instruments.id = watchlist_items.instrument_id
       WHERE watchlist_items.watchlist_id = $1 ORDER BY instruments.symbol`,
      [row.id]
    );
    return WatchlistDetailSchema.parse({
      id: row.id,
      name: row.name,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      instruments: instruments.rows.map((instrument) => ({
        symbol: instrument.symbol,
        name: instrument.name,
        pricePaise: databaseInteger(instrument.last_price, "watchlist instrument price")
      }))
    });
  }

  async function ownedPriceAlert(userId: string, watchlistId: string, alertId: string): Promise<WatchlistPriceAlertRow> {
    const result = await pool.query<WatchlistPriceAlertRow>(
      `${watchlistPriceAlertSelect}
       WHERE alert.id = $1 AND alert.watchlist_id = $2 AND account.user_id = $3`,
      [alertId, watchlistId, userId]
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new NotFoundError("Watchlist price alert was not found");
    }
    return row;
  }

  router.get("/", requireAuth, async (request, response) => {
    const result = await pool.query<WatchlistRow>(
      `SELECT watchlists.id, watchlists.account_id, watchlists.name,
              watchlists.created_at, watchlists.updated_at
       FROM watchlists
       JOIN accounts ON accounts.id = watchlists.account_id
       WHERE accounts.user_id = $1 ORDER BY watchlists.created_at, watchlists.id`,
      [request.auth?.id]
    );
    response.json(WatchlistsResponseSchema.parse({
      watchlists: await Promise.all(result.rows.map(details))
    }));
  });

  router.get("/alerts", requireAuth, async (request, response) => {
    const result = await pool.query<WatchlistPriceAlertRow>(
      `${watchlistPriceAlertSelect}
       WHERE account.user_id = $1
       ORDER BY alert.created_at DESC, alert.id DESC`,
      [request.auth!.id]
    );
    response.json(WatchlistPriceAlertsResponseSchema.parse({ alerts: result.rows.map(mapPriceAlert) }));
  });

  router.post(
    "/:watchlistId/alerts",
    requireAuth,
    validateParams(WatchlistParamsSchema),
    validateBody(CreateWatchlistPriceAlertRequestSchema),
    async (request, response) => {
      const { watchlistId } = validatedParams<z.infer<typeof WatchlistParamsSchema>>(response);
      const input = validatedBody<z.infer<typeof CreateWatchlistPriceAlertRequestSchema>>(response);
      await ownedWatchlist(request.auth!.id, watchlistId);
      try {
        const inserted = await pool.query<{ id: string }>(
          `INSERT INTO watchlist_price_alerts (watchlist_id, instrument_id, condition, target_price_paise)
           SELECT item.watchlist_id, item.instrument_id, $4, $5
           FROM watchlist_items AS item
           JOIN instruments AS instrument ON instrument.id = item.instrument_id
           WHERE item.watchlist_id = $1 AND instrument.symbol = $2
             AND EXISTS (
               SELECT 1 FROM watchlists AS watchlist
               JOIN accounts AS account ON account.id = watchlist.account_id
               WHERE watchlist.id = item.watchlist_id AND account.user_id = $3
             )
           RETURNING id`,
          [watchlistId, input.symbol, request.auth!.id, input.condition, input.targetPricePaise]
        );
        const id = inserted.rows[0]?.id;
        if (id === undefined) {
          throw new UnprocessableEntityError("Choose an instrument that is in this watchlist", "INSTRUMENT_NOT_WATCHLISTED");
        }
        response.status(201).json(mapPriceAlert(await ownedPriceAlert(request.auth!.id, watchlistId, id)));
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictError("An enabled alert already exists for this watchlist item and price condition", "WATCHLIST_ALERT_DUPLICATE");
        }
        throw error;
      }
    }
  );

  router.patch(
    "/:watchlistId/alerts/:alertId",
    requireAuth,
    validateParams(WatchlistAlertParamsSchema),
    validateBody(UpdateWatchlistPriceAlertRequestSchema),
    async (request, response) => {
      const { watchlistId, alertId } = validatedParams<z.infer<typeof WatchlistAlertParamsSchema>>(response);
      const { enabled } = validatedBody<z.infer<typeof UpdateWatchlistPriceAlertRequestSchema>>(response);
      await ownedWatchlist(request.auth!.id, watchlistId);
      try {
        const updated = await pool.query(
          `UPDATE watchlist_price_alerts AS alert
           SET enabled = $3
           WHERE alert.id = $1 AND alert.watchlist_id = $2 AND alert.triggered_at IS NULL
           RETURNING alert.id`,
          [alertId, watchlistId, enabled]
        );
        if (updated.rowCount === 0) {
          const existing = await ownedPriceAlert(request.auth!.id, watchlistId, alertId);
          if (existing.triggered_at !== null) {
            throw new ConflictError("A triggered alert is complete; create a new alert to watch this price again", "WATCHLIST_ALERT_ALREADY_TRIGGERED");
          }
          throw new NotFoundError("Watchlist price alert was not found");
        }
        response.json(mapPriceAlert(await ownedPriceAlert(request.auth!.id, watchlistId, alertId)));
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictError("An enabled alert already exists for this watchlist item and price condition", "WATCHLIST_ALERT_DUPLICATE");
        }
        throw error;
      }
    }
  );

  router.delete(
    "/:watchlistId/alerts/:alertId",
    requireAuth,
    validateParams(WatchlistAlertParamsSchema),
    async (request, response) => {
      const { watchlistId, alertId } = validatedParams<z.infer<typeof WatchlistAlertParamsSchema>>(response);
      await ownedPriceAlert(request.auth!.id, watchlistId, alertId);
      await pool.query(
        "DELETE FROM watchlist_price_alerts WHERE id = $1 AND watchlist_id = $2",
        [alertId, watchlistId]
      );
      response.status(204).end();
    }
  );

  router.post("/", requireAuth, validateBody(CreateWatchlistRequestSchema), async (request, response) => {
    const { name } = validatedBody<z.infer<typeof CreateWatchlistRequestSchema>>(response);
    try {
      const result = await pool.query<WatchlistRow>(
        `INSERT INTO watchlists (account_id, name)
         SELECT id, $2 FROM accounts WHERE user_id = $1
         RETURNING id, account_id, name, created_at, updated_at`,
        [request.auth?.id, name]
      );
      const row = result.rows[0];
      if (row === undefined) {
        throw new NotFoundError("Trading account was not found");
      }
      response.status(201).json(await details(row));
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ConflictError("A watchlist with this name already exists", "WATCHLIST_NAME_CONFLICT");
      }
      throw error;
    }
  });

  router.get("/:watchlistId", requireAuth, validateParams(WatchlistParamsSchema), async (request, response) => {
    const { watchlistId } = validatedParams<z.infer<typeof WatchlistParamsSchema>>(response);
    const row = await ownedWatchlist(request.auth!.id, watchlistId);
    response.json(await details(row));
  });

  router.patch(
    "/:watchlistId",
    requireAuth,
    validateParams(WatchlistParamsSchema),
    validateBody(UpdateWatchlistRequestSchema),
    async (request, response) => {
      const { watchlistId } = validatedParams<z.infer<typeof WatchlistParamsSchema>>(response);
      const { name } = validatedBody<z.infer<typeof UpdateWatchlistRequestSchema>>(response);
      await ownedWatchlist(request.auth!.id, watchlistId);
      try {
        const result = await pool.query<WatchlistRow>(
          `UPDATE watchlists SET name = $3, updated_at = now()
           FROM accounts
           WHERE watchlists.id = $1 AND accounts.id = watchlists.account_id AND accounts.user_id = $2
           RETURNING watchlists.id, watchlists.account_id, watchlists.name,
                     watchlists.created_at, watchlists.updated_at`,
          [watchlistId, request.auth!.id, name]
        );
        const row = result.rows[0];
        if (row === undefined) {
          throw new NotFoundError("Watchlist was not found");
        }
        response.json(await details(row));
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new ConflictError("A watchlist with this name already exists", "WATCHLIST_NAME_CONFLICT");
        }
        throw error;
      }
    }
  );

  router.delete("/:watchlistId", requireAuth, validateParams(WatchlistParamsSchema), async (request, response) => {
    const { watchlistId } = validatedParams<z.infer<typeof WatchlistParamsSchema>>(response);
    await ownedWatchlist(request.auth!.id, watchlistId);
    await pool.query(
      `DELETE FROM watchlists USING accounts
       WHERE watchlists.id = $1 AND accounts.id = watchlists.account_id AND accounts.user_id = $2`,
      [watchlistId, request.auth!.id]
    );
    response.status(204).end();
  });

  router.post(
    "/:watchlistId/instruments/:symbol",
    requireAuth,
    validateParams(WatchlistInstrumentParamsSchema),
    async (request, response) => {
      const { watchlistId, symbol } = validatedParams<z.infer<typeof WatchlistInstrumentParamsSchema>>(response);
      await ownedWatchlist(request.auth!.id, watchlistId);
      const result = await pool.query(
        `INSERT INTO watchlist_items (watchlist_id, instrument_id)
         SELECT $1, id FROM instruments WHERE symbol = $2
         ON CONFLICT (watchlist_id, instrument_id) DO NOTHING`,
        [watchlistId, symbol]
      );
      if (result.rowCount === 0) {
        const instrument = await pool.query("SELECT 1 FROM instruments WHERE symbol = $1", [symbol]);
        if (instrument.rowCount === 0) {
          throw new NotFoundError("Instrument was not found");
        }
      }
      response.json(await details(await ownedWatchlist(request.auth!.id, watchlistId)));
    }
  );

  router.delete(
    "/:watchlistId/instruments/:symbol",
    requireAuth,
    validateParams(WatchlistInstrumentParamsSchema),
    async (request, response) => {
      const { watchlistId, symbol } = validatedParams<z.infer<typeof WatchlistInstrumentParamsSchema>>(response);
      await ownedWatchlist(request.auth!.id, watchlistId);
      await pool.query(
        `DELETE FROM watchlist_items
         USING instruments
         WHERE watchlist_items.watchlist_id = $1
           AND watchlist_items.instrument_id = instruments.id
           AND instruments.symbol = $2`,
        [watchlistId, symbol]
      );
      response.status(204).end();
    }
  );

  return router;
}
