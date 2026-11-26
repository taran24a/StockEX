import { loadEnvironment } from "../config/index.js";
import { createDatabasePool } from "./pool.js";

const instrumentCsvUrl = "https://growwapi-assets.groww.in/instruments/instrument.csv";
const selectedSectors: Record<string, string> = {
  TCS: "Technology", INFY: "Technology", WIPRO: "Technology",
  HDFCBANK: "Banking", ICICIBANK: "Banking", SBIN: "Banking",
  RELIANCE: "Energy", ONGC: "Energy", NTPC: "Energy",
  SUNPHARMA: "Pharma", DRREDDY: "Pharma", CIPLA: "Pharma",
  MARUTI: "Auto", TMPV: "Auto", "BAJAJ-AUTO": "Auto"
};

function parseCsvRow(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]!;
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      fields.push(field.trim());
      field = "";
    } else {
      field += character;
    }
  }
  fields.push(field.trim());
  return fields;
}

function normalized(value: string | undefined): string {
  return (value ?? "").trim().toUpperCase();
}

function syntheticStartingPricePaise(symbol: string): number {
  let hash = 0;
  for (const character of symbol) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
  return 10_000 + (hash % 990_001);
}

const environment = loadEnvironment();
const pool = createDatabasePool(environment);

try {
  const response = await fetch(instrumentCsvUrl, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Groww instrument master download failed with HTTP ${response.status}`);
  const csv = await response.text();
  const [headerLine, ...lines] = csv.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim() !== "");
  if (headerLine === undefined) throw new Error("Groww instrument master was empty");
  const headers = parseCsvRow(headerLine).map((header) => header.toLowerCase());
  const column = (row: string[], name: string) => row[headers.indexOf(name)] ?? "";
  const desired = new Map(Object.keys(selectedSectors).map((symbol) => [symbol, undefined as undefined | {
    symbol: string;
    name: string;
    exchange: "NSE" | "BSE";
    tickSizePaise: number;
  }]));

  for (const line of lines) {
    const row = parseCsvRow(line);
    const symbol = normalized(column(row, "trading_symbol"));
    if (!desired.has(symbol)) continue;
    if (normalized(column(row, "segment")) !== "CASH" || normalized(column(row, "instrument_type")) !== "EQ") continue;
    const exchange = normalized(column(row, "exchange"));
    if (exchange !== "NSE" && exchange !== "BSE") continue;
    if (normalized(column(row, "series")) !== "EQ") continue;
    const tickSizePaise = Math.round(Number(column(row, "tick_size")) * 100);
    if (!Number.isSafeInteger(tickSizePaise) || tickSizePaise < 1) continue;
    desired.set(symbol, { symbol, name: column(row, "name") || symbol, exchange, tickSizePaise });
  }

  const missing = [...desired.keys()].filter((symbol) => desired.get(symbol) === undefined);
  if (missing.length > 0) throw new Error(`Groww instrument master did not contain: ${missing.join(", ")}`);

  await pool.query("BEGIN");
  try {
    for (const [symbol, instrument] of desired) {
      if (instrument === undefined) throw new Error(`Missing Groww instrument ${symbol}`);
      await pool.query(
        `INSERT INTO instruments (symbol, name, sector, exchange, provider_symbol, tick_size, last_price)
         VALUES ($1, $2, $3, $4, $1, $5, $6)
         ON CONFLICT (symbol) DO UPDATE
         SET name = EXCLUDED.name,
             sector = EXCLUDED.sector,
             exchange = EXCLUDED.exchange,
             provider_symbol = EXCLUDED.provider_symbol,
             tick_size = EXCLUDED.tick_size,
             updated_at = NOW()`,
        [instrument.symbol, instrument.name, selectedSectors[symbol], instrument.exchange, instrument.tickSizePaise, syntheticStartingPricePaise(symbol)]
      );
    }
    await pool.query("COMMIT");
  } catch (error) {
    await pool.query("ROLLBACK");
    throw error;
  }
  console.info(`Synchronized ${desired.size} NSE/BSE equity instruments from Groww's instrument master`);
} finally {
  await pool.end();
}
