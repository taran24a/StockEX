import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { evaluateWatchlistPriceAlerts } from "./watchlist-price-alerts.js";

const quote = (pricePaise: number, updatedAt: string) => ({
  symbol: "ALFA",
  name: "Alfa Industries",
  pricePaise,
  changePaise: 0,
  updatedAt
});

describe("watchlist price alert evaluation", () => {
  it("uses only the latest quote per symbol and performs one atomic threshold update", async () => {
    const rows = [{
      userId: "bbdf32c0-1138-4eba-bad1-95f8d1c29a13",
      alertId: "6c69d530-ce18-4543-a41a-ef904c81db66",
      watchlistId: "927a6950-df0f-42cf-9a4c-8e08624bb00e",
      symbol: "ALFA",
      condition: "above" as const,
      targetPricePaise: "12500",
      triggeredPricePaise: "12700",
      triggeredAt: new Date("2026-12-10T10:00:01.000Z")
    }];
    const query = vi.fn().mockResolvedValue({ rows });

    const result = await evaluateWatchlistPriceAlerts({ query } as unknown as Pool, [
      quote(12_600, "2026-12-10T10:00:00.000Z"),
      quote(12_700, "2026-12-10T10:00:01.000Z")
    ]);

    expect(result).toEqual([{
      ...rows[0],
      targetPricePaise: 12_500,
      triggeredPricePaise: 12_700,
      triggeredAt: "2026-12-10T10:00:01.000Z"
    }]);
    expect(query).toHaveBeenCalledOnce();
    expect(query.mock.calls[0]?.[0]).toContain("SET enabled = false");
    expect(query.mock.calls[0]?.[0]).toContain("alert.triggered_at IS NULL");
    expect(query.mock.calls[0]?.[0]).toContain("quote.price_paise <= alert.target_price_paise");
    expect(query.mock.calls[0]?.[1]).toEqual([["ALFA"], [12_700], ["2026-12-10T10:00:01.000Z"]]);
  });

  it("does not query the database when no market prices are available", async () => {
    const query = vi.fn();
    await expect(evaluateWatchlistPriceAlerts({ query } as unknown as Pool, [])).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });
});
