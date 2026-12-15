import { describe, expect, it } from "vitest";
import { calculatePortfolioAnalytics } from "./portfolio-analytics.js";

const trade = (symbol: string, realizedPnlPaise: number) => ({
  symbol,
  quantity: 2,
  realizedPnlPaise,
  executedAt: "2026-12-09T10:00:00.000Z"
});

describe("portfolio analytics", () => {
  it("combines realized and unrealized P&L and calculates a fill-based win rate", () => {
    expect(calculatePortfolioAnalytics({
      realizedPnlPaise: 1_250,
      unrealizedPnlPaise: -250,
      closedTradeCount: 4,
      winningTradeCount: 2,
      losingTradeCount: 1,
      breakevenTradeCount: 1,
      bestTrade: trade("ALFA", 1_500),
      worstTrade: trade("BETA", -250)
    })).toEqual({
      realizedPnlPaise: 1_250,
      unrealizedPnlPaise: -250,
      totalPnlPaise: 1_000,
      closedTradeCount: 4,
      winningTradeCount: 2,
      losingTradeCount: 1,
      breakevenTradeCount: 1,
      winRatePct: 50,
      bestTrade: trade("ALFA", 1_500),
      worstTrade: trade("BETA", -250)
    });
  });

  it("returns zero win rate and no extrema when the account has no closed fills", () => {
    expect(calculatePortfolioAnalytics({
      realizedPnlPaise: 0,
      unrealizedPnlPaise: 0,
      closedTradeCount: 0,
      winningTradeCount: 0,
      losingTradeCount: 0,
      breakevenTradeCount: 0,
      bestTrade: null,
      worstTrade: null
    })).toMatchObject({ totalPnlPaise: 0, winRatePct: 0, bestTrade: null, worstTrade: null });
  });

  it("rejects inconsistent closed-fill categories", () => {
    expect(() => calculatePortfolioAnalytics({
      realizedPnlPaise: 0,
      unrealizedPnlPaise: 0,
      closedTradeCount: 2,
      winningTradeCount: 1,
      losingTradeCount: 0,
      breakevenTradeCount: 0,
      bestTrade: null,
      worstTrade: null
    })).toThrow("Closed trade counts do not reconcile");
  });

  it("rejects a total outside the safe integer range", () => {
    expect(() => calculatePortfolioAnalytics({
      realizedPnlPaise: Number.MAX_SAFE_INTEGER,
      unrealizedPnlPaise: 1,
      closedTradeCount: 0,
      winningTradeCount: 0,
      losingTradeCount: 0,
      breakevenTradeCount: 0,
      bestTrade: null,
      worstTrade: null
    })).toThrow("Portfolio analytics P&L exceeds the supported integer range");
  });
});
