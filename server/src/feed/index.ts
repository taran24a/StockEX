import { createServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { MarketFeedHealthResponseSchema, QuotesResponseSchema, type Quote } from "@tradewise/shared";
import { loadEnvironment } from "../config/index.js";
import { createDatabasePool } from "../db/pool.js";
import { advanceQuotes } from "./market.js";
import { fetchGrowwQuote, GrowwRequestError } from "./groww-client.js";

const environment = loadEnvironment();
const pool = createDatabasePool(environment);
type InstrumentRow = {
  symbol: string;
  name: string;
  exchange: "NSE" | "BSE";
  provider_symbol: string | null;
  last_price: string | number;
};
let quotes: Quote[] = [];
let refreshing = false;
let growwCursor = 0;
let lastQuoteAt: string | null = null;
let connectionError: string | null = null;
let growwRetryAfter = 0;

function broadcastQuotes(): void {
  const update = JSON.stringify(QuotesResponseSchema.parse({ quotes }));
  for (const socket of websocketServer.clients) {
    if (socket.readyState === WebSocket.OPEN) socket.send(update);
  }
}

async function refreshInstruments(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    const result = await pool.query<InstrumentRow>(
      environment.MARKET_DATA_PROVIDER === "groww"
        ? "SELECT symbol, name, exchange, provider_symbol, last_price FROM instruments ORDER BY symbol"
        : "SELECT symbol, name, last_price FROM instruments ORDER BY symbol"
    );
    const currentBySymbol = new Map(quotes.map((quote) => [quote.symbol, quote]));
    const now = new Date().toISOString();
    quotes = result.rows.flatMap((instrument) => {
      if (environment.MARKET_DATA_PROVIDER === "groww" && instrument.provider_symbol === null) return [];
      const current = currentBySymbol.get(instrument.symbol);
      if (current !== undefined) return [{ ...current, name: instrument.name }];
      return environment.MARKET_DATA_PROVIDER === "synthetic" ? [{
            symbol: instrument.symbol,
            name: instrument.name,
            pricePaise: Math.max(1, Math.round(Number(instrument.last_price))),
            changePaise: 0,
            updatedAt: now
          }] : [];
    });
  } catch (error) {
    console.error("Could not refresh feed instruments from the database", error);
  } finally {
    refreshing = false;
  }
}

async function refreshGrowwQuotes(): Promise<void> {
  if (refreshing) return;
  if (Date.now() < growwRetryAfter) return;
  if (environment.GROWW_ACCESS_TOKEN.length === 0) {
    connectionError = "Groww access token is not configured.";
    return;
  }
  refreshing = true;
  try {
    const result = await pool.query<InstrumentRow>(
      "SELECT symbol, name, exchange, provider_symbol, last_price FROM instruments WHERE provider_symbol IS NOT NULL ORDER BY symbol"
    );
    const instruments = result.rows;
    if (instruments.length === 0) return;
    const bySymbol = new Map(quotes.map((quote) => [quote.symbol, quote]));
    const batchSize = Math.min(50, instruments.length);
    const selected = Array.from({ length: batchSize }, (_, index) => instruments[(growwCursor + index) % instruments.length]!);
    growwCursor = (growwCursor + batchSize) % instruments.length;
    let changed = false;
    for (const instrument of selected) {
      try {
        const quote = await fetchGrowwQuote(instrument.provider_symbol!, instrument.exchange, environment.GROWW_ACCESS_TOKEN);
        if (!Number.isSafeInteger(quote.pricePaise) || !Number.isSafeInteger(quote.changePaise)) {
          throw new Error("Groww returned a price outside the supported range");
        }
        bySymbol.set(instrument.symbol, {
          symbol: instrument.symbol,
          name: instrument.name,
          pricePaise: quote.pricePaise,
          changePaise: quote.changePaise,
          updatedAt: new Date().toISOString()
        });
        await pool.query(
          "UPDATE instruments SET last_price = $1, updated_at = NOW() WHERE symbol = $2",
          [quote.pricePaise, instrument.symbol]
        );
        connectionError = null;
        lastQuoteAt = new Date().toISOString();
        changed = true;
      } catch (error) {
        if (error instanceof GrowwRequestError && (error.status === 401 || error.status === 403)) {
          connectionError = `Groww denied live-data access (HTTP ${error.status}). Check that your API plan includes live data and today's access token is active.`;
          growwRetryAfter = Date.now() + 5 * 60_000;
          console.error(connectionError);
          break;
        }
        console.error(`Could not refresh Groww quote for ${instrument.exchange}:${instrument.symbol}`, error);
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    quotes = instruments.flatMap((instrument) => {
      const quote = bySymbol.get(instrument.symbol);
      return quote === undefined ? [] : [{ ...quote, name: instrument.name }];
    });
    if (changed) broadcastQuotes();
  } catch (error) {
    console.error("Could not refresh quotes from Groww", error);
  } finally {
    refreshing = false;
  }
}

void refreshInstruments().then(() => {
  if (environment.MARKET_DATA_PROVIDER === "groww") void refreshGrowwQuotes();
});
const server = createServer((request, response) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  if (request.method === "GET" && pathname === "/health") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(MarketFeedHealthResponseSchema.parse({
      status: "ok",
      provider: environment.MARKET_DATA_PROVIDER,
      tokenConfigured: environment.GROWW_ACCESS_TOKEN.length > 0,
      quoteCount: quotes.length,
      lastQuoteAt,
      connectionError
    })));
    return;
  }
  if (request.method === "GET" && (pathname === "/prices" || pathname === "/quotes")) {
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(QuotesResponseSchema.parse({ quotes })));
    return;
  }
  response.writeHead(404, { "Content-Type": "application/json" });
  response.end(JSON.stringify({ error: { code: "NOT_FOUND", message: "Feed route not found" } }));
});

// SYLLABUS: raw http
const websocketServer = new WebSocketServer({ noServer: true });
server.on("upgrade", (request, socket, head) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  if (pathname !== "/ws") {
    socket.destroy();
    return;
  }
  websocketServer.handleUpgrade(request, socket, head, (client) => {
    websocketServer.emit("connection", client, request);
  });
});

// SYLLABUS: EventEmitter
websocketServer.on("connection", (socket) => {
  socket.send(JSON.stringify(QuotesResponseSchema.parse({ quotes })));
});

const timer = environment.MARKET_DATA_PROVIDER === "synthetic"
  ? setInterval(() => {
      // SYLLABUS: event loop
      quotes = advanceQuotes(quotes);
      broadcastQuotes();
    }, 1_000)
  : setInterval(() => void refreshGrowwQuotes(), 15_000);
const instrumentTimer = setInterval(() => void refreshInstruments(), 5_000);

const port = Number(process.env.FEED_PORT ?? 4000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("FEED_PORT must be an integer between 1 and 65535");
}

server.listen(port, () => {
  console.info(`TradeWise ${environment.MARKET_DATA_PROVIDER} quote feed listening on ${port}`);
});

function shutdown(): void {
  clearInterval(timer);
  clearInterval(instrumentTimer);
  for (const socket of websocketServer.clients) {
    socket.close(1001, "Feed shutting down");
  }
  websocketServer.close();
  server.close();
  void pool.end();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
