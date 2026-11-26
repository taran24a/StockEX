import { z } from "zod";

const GrowwQuoteResponseSchema = z.object({
  status: z.literal("SUCCESS"),
  payload: z.object({
    last_price: z.coerce.number().positive(),
    day_change: z.coerce.number()
  })
});

export interface GrowwQuote {
  pricePaise: number;
  changePaise: number;
}

export class GrowwRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "GrowwRequestError";
  }
}

export type GrowwCandleInterval = "1minute" | "5minute" | "15minute" | "1hour" | "4hour" | "1day";
export type GrowwCandle = {
  ts: string;
  openPaise: number;
  highPaise: number;
  lowPaise: number;
  closePaise: number;
  volume: number;
};

const GrowwCandlesResponseSchema = z.object({
  status: z.literal("SUCCESS"),
  payload: z.object({
    candles: z.array(z.tuple([
      z.union([z.string(), z.number()]),
      z.coerce.number(), z.coerce.number(), z.coerce.number(), z.coerce.number(), z.coerce.number()
    ]).rest(z.unknown()))
  })
});

function marketDateTime(value: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  }).formatToParts(value);
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "00";
  return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}:${part("second")}`;
}

export async function fetchGrowwCandles(
  symbol: string,
  exchange: "NSE" | "BSE",
  interval: GrowwCandleInterval,
  limit: number,
  accessToken: string
): Promise<GrowwCandle[]> {
  const intervalMinutes: Record<GrowwCandleInterval, number> = {
    "1minute": 1, "5minute": 5, "15minute": 15, "1hour": 60, "4hour": 240, "1day": 1440
  };
  const maxDays: Record<GrowwCandleInterval, number> = {
    "1minute": 30, "5minute": 30, "15minute": 90, "1hour": 180, "4hour": 180, "1day": 180
  };
  const now = new Date();
  const requestedDays = Math.ceil(limit * intervalMinutes[interval] * 1.8 / 1440);
  const start = new Date(now.getTime() - Math.min(maxDays[interval], Math.max(2, requestedDays)) * 86_400_000);
  const url = new URL("https://api.groww.in/v1/historical/candles");
  url.searchParams.set("exchange", exchange);
  url.searchParams.set("segment", "CASH");
  url.searchParams.set("groww_symbol", `${exchange}-${symbol}`);
  url.searchParams.set("start_time", marketDateTime(start));
  url.searchParams.set("end_time", marketDateTime(now));
  url.searchParams.set("candle_interval", interval);
  const response = await fetch(url, {
    headers: { Accept: "application/json", Authorization: `Bearer ${accessToken}`, "X-API-VERSION": "1.0" },
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error(`Groww candles request failed with HTTP ${response.status}`);
  const payload: unknown = await response.json();
  const parsed = GrowwCandlesResponseSchema.safeParse(payload);
  if (!parsed.success) throw new Error("Groww returned an unsuccessful or invalid candles response");
  return parsed.data.payload.candles.slice(-limit).map(([timestamp, open, high, low, close, volume]) => {
    const timestampDate = typeof timestamp === "number"
      ? new Date(timestamp < 1_000_000_000_000 ? timestamp * 1_000 : timestamp)
      : /(?:Z|[+-]\d{2}:?\d{2})$/i.test(timestamp)
        ? new Date(timestamp)
        : new Date(`${timestamp.replace(" ", "T")}+05:30`);
    return {
      ts: timestampDate.toISOString(),
      openPaise: Math.round(open * 100),
      highPaise: Math.round(high * 100),
      lowPaise: Math.round(low * 100),
      closePaise: Math.round(close * 100),
      volume: Math.max(0, Math.round(volume))
    };
  });
}

export async function fetchGrowwQuote(
  symbol: string,
  exchange: "NSE" | "BSE",
  accessToken: string
): Promise<GrowwQuote> {
  const url = new URL("https://api.groww.in/v1/live-data/quote");
  url.searchParams.set("exchange", exchange);
  url.searchParams.set("segment", "CASH");
  url.searchParams.set("trading_symbol", symbol);
  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${accessToken}`,
      "X-API-VERSION": "1.0"
    },
    signal: AbortSignal.timeout(5_000)
  });
  if (!response.ok) {
    throw new GrowwRequestError(response.status, `Groww quote request failed with HTTP ${response.status}`);
  }
  const payload: unknown = await response.json();
  const parsed = GrowwQuoteResponseSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error("Groww returned an unsuccessful or invalid quote response");
  }
  return {
    pricePaise: Math.round(parsed.data.payload.last_price * 100),
    changePaise: Math.round(parsed.data.payload.day_change * 100)
  };
}
