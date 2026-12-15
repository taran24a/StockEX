import type { PortfolioAnalyticsResponse, PortfolioAnalyticsTrade } from "@tradewise/shared";
import { ApiError } from "./errors.js";

export interface PortfolioAnalyticsInput {
  realizedPnlPaise: number;
  unrealizedPnlPaise: number;
  closedTradeCount: number;
  winningTradeCount: number;
  losingTradeCount: number;
  breakevenTradeCount: number;
  bestTrade: PortfolioAnalyticsTrade | null;
  worstTrade: PortfolioAnalyticsTrade | null;
}

function safeSum(left: number, right: number): number {
  const sum = BigInt(left) + BigInt(right);
  if (sum > BigInt(Number.MAX_SAFE_INTEGER) || sum < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new ApiError(500, "INVALID_DATABASE_VALUE", "Portfolio analytics P&L exceeds the supported integer range");
  }
  return Number(sum);
}

export function calculatePortfolioAnalytics(input: PortfolioAnalyticsInput): PortfolioAnalyticsResponse {
  const classified = input.winningTradeCount + input.losingTradeCount + input.breakevenTradeCount;
  if (classified !== input.closedTradeCount) {
    throw new ApiError(500, "INVALID_DATABASE_VALUE", "Closed trade counts do not reconcile");
  }
  return {
    realizedPnlPaise: input.realizedPnlPaise,
    unrealizedPnlPaise: input.unrealizedPnlPaise,
    totalPnlPaise: safeSum(input.realizedPnlPaise, input.unrealizedPnlPaise),
    closedTradeCount: input.closedTradeCount,
    winningTradeCount: input.winningTradeCount,
    losingTradeCount: input.losingTradeCount,
    breakevenTradeCount: input.breakevenTradeCount,
    winRatePct: input.closedTradeCount === 0
      ? 0
      : Math.round(input.winningTradeCount / input.closedTradeCount * 10_000) / 100,
    bestTrade: input.bestTrade,
    worstTrade: input.worstTrade
  };
}
