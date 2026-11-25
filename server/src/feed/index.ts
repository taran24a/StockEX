import { createServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { HealthResponseSchema, QuotesResponseSchema } from "@tradewise/shared";
import { loadEnvironment } from "../config/index.js";
import { createDatabasePool } from "../db/pool.js";
import { advanceQuotes } from "./market.js";

const environment = loadEnvironment();
const pool = createDatabasePool(environment);
type InstrumentRow = { symbol: string; name: string; last_price: string | number };
let quotes: ReturnType<typeof advanceQuotes> = [];
let refreshingInstruments = false;

async function refreshInstruments(): Promise<void> {
  if (refreshingInstruments) return;
  refreshingInstruments = true;
  try {
    const result = await pool.query<InstrumentRow>(
      "SELECT symbol, name, last_price FROM instruments ORDER BY symbol"
    );
    const currentBySymbol = new Map(quotes.map((quote) => [quote.symbol, quote]));
    const now = new Date().toISOString();
    quotes = result.rows.map((instrument) => {
      const current = currentBySymbol.get(instrument.symbol);
      return current === undefined
        ? {
            symbol: instrument.symbol,
            name: instrument.name,
            pricePaise: Math.max(1, Math.round(Number(instrument.last_price))),
            changePaise: 0,
            updatedAt: now
          }
        : { ...current, name: instrument.name };
    });
  } catch (error) {
    console.error("Could not refresh feed instruments from the database", error);
  } finally {
    refreshingInstruments = false;
  }
}

void refreshInstruments();
const server = createServer((request, response) => {
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  if (request.method === "GET" && pathname === "/health") {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(HealthResponseSchema.parse({ status: "ok" })));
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

const timer = setInterval(() => {
  // SYLLABUS: event loop
  quotes = advanceQuotes(quotes);
  const update = JSON.stringify(QuotesResponseSchema.parse({ quotes }));
  for (const socket of websocketServer.clients) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(update);
    }
  }
}, 1_000);
const instrumentTimer = setInterval(() => void refreshInstruments(), 5_000);

const port = Number(process.env.FEED_PORT ?? 4000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("FEED_PORT must be an integer between 1 and 65535");
}

server.listen(port, () => {
  console.info(`TradeWise synthetic quote feed listening on ${port}`);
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
