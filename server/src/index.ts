import { createServer } from "node:http";
import { createApp } from "./app.js";
import { loadEnvironment } from "./config/index.js";
import { createDatabasePool } from "./db/pool.js";
import { logger } from "./logger.js";
import { attachQuoteStream } from "./market/quote-stream.js";
import { attachTradingWebSocket } from "./market/trading-websocket.js";
import { startPriceTicker } from "./services/price-ticker.js";
import { startMarketMaker } from "./services/market-maker.js";
import { SimulationControls } from "./services/simulation-controls.js";
import { startLeagueSnapshotJob } from "./services/league-snapshot.js";
import { startRiskMonitorJob } from "./services/risk-guardian-data.js";
import { startChallengeSnapshotJob } from "./services/challenge-snapshot.js";
import { createObjectStorage, ensureUploadBucket } from "./storage.js";

const environment = loadEnvironment();
// SYLLABUS: ESM vs CJS
const pool = createDatabasePool(environment);
const objectStorage = createObjectStorage(environment);
const simulationControls = new SimulationControls();
const app = createApp({ pool, environment, objectStorage, simulationControls });
const server = createServer(app);
const closeQuoteStream = attachQuoteStream(server, environment.MOCK_FEED_URL);
const closeTradingWebSocket = attachTradingWebSocket(server, pool, environment.JWT_SECRET, environment.CLIENT_ORIGIN);
let stopPriceTicker = (): void => undefined;
let stopMarketMaker = async (): Promise<void> => undefined;
let stopLeagueSnapshotJob = (): void => undefined;
let stopRiskMonitorJob = (): void => undefined;
let stopChallengeSnapshotJob = (): void => undefined;

try {
  await ensureUploadBucket(objectStorage, environment.MINIO_BUCKET);
  stopPriceTicker = startPriceTicker(pool, environment.MOCK_FEED_URL, 1_000, simulationControls);
  stopMarketMaker = startMarketMaker(pool, 5_000, simulationControls);
  stopLeagueSnapshotJob = startLeagueSnapshotJob(pool);
  stopRiskMonitorJob = startRiskMonitorJob(pool);
  stopChallengeSnapshotJob = startChallengeSnapshotJob(pool);
  server.listen(environment.PORT, () => {
    logger.info({ port: environment.PORT }, "TradeWise API listening");
  });
} catch (error) {
  logger.fatal({ err: error }, "TradeWise API startup dependency initialization failed");
  await stopMarketMaker();
  await pool.end();
  process.exitCode = 1;
}

let isShuttingDown = false;

// SYLLABUS: process/globals
function shutdown(signal: NodeJS.Signals): void {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;
  logger.info({ signal }, "TradeWise API shutting down");
  closeQuoteStream();
  closeTradingWebSocket();
  stopPriceTicker();
  const marketMakerStopped = stopMarketMaker();
  stopLeagueSnapshotJob();
  stopRiskMonitorJob();
  stopChallengeSnapshotJob();
  server.close((error) => {
    if (error !== undefined) {
      logger.error({ err: error }, "HTTP server shutdown failed");
    }
    void marketMakerStopped
      .then(() => pool.end())
      .then(() => {
        if (error !== undefined) {
          process.exitCode = 1;
        }
      })
      .catch((poolError: unknown) => {
        logger.error({ err: poolError }, "Database pool shutdown failed");
        process.exitCode = 1;
      });
  });
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
