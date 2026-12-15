import { describe, expect, it } from "vitest";
import { calculateRiskGuardian, formatRupees, roundedPercent, tradingDay } from "./risk-guardian.js";
import type { GuardianInput, GuardianRules } from "./risk-guardian.js";

const rules: GuardianRules = {
  maxOrderNotionalPaise: 10_000_000,
  maxSingleStockConcentrationPct: 40,
  maxSectorConcentrationPct: 60,
  maxPositionQuantity: null,
  maxDailyLossPaise: null,
  maxDrawdownPct: null
};

function input(overrides: Partial<GuardianInput> = {}): GuardianInput {
  return {
    cashPaise: 50_000,
    reservedPaise: 0,
    holdings: [],
    openBuyQuantityBySymbol: {},
    history: { startOfDayEquityPaise: null, peakEquityPaise: null, historicalMaxDrawdownPct: 0 },
    rules,
    day: "2026-12-10",
    ...overrides
  };
}

const holding = (symbol: string, sector: string, quantity: number, pricePaise: number) => ({
  symbol, sector, quantity, pricePaise, marketValuePaise: quantity * pricePaise
});

describe("risk guardian calculations", () => {
  it("computes equity, buying power and concentration from cash and holdings", () => {
    // Equity 100,000 = cash 50,000 + ALFA 30,000 + BETA 20,000; 5,000 reserved for open buys.
    const report = calculateRiskGuardian(input({
      reservedPaise: 5_000,
      holdings: [holding("ALFA", "Technology", 30, 1_000), holding("BETA", "Energy", 20, 1_000)]
    }));

    expect(report).toMatchObject({
      equityPaise: 100_000,
      investedPaise: 50_000,
      buyingPowerPaise: 45_000,
      cashPct: 50,
      investedPct: 50
    });
    expect(report.stocks.map((stock) => [stock.symbol, stock.concentrationPct, stock.status])).toEqual([
      ["ALFA", 30, "ok"],
      ["BETA", 20, "ok"]
    ]);
    expect(report.sectors.map((sector) => [sector.name, sector.concentrationPct])).toEqual([["Technology", 30], ["Energy", 20]]);
  });

  it("warns at 80% of a concentration limit and breaches above it, with an exact share count to sell", () => {
    // ALFA 33% (warning: ≥ 32% = 80% of 40%); BETA 45% (breach > 40%).
    const report = calculateRiskGuardian(input({
      cashPaise: 22_000,
      holdings: [holding("ALFA", "Technology", 33, 1_000), holding("BETA", "Energy", 45, 1_000)]
    }));

    expect(report.stocks.find((stock) => stock.symbol === "ALFA")?.status).toBe("warning");
    expect(report.stocks.find((stock) => stock.symbol === "BETA")?.status).toBe("breach");
    expect(report.findings.map((finding) => [finding.alertType, finding.severity, finding.subject])).toEqual([
      ["STOCK_CONCENTRATION_BREACH", "critical", "BETA"],
      ["STOCK_CONCENTRATION_WARNING", "warning", "ALFA"]
    ]);
    const beta = report.recommendations.find((item) => item.id === "stock-BETA");
    // Target value 40% × 100,000 = 40,000; excess 5,000 at ₹10.00 per share = 5 shares.
    expect(beta?.action).toBe("Selling about 5 BETA shares at ₹10.00 brings it back to 40%.");
    expect(beta?.formula).toContain("holding market value ÷ total equity");
    expect(report.findings[0]?.details).toMatchObject({ day: "2026-12-10", subject: "BETA", concentrationPct: 45 });
  });

  it("aggregates holdings into sector exposure and flags a sector breach", () => {
    const report = calculateRiskGuardian(input({
      cashPaise: 30_000,
      holdings: [
        holding("ALFA", "Technology", 35, 1_000),
        holding("GAMA", "Technology", 30, 1_000),
        holding("BETA", "Energy", 5, 1_000)
      ]
    }));

    expect(report.sectors[0]).toMatchObject({ name: "Technology", symbols: ["ALFA", "GAMA"], marketValuePaise: 65_000, concentrationPct: 65, status: "breach" });
    expect(report.findings.some((finding) => finding.alertType === "SECTOR_CONCENTRATION_BREACH" && finding.subject === "Technology")).toBe(true);
  });

  it("measures diversification with the Herfindahl index and effective holdings", () => {
    const equal = calculateRiskGuardian(input({
      holdings: ["A", "B", "C", "D"].map((symbol) => holding(symbol, symbol === "A" ? "One" : "Two", 10, 1_000))
    }));
    expect(equal.diversification).toMatchObject({ hhi: 0.25, effectiveHoldings: 4, rating: "moderate", holdingsCount: 4, sectorCount: 2 });

    // Weights 0.9 and 0.1: HHI = 0.81 + 0.01 = 0.82, effective holdings = 1 / 0.82 = 1.22.
    const skewed = calculateRiskGuardian(input({
      holdings: [holding("A", "One", 90, 1_000), holding("B", "Two", 10, 1_000)]
    }));
    expect(skewed.diversification).toMatchObject({ hhi: 0.82, effectiveHoldings: 1.22, rating: "concentrated" });
    expect(skewed.recommendations.some((item) => item.id === "diversification")).toBe(true);

    expect(calculateRiskGuardian(input()).diversification).toMatchObject({ hhi: 0, effectiveHoldings: 0, rating: "no_holdings" });
  });

  it("counts open buy orders toward the position limit", () => {
    const report = calculateRiskGuardian(input({
      holdings: [holding("ALFA", "Technology", 70, 100), holding("BETA", "Energy", 10, 100)],
      openBuyQuantityBySymbol: { ALFA: 15 },
      rules: { ...rules, maxPositionQuantity: 80 }
    }));

    expect(report.positions).toEqual([
      { symbol: "ALFA", quantity: 70, pendingBuyQuantity: 15, limit: 80, utilisationPct: 106.25, status: "breach" },
      { symbol: "BETA", quantity: 10, pendingBuyQuantity: 0, limit: 80, utilisationPct: 12.5, status: "ok" }
    ]);
    expect(report.recommendations.find((item) => item.id === "position-ALFA")?.action).toBe("Sell or cancel open buys for at least 5 shares.");
  });

  it("measures today's loss from the start-of-day equity and breaches at the limit", () => {
    const warning = calculateRiskGuardian(input({
      cashPaise: 92_000,
      history: { startOfDayEquityPaise: 100_000, peakEquityPaise: 100_000, historicalMaxDrawdownPct: 0 },
      rules: { ...rules, maxDailyLossPaise: 10_000 }
    }));
    expect(warning.dailyLoss).toEqual({
      startOfDayEquityPaise: 100_000,
      pnlPaise: -8_000,
      pnlPct: -8,
      lossPaise: 8_000,
      limitPaise: 10_000,
      utilisationPct: 80,
      status: "warning"
    });

    const breach = calculateRiskGuardian(input({
      cashPaise: 90_000,
      history: { startOfDayEquityPaise: 100_000, peakEquityPaise: 100_000, historicalMaxDrawdownPct: 0 },
      rules: { ...rules, maxDailyLossPaise: 10_000 }
    }));
    expect(breach.dailyLoss.status).toBe("breach");
    expect(breach.findings.map((finding) => finding.alertType)).toContain("DAILY_LOSS_LIMIT_BREACH");

    const gain = calculateRiskGuardian(input({
      cashPaise: 105_000,
      history: { startOfDayEquityPaise: 100_000, peakEquityPaise: 100_000, historicalMaxDrawdownPct: 0 },
      rules: { ...rules, maxDailyLossPaise: 10_000 }
    }));
    expect(gain.dailyLoss).toMatchObject({ pnlPaise: 5_000, lossPaise: 0, status: "ok" });
  });

  it("treats an account with no history as flat for the day", () => {
    const report = calculateRiskGuardian(input({ rules: { ...rules, maxDailyLossPaise: 1 } }));
    expect(report.dailyLoss).toMatchObject({ startOfDayEquityPaise: 50_000, pnlPaise: 0, lossPaise: 0, status: "ok" });
    expect(report.drawdown).toMatchObject({ peakEquityPaise: 50_000, currentPct: 0 });
  });

  it("measures drawdown from the peak since the last reset", () => {
    const report = calculateRiskGuardian(input({
      cashPaise: 75_000,
      history: { startOfDayEquityPaise: 80_000, peakEquityPaise: 100_000, historicalMaxDrawdownPct: 30 },
      rules: { ...rules, maxDrawdownPct: 25 }
    }));
    expect(report.drawdown).toEqual({ peakEquityPaise: 100_000, currentPct: 25, maxPct: 30, limitPct: 25, status: "breach" });
    expect(report.recommendations.find((item) => item.id === "drawdown")?.formula).toContain("peak equity");

    const newHigh = calculateRiskGuardian(input({
      cashPaise: 120_000,
      history: { startOfDayEquityPaise: 100_000, peakEquityPaise: 100_000, historicalMaxDrawdownPct: 3 },
      rules: { ...rules, maxDrawdownPct: 25 }
    }));
    expect(newHigh.drawdown).toMatchObject({ peakEquityPaise: 120_000, currentPct: 0, maxPct: 3, status: "ok" });
  });

  it("reports unset optional limits as not_set and raises no findings for them", () => {
    const report = calculateRiskGuardian(input({
      cashPaise: 10_000,
      history: { startOfDayEquityPaise: 100_000, peakEquityPaise: 100_000, historicalMaxDrawdownPct: 0 }
    }));
    expect(report.dailyLoss.status).toBe("not_set");
    expect(report.drawdown.status).toBe("not_set");
    expect(report.findings).toEqual([]);
  });

  it("recommends releasing reservations when buying power is low", () => {
    const report = calculateRiskGuardian(input({ cashPaise: 100_000, reservedPaise: 97_000 }));
    expect(report.buyingPowerPaise).toBe(3_000);
    expect(report.recommendations.find((item) => item.id === "buying-power")).toMatchObject({
      severity: "info",
      action: "Cancelling open buy orders releases their reserved cash."
    });
  });

  it("rounds percentages half-up with exact integer arithmetic and formats rupees", () => {
    expect(roundedPercent(1n, 3n)).toBe(33.33);
    expect(roundedPercent(2n, 3n)).toBe(66.67);
    expect(roundedPercent(-1n, 8n)).toBe(-12.5);
    expect(roundedPercent(5n, 0n)).toBe(0);
    expect(formatRupees(12_345_678)).toBe("₹1,23,456.78");
    expect(formatRupees(-5)).toBe("-₹0.05");
  });

  it("uses the Asia/Kolkata calendar day for the trading day", () => {
    expect(tradingDay(new Date("2026-12-10T18:29:59.000Z"))).toBe("2026-12-10");
    expect(tradingDay(new Date("2026-12-10T18:30:00.000Z"))).toBe("2026-12-11");
  });
});
