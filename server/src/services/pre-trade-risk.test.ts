import { describe, expect, it } from "vitest";
import {
  evaluatePreTradeRisk,
  findRiskWarnings
} from "./pre-trade-risk.js";
import type { PreTradeRiskRules } from "./pre-trade-risk.js";

const rules: PreTradeRiskRules = {
  maxOrderNotionalPaise: 1_000,
  maxSingleStockConcentrationPct: 45,
  maxSectorConcentrationPct: 45
};

describe("pre-trade risk evaluation", () => {
  it("rejects orders above the maximum notional", () => {
    const rejection = evaluatePreTradeRisk({
      symbol: "ALFA",
      sector: "Technology",
      side: "buy",
      orderNotionalPaise: 1_001,
      totalEquityPaise: 10_000,
      holdings: []
    }, rules);

    expect(rejection).toEqual({
      rule: "MAX_ORDER_NOTIONAL",
      message: "Order notional ₹10.01 exceeds your ₹10.00 maximum"
    });
  });

  it("rejects a buy that exceeds the single-stock concentration limit", () => {
    const rejection = evaluatePreTradeRisk({
      symbol: "ALFA",
      sector: "Technology",
      side: "buy",
      orderNotionalPaise: 200,
      totalEquityPaise: 1_000,
      holdings: [{ symbol: "ALFA", sector: "Technology", marketValuePaise: 300 }]
    }, rules);

    expect(rejection).toMatchObject({
      rule: "MAX_SINGLE_STOCK_CONCENTRATION",
      currentPct: 30,
      projectedPct: 50
    });
    expect(rejection?.message).toBe("This trade would raise ALFA from 30% to 50%, exceeding your 45% limit");
  });

  it("rejects a buy that raises sector concentration above its limit", () => {
    const rejection = evaluatePreTradeRisk({
      symbol: "ALFA",
      sector: "Technology",
      side: "buy",
      orderNotionalPaise: 170,
      totalEquityPaise: 1_000,
      holdings: [{ symbol: "BETA", sector: "Technology", marketValuePaise: 350 }]
    }, rules);

    expect(rejection).toMatchObject({
      rule: "MAX_SECTOR_CONCENTRATION",
      currentPct: 35,
      projectedPct: 52
    });
    expect(rejection?.message).toBe("This trade would raise Technology from 35% to 52%, exceeding your 45% limit");
  });

  it("does not reject a sell that reduces an existing concentration", () => {
    expect(evaluatePreTradeRisk({
      symbol: "ALFA",
      sector: "Technology",
      side: "sell",
      orderNotionalPaise: 200,
      totalEquityPaise: 1_000,
      holdings: [{ symbol: "ALFA", sector: "Technology", marketValuePaise: 500 }]
    }, rules)).toBeNull();
  });

  it("returns warnings for current stock and sector concentrations over configured limits", () => {
    expect(findRiskWarnings([
      { symbol: "ALFA", sector: "Technology", marketValuePaise: 500 },
      { symbol: "BETA", sector: "Technology", marketValuePaise: 100 }
    ], 1_000, rules)).toEqual([
      "ALFA is at 50%, above your 45% single-stock limit",
      "Technology is at 60%, above your 45% sector limit"
    ]);
  });

  describe("guardian limits (Phase D)", () => {
    const base = {
      symbol: "ALFA",
      sector: "Technology",
      side: "buy" as const,
      orderNotionalPaise: 100,
      totalEquityPaise: 100_000,
      holdings: []
    };

    it("blocks buys once today's loss reaches the daily loss limit, but never sells", () => {
      const limited = { ...rules, maxDailyLossPaise: 5_000 };
      expect(evaluatePreTradeRisk({ ...base, dailyLossPaise: 4_999 }, limited)).toBeNull();
      expect(evaluatePreTradeRisk({ ...base, dailyLossPaise: 5_000 }, limited)).toEqual({
        rule: "DAILY_LOSS_LIMIT",
        message: "Today's loss of ₹50.00 has reached your ₹50.00 daily loss limit; new buys are blocked until tomorrow"
      });
      expect(evaluatePreTradeRisk({ ...base, side: "sell", dailyLossPaise: 9_000 }, limited)).toBeNull();
    });

    it("blocks buys at or beyond the drawdown limit", () => {
      const limited = { ...rules, maxDrawdownPct: 20 };
      expect(evaluatePreTradeRisk({ ...base, drawdownPct: 19.99 }, limited)).toBeNull();
      expect(evaluatePreTradeRisk({ ...base, drawdownPct: 20 }, limited)).toMatchObject({ rule: "MAX_DRAWDOWN", currentPct: 20 });
    });

    it("counts held shares and open buy orders against the position limit", () => {
      const limited = { ...rules, maxPositionQuantity: 100 };
      expect(evaluatePreTradeRisk({ ...base, quantity: 10, heldQuantity: 60, pendingBuyQuantity: 30 }, limited)).toBeNull();
      expect(evaluatePreTradeRisk({ ...base, quantity: 11, heldQuantity: 60, pendingBuyQuantity: 30 }, limited)).toEqual({
        rule: "MAX_POSITION_QUANTITY",
        message: "This trade would take ALFA to 101 shares including open buy orders, above your 100-share position limit"
      });
      expect(evaluatePreTradeRisk({ ...base, side: "sell", quantity: 500, heldQuantity: 600 }, limited)).toBeNull();
    });

    it("ignores guardian limits that are not set and rejects invalid ones", () => {
      expect(evaluatePreTradeRisk({ ...base, dailyLossPaise: 1_000_000, drawdownPct: 99, quantity: 1_000_000 },
        { ...rules, maxDailyLossPaise: null, maxDrawdownPct: null, maxPositionQuantity: null })).toBeNull();
      expect(() => evaluatePreTradeRisk(base, { ...rules, maxDrawdownPct: 120 })).toThrowError(RangeError);
      expect(() => evaluatePreTradeRisk(base, { ...rules, maxDailyLossPaise: 0 })).toThrowError(RangeError);
    });

    it("checks the order notional limit before guardian limits", () => {
      expect(evaluatePreTradeRisk({ ...base, orderNotionalPaise: 1_001, dailyLossPaise: 10_000 },
        { ...rules, maxDailyLossPaise: 1 })?.rule).toBe("MAX_ORDER_NOTIONAL");
    });
  });
});
