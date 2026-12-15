import type { Pool } from "pg";
import type { Quote, WatchlistPriceAlertCondition } from "@tradewise/shared";
import { databaseInteger } from "../db/values.js";

export interface TriggeredWatchlistPriceAlert {
  userId: string;
  alertId: string;
  watchlistId: string;
  symbol: string;
  condition: WatchlistPriceAlertCondition;
  targetPricePaise: number;
  triggeredPricePaise: number;
  triggeredAt: string;
}

interface TriggeredWatchlistPriceAlertRow extends Omit<TriggeredWatchlistPriceAlert,
  "targetPricePaise" | "triggeredPricePaise" | "triggeredAt"> {
  targetPricePaise: string | number;
  triggeredPricePaise: string | number;
  triggeredAt: Date | string;
}

// This single UPDATE is the trigger's compare-and-set. PostgreSQL row locks serialize concurrent
// tickers; after the first update, later statements no longer match enabled=true/triggered_at IS NULL.
export async function evaluateWatchlistPriceAlerts(
  pool: Pool,
  quotes: readonly Quote[]
): Promise<TriggeredWatchlistPriceAlert[]> {
  const latestBySymbol = new Map<string, Quote>();
  for (const quote of quotes) {
    const current = latestBySymbol.get(quote.symbol);
    if (current === undefined || Date.parse(quote.updatedAt) >= Date.parse(current.updatedAt)) {
      latestBySymbol.set(quote.symbol, quote);
    }
  }
  const latest = [...latestBySymbol.values()];
  if (latest.length === 0) {
    return [];
  }

  const result = await pool.query<TriggeredWatchlistPriceAlertRow>(
    `WITH feed AS (
       SELECT * FROM unnest($1::text[], $2::numeric[], $3::timestamptz[])
         AS quote(symbol, price_paise, updated_at)
     )
     UPDATE watchlist_price_alerts AS alert
     SET enabled = false,
         triggered_at = quote.updated_at,
         triggered_price_paise = quote.price_paise
     FROM feed AS quote, instruments AS instrument, watchlists AS watchlist, accounts AS account
     WHERE instrument.symbol = quote.symbol
       AND alert.instrument_id = instrument.id
       AND watchlist.id = alert.watchlist_id
       AND account.id = watchlist.account_id
       AND alert.enabled = true
       AND alert.triggered_at IS NULL
       AND ((alert.condition = 'above' AND quote.price_paise >= alert.target_price_paise)
         OR (alert.condition = 'below' AND quote.price_paise <= alert.target_price_paise))
     RETURNING account.user_id AS "userId", alert.id AS "alertId", alert.watchlist_id AS "watchlistId",
               instrument.symbol, alert.condition, alert.target_price_paise AS "targetPricePaise",
               alert.triggered_price_paise AS "triggeredPricePaise", alert.triggered_at AS "triggeredAt"`,
    [
      latest.map((quote) => quote.symbol),
      latest.map((quote) => quote.pricePaise),
      latest.map((quote) => quote.updatedAt)
    ]
  );
  return result.rows.map((row) => ({
    ...row,
    targetPricePaise: databaseInteger(row.targetPricePaise, "alert target price"),
    triggeredPricePaise: databaseInteger(row.triggeredPricePaise, "alert trigger price"),
    triggeredAt: new Date(row.triggeredAt).toISOString()
  }));
}
