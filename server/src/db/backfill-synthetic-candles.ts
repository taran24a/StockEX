import { loadEnvironment } from "../config/index.js";
import { createDatabasePool } from "./pool.js";

const environment = loadEnvironment();
if (environment.MARKET_DATA_PROVIDER !== "synthetic") {
  throw new Error("Synthetic candle backfill is only available in synthetic practice mode");
}

const pool = createDatabasePool(environment);

try {
  const daily = await pool.query(
    `WITH instrument_base AS (
       SELECT id, symbol, last_price::double precision AS base_price,
              mod(abs(hashtext(symbol)::bigint), 10000)::double precision / 1000 AS phase
       FROM instruments
     ), days AS (
       SELECT generate_series(89, 0, -1) AS days_ago
     ), raw AS (
       SELECT instrument.id AS instrument_id,
              date_trunc('day', NOW()) - days.days_ago * INTERVAL '1 day' AS ts,
              instrument.symbol,
              instrument.base_price,
              greatest(1, round(instrument.base_price * (
                1 + 0.04 * sin((90 - days.days_ago) * 0.15 + instrument.phase)
                  + 0.012 * cos((90 - days.days_ago) * 0.47 + instrument.phase)
              )))::bigint AS close
       FROM instrument_base AS instrument CROSS JOIN days
     ), candles AS (
       SELECT raw.*,
              coalesce(lag(raw.close) OVER (PARTITION BY raw.instrument_id ORDER BY raw.ts), raw.close) AS open
       FROM raw
     )
     INSERT INTO candles (instrument_id, ts, open, high, low, close, volume)
     SELECT candles.instrument_id, candles.ts, candles.open,
            greatest(candles.open, candles.close) + greatest(1, round(candles.base_price * 0.002))::bigint,
            greatest(1, least(candles.open, candles.close) - greatest(1, round(candles.base_price * 0.002))::bigint),
            candles.close,
            10000 + mod(abs(hashtext(candles.symbol || candles.ts::date::text)::bigint), 1000000)
     FROM candles
     ON CONFLICT (instrument_id, ts) DO NOTHING`
  );

  const intraday = await pool.query(
    `WITH instrument_base AS (
       SELECT id, symbol, last_price::double precision AS base_price,
              mod(abs(hashtext(symbol)::bigint), 10000)::double precision / 1000 AS phase
       FROM instruments
     ), minutes AS (
       SELECT generate_series(0, 10080) AS minute_index
     ), raw AS (
       SELECT instrument.id AS instrument_id,
              date_trunc('minute', NOW()) - INTERVAL '7 days' + minutes.minute_index * INTERVAL '1 minute' AS ts,
              instrument.symbol,
              instrument.base_price,
              greatest(1, round(instrument.base_price * (
                1 + 0.018 * sin(minutes.minute_index * 0.013 + instrument.phase)
                  + 0.004 * cos(minutes.minute_index * 0.071 + instrument.phase)
              )))::bigint AS close
       FROM instrument_base AS instrument CROSS JOIN minutes
     ), candles AS (
       SELECT raw.*,
              coalesce(lag(raw.close) OVER (PARTITION BY raw.instrument_id ORDER BY raw.ts), raw.close) AS open
       FROM raw
       WHERE raw.ts > date_trunc('day', raw.ts)
     )
     INSERT INTO candles (instrument_id, ts, open, high, low, close, volume)
     SELECT candles.instrument_id, candles.ts, candles.open,
            greatest(candles.open, candles.close) + greatest(1, round(candles.base_price * 0.0005))::bigint,
            greatest(1, least(candles.open, candles.close) - greatest(1, round(candles.base_price * 0.0005))::bigint),
            candles.close,
            100 + mod(abs(hashtext(candles.symbol || candles.ts::text)::bigint), 10000)
     FROM candles
     ON CONFLICT (instrument_id, ts) DO NOTHING`
  );

  console.info(`Backfilled synthetic practice candles: ${daily.rowCount ?? 0} daily, ${intraday.rowCount ?? 0} intraday`);
} finally {
  await pool.end();
}
