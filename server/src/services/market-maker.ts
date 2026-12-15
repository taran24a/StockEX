import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { eventBus } from "../events/bus.js";
import { databaseInteger } from "../db/values.js";
import { withTransaction } from "../db/transaction.js";
import { logger } from "../logger.js";
import { calculateBuyReservation } from "../engine/order-finance.js";
import type { SimulationControls } from "./simulation-controls.js";

const BOT_EMAIL = "liquidity-bot@tradewise.internal";
const ORDER_QUANTITY = 100;
const INVENTORY_TARGET = ORDER_QUANTITY * 100;
// A bot quote further than this percentage from the reference price is cancelled and re-quoted.
const STALE_QUOTE_PCT = 5;

interface InstrumentRow {
  id: string;
  symbol: string;
  last_price: string | number;
}

interface BotAccountRow {
  id: string;
  user_id: string;
  cash_balance: string | number;
  reserved_balance: string | number;
}

interface EventRow {
  id: string;
  aggregateId: string;
  eventType: string;
  payload: Record<string, unknown>;
}

export function startMarketMaker(
  pool: Pool,
  intervalMs = 5_000,
  simulationControls?: SimulationControls
): () => Promise<void> {
  let running = false;
  let stopped = false;
  let paused = false;
  let activeTick: Promise<void> | undefined;

  const tick = async (): Promise<void> => {
    if (running || stopped || paused) {
      return;
    }
    running = true;
    try {
      const instruments = await pool.query<InstrumentRow>(
        "SELECT id, symbol, last_price FROM instruments ORDER BY symbol"
      );
      for (const instrument of instruments.rows) {
        const events = await withTransaction(pool, async (client) => {
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [instrument.symbol]);
          const botResult = await client.query<BotAccountRow>(
            `SELECT accounts.id, accounts.user_id, accounts.cash_balance, accounts.reserved_balance
             FROM accounts JOIN users ON users.id = accounts.user_id
             WHERE users.email = $1 FOR UPDATE OF accounts`,
            [BOT_EMAIL]
          );
          const bot = botResult.rows[0];
          if (bot === undefined) {
            throw new Error("Dedicated market-maker account is missing; run npm run seed");
          }

          const currentPrice = databaseInteger(instrument.last_price, "market-maker reference price");
          const newEvents: EventRow[] = [];
          const openOrders = await client.query<{ id: string; side: "buy" | "sell"; limit_price: string | number; reserved_amount: string | number }>(
            `SELECT id, side, limit_price, reserved_amount FROM orders
             WHERE account_id = $1 AND instrument_id = $2 AND status IN ('open', 'partially_filled')
             FOR UPDATE`,
            [bot.id, instrument.id]
          );
          const present = new Set<"buy" | "sell">();
          let reservedBalance = databaseInteger(bot.reserved_balance, "market-maker reserved cash");
          for (const quote of openOrders.rows) {
            const quotePrice = databaseInteger(quote.limit_price, "market-maker quote price");
            // Quotes left behind by a large reference-price move are withdrawn so the bot keeps quoting near the market.
            if (Math.abs(quotePrice - currentPrice) * 100 <= currentPrice * STALE_QUOTE_PCT) {
              present.add(quote.side);
              continue;
            }
            const release = databaseInteger(quote.reserved_amount, "market-maker quote reservation");
            await client.query(
              `UPDATE orders SET status = 'cancelled', reserved_amount = 0, cancel_reason = 'QUOTE_REFRESH'
               WHERE id = $1`,
              [quote.id]
            );
            const payload = { orderId: quote.id, reason: "QUOTE_REFRESH", releasedReservationPaise: release, source: "market-maker" };
            const cancelEvent = await client.query<{ id: string }>(
              `INSERT INTO domain_events (aggregate_type, aggregate_id, event_type, sequence_number, payload)
               SELECT 'order', $1, 'ORDER_CANCELLED', COALESCE(MAX(sequence_number), 0) + 1, $2::jsonb
               FROM domain_events WHERE aggregate_type = 'order' AND aggregate_id = $1
               RETURNING id`,
              [quote.id, JSON.stringify(payload)]
            );
            if (release > 0) {
              await client.query(
                `UPDATE accounts SET reserved_balance = reserved_balance - $2,
                 version = version + 1, updated_at = now() WHERE id = $1`,
                [bot.id, release]
              );
              await client.query(
                `INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after, order_id)
                 VALUES ($1, 'release', $2, $3, $4)`,
                [bot.id, release, bot.cash_balance, quote.id]
              );
              reservedBalance -= release;
            }
            const cancelEventId = cancelEvent.rows[0]?.id;
            if (cancelEventId !== undefined) {
              newEvents.push({ id: cancelEventId, aggregateId: quote.id, eventType: "ORDER_CANCELLED", payload });
            }
          }
          await client.query(
            `INSERT INTO positions
               (user_id, symbol, quantity, average_cost_paise, account_id, instrument_id, avg_cost)
             VALUES ($1, $2, $3, $4, $5, $6, $4)
             ON CONFLICT (user_id, symbol) DO UPDATE
             SET quantity = GREATEST(positions.quantity, EXCLUDED.quantity)`,
            [bot.user_id, instrument.symbol, INVENTORY_TARGET, currentPrice, bot.id, instrument.id]
          );
          const spread = Math.max(1, Math.floor(currentPrice / 1_000));
          const bid = Math.max(1, currentPrice - spread);
          const ask = currentPrice + spread;
          const opposing = await client.query<{ side: "buy" | "sell"; limit_price: string | number }>(
            `SELECT side, limit_price FROM orders
             WHERE instrument_id = $1 AND account_id <> $2 AND status IN ('open', 'partially_filled')
             ORDER BY created_at, id`,
            [instrument.id, bot.id]
          );
          const bestAsk = opposing.rows
            .filter((row) => row.side === "sell")
            .reduce<number | undefined>((best, row) => {
              const price = databaseInteger(row.limit_price, "market ask");
              return best === undefined || price < best ? price : best;
            }, undefined);
          const bestBid = opposing.rows
            .filter((row) => row.side === "buy")
            .reduce<number | undefined>((best, row) => {
              const price = databaseInteger(row.limit_price, "market bid");
              return best === undefined || price > best ? price : best;
            }, undefined);

          const createRestingOrder = async (
            side: "buy" | "sell",
            price: number,
            reservation: number
          ): Promise<string> => {
            const id = randomUUID();
            await client.query(
              `INSERT INTO orders
                 (id, user_id, symbol, side, quantity, price_paise, total_paise, status,
                  account_id, instrument_id, type, limit_price, filled_quantity, reserved_amount)
               VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', $8, $9, 'limit', $6, 0, $10)`,
              [id, bot.user_id, instrument.symbol, side, ORDER_QUANTITY,
                price, price * ORDER_QUANTITY, bot.id, instrument.id, reservation]
            );
            const eventResult = await client.query<{ id: string }>(
              `INSERT INTO domain_events
                 (aggregate_type, aggregate_id, event_type, sequence_number, payload)
               VALUES ('order', $1, 'ORDER_ACCEPTED', 1, $2::jsonb)
               RETURNING id`,
              [id, JSON.stringify({ orderId: id, side, symbol: instrument.symbol, source: "market-maker" })]
            );
            const eventId = eventResult.rows[0]?.id;
            if (eventId !== undefined) {
              newEvents.push({
                id: eventId,
                aggregateId: id,
                eventType: "ORDER_ACCEPTED",
                payload: { orderId: id, side, symbol: instrument.symbol, source: "market-maker" }
              });
            }
            return id;
          };

          const availableCash = databaseInteger(bot.cash_balance, "market-maker cash") -
            reservedBalance;
          const bidReservationBigInt = calculateBuyReservation(ORDER_QUANTITY, bid);
          if (bidReservationBigInt > BigInt(Number.MAX_SAFE_INTEGER)) {
            throw new Error("Market-maker bid reservation exceeds the safe integer range");
          }
          const bidReservation = Number(bidReservationBigInt);
          if (!present.has("buy") && (bestAsk === undefined || bid < bestAsk) && availableCash >= bidReservation) {
            const bidOrderId = await createRestingOrder("buy", bid, bidReservation);
            await client.query(
              `UPDATE accounts SET reserved_balance = reserved_balance + $2,
               version = version + 1, updated_at = now() WHERE id = $1`,
              [bot.id, bidReservation]
            );
            await client.query(
              `INSERT INTO ledger_entries (account_id, entry_type, amount, balance_after, order_id)
               VALUES ($1, 'reserve', $2, $3, $4)`,
              [bot.id, -bidReservation, bot.cash_balance, bidOrderId]
            );
          }

          if (!present.has("sell") && (bestBid === undefined || ask > bestBid)) {
            const heldResult = await client.query<{ quantity: string | number }>(
              "SELECT quantity FROM positions WHERE account_id = $1 AND instrument_id = $2 FOR UPDATE",
              [bot.id, instrument.id]
            );
            const reservedResult = await client.query<{ reserved: string | number }>(
              `SELECT COALESCE(SUM(quantity - filled_quantity), 0) AS reserved
               FROM orders WHERE account_id = $1 AND instrument_id = $2 AND side = 'sell'
                 AND status IN ('open', 'partially_filled')`,
              [bot.id, instrument.id]
            );
            const held = databaseInteger(heldResult.rows[0]?.quantity ?? 0, "market-maker inventory");
            const reserved = databaseInteger(reservedResult.rows[0]?.reserved ?? 0, "market-maker reserved inventory");
            if (held - reserved >= ORDER_QUANTITY) {
              await createRestingOrder("sell", ask, 0);
            }
          }
          return newEvents;
        });
        for (const event of events) {
          eventBus.emit("order", event);
        }
      }
    } catch (error) {
      logger.error({ err: error }, "Market-maker replenishment failed");
    } finally {
      running = false;
    }
  };

  const runTick = (): Promise<void> => {
    if (activeTick !== undefined) {
      return activeTick;
    }
    activeTick = tick().finally(() => {
      activeTick = undefined;
    });
    return activeTick;
  };

  const timer = setInterval(() => void runTick(), intervalMs);
  const unregister = simulationControls?.register("marketMaker", (nextPaused) => {
    paused = nextPaused;
    if (!paused) void runTick();
  });
  void runTick();
  return async () => {
    stopped = true;
    clearInterval(timer);
    unregister?.();
    await activeTick;
  };
}
