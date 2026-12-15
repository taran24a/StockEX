// Risk guardian: pure calculations over persisted portfolio data. Every figure is integer paise or a
// percentage rounded to two decimals with bigint arithmetic, so results are exact and reproducible.
// The formulas are documented in docs/risk-guardian.md and repeated in each recommendation.
import type { PreTradeRiskRules } from "./pre-trade-risk.js";

export interface GuardianRules extends PreTradeRiskRules {
  maxPositionQuantity: number | null;
  maxDailyLossPaise: number | null;
  maxDrawdownPct: number | null;
}

export interface GuardianHolding {
  symbol: string;
  sector: string;
  quantity: number;
  pricePaise: number;
  marketValuePaise: number;
}

export interface EquityHistory {
  // Equity at the start of the current trading day (Asia/Kolkata), or the first recorded equity today
  // when the account opened or was reset today. Null when no equity has ever been recorded.
  startOfDayEquityPaise: number | null;
  // Highest recorded equity since the last virtual reset (current equity is included by the caller).
  peakEquityPaise: number | null;
  // Largest peak-to-trough fall in recorded equity since the last reset, in percent.
  historicalMaxDrawdownPct: number;
}

export interface GuardianInput {
  cashPaise: number;
  reservedPaise: number;
  holdings: GuardianHolding[];
  openBuyQuantityBySymbol: Record<string, number>;
  history: EquityHistory;
  rules: GuardianRules;
  day: string;
}

export type LimitStatus = "ok" | "warning" | "breach" | "not_set";
export type FindingSeverity = "info" | "warning" | "critical";

export interface RiskFinding {
  alertType: string;
  severity: Exclude<FindingSeverity, "info">;
  subject: string;
  message: string;
  details: Record<string, unknown>;
}

export interface RiskRecommendation {
  id: string;
  severity: FindingSeverity;
  title: string;
  explanation: string;
  formula: string;
  action: string | null;
}

export const WARNING_RATIO_PCT = 80;

export function roundedPercent(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) return 0;
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  const value = Number((magnitude * 10_000n + denominator / 2n) / denominator) / 100;
  return negative ? -value : value;
}

export function formatRupees(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const magnitude = Math.abs(paise);
  const whole = Math.floor(magnitude / 100).toLocaleString("en-IN");
  return `${sign}₹${whole}.${(magnitude % 100).toString().padStart(2, "0")}`;
}

// A limit is "warning" once usage reaches 80% of it and "breach" once usage exceeds it (or reaches it,
// for the daily-loss and drawdown stops, which block new buys at the limit).
function statusFor(usage: bigint, limit: bigint, inclusiveBreach: boolean): LimitStatus {
  if (limit <= 0n) return "not_set";
  if (inclusiveBreach ? usage >= limit : usage > limit) return "breach";
  if (usage * 100n >= limit * BigInt(WARNING_RATIO_PCT)) return "warning";
  return "ok";
}

function basisPoints(pct: number): bigint {
  return BigInt(Math.round(pct * 100));
}

export function calculateRiskGuardian(input: GuardianInput) {
  const { rules } = input;
  const cash = BigInt(input.cashPaise);
  const reserved = BigInt(input.reservedPaise);
  const invested = input.holdings.reduce((total, holding) => total + BigInt(holding.marketValuePaise), 0n);
  const equity = cash + invested;
  const buyingPower = cash - reserved;

  // Concentration: market value / total equity.
  const stocks = [...input.holdings]
    .sort((left, right) => right.marketValuePaise - left.marketValuePaise || left.symbol.localeCompare(right.symbol))
    .map((holding) => {
      const value = BigInt(holding.marketValuePaise);
      return {
        symbol: holding.symbol,
        sector: holding.sector,
        quantity: holding.quantity,
        pricePaise: holding.pricePaise,
        marketValuePaise: holding.marketValuePaise,
        concentrationPct: roundedPercent(value, equity),
        limitPct: rules.maxSingleStockConcentrationPct,
        status: statusFor(value * 10_000n, equity * basisPoints(rules.maxSingleStockConcentrationPct), false)
      };
    });
  const sectorValues = new Map<string, { value: bigint; symbols: string[] }>();
  for (const holding of input.holdings) {
    const entry = sectorValues.get(holding.sector) ?? { value: 0n, symbols: [] };
    entry.value += BigInt(holding.marketValuePaise);
    entry.symbols.push(holding.symbol);
    sectorValues.set(holding.sector, entry);
  }
  const sectors = [...sectorValues]
    .sort((left, right) => (right[1].value > left[1].value ? 1 : right[1].value < left[1].value ? -1 : left[0].localeCompare(right[0])))
    .map(([name, { value, symbols }]) => ({
      name,
      symbols: symbols.sort(),
      marketValuePaise: Number(value),
      concentrationPct: roundedPercent(value, equity),
      limitPct: rules.maxSectorConcentrationPct,
      status: statusFor(value * 10_000n, equity * basisPoints(rules.maxSectorConcentrationPct), false)
    }));

  // Diversification: Herfindahl-Hirschman index over invested weights, HHI = Σ wᵢ² with wᵢ = valueᵢ / invested.
  // Effective number of holdings = 1 / HHI (equal-weight equivalent).
  let hhiScaled = 0n; // HHI × 10,000 (i.e. in basis points)
  if (invested > 0n) {
    const squares = input.holdings.reduce((total, holding) => {
      const value = BigInt(holding.marketValuePaise);
      return total + value * value;
    }, 0n);
    hhiScaled = (squares * 10_000n + (invested * invested) / 2n) / (invested * invested);
  }
  const hhi = Number(hhiScaled) / 10_000;
  const effectiveHoldings = hhiScaled === 0n ? 0 : Math.round((10_000 / Number(hhiScaled)) * 100) / 100;
  const rating = input.holdings.length === 0
    ? "no_holdings"
    : effectiveHoldings < 2 ? "concentrated" : effectiveHoldings < 5 ? "moderate" : "diversified";

  // Position limits: projected shares = held + remaining quantity of open buy orders.
  const positions = stocks.map((stock) => {
    const pendingBuy = input.openBuyQuantityBySymbol[stock.symbol] ?? 0;
    const committed = stock.quantity + pendingBuy;
    return {
      symbol: stock.symbol,
      quantity: stock.quantity,
      pendingBuyQuantity: pendingBuy,
      limit: rules.maxPositionQuantity,
      utilisationPct: rules.maxPositionQuantity === null ? null : roundedPercent(BigInt(committed), BigInt(rules.maxPositionQuantity)),
      status: rules.maxPositionQuantity === null
        ? "not_set" as const
        : statusFor(BigInt(committed), BigInt(rules.maxPositionQuantity), false)
    };
  });

  // Daily P&L = equity now − equity at the start of the day. Daily loss = max(0, −daily P&L).
  const startOfDay = input.history.startOfDayEquityPaise === null ? equity : BigInt(input.history.startOfDayEquityPaise);
  const dailyPnl = equity - startOfDay;
  const dailyLoss = dailyPnl < 0n ? -dailyPnl : 0n;
  const daily = {
    startOfDayEquityPaise: Number(startOfDay),
    pnlPaise: Number(dailyPnl),
    pnlPct: roundedPercent(dailyPnl, startOfDay),
    lossPaise: Number(dailyLoss),
    limitPaise: rules.maxDailyLossPaise,
    utilisationPct: rules.maxDailyLossPaise === null ? null : roundedPercent(dailyLoss, BigInt(rules.maxDailyLossPaise)),
    status: rules.maxDailyLossPaise === null ? "not_set" as const : statusFor(dailyLoss, BigInt(rules.maxDailyLossPaise), true)
  };

  // Drawdown = (peak equity − current equity) / peak equity, peak taken since the last reset.
  const recordedPeak = input.history.peakEquityPaise === null ? 0n : BigInt(input.history.peakEquityPaise);
  const peak = recordedPeak > equity ? recordedPeak : equity;
  const currentDrawdownPct = roundedPercent(peak - equity, peak);
  const drawdown = {
    peakEquityPaise: Number(peak),
    currentPct: currentDrawdownPct,
    maxPct: Math.max(input.history.historicalMaxDrawdownPct, currentDrawdownPct),
    limitPct: rules.maxDrawdownPct,
    status: rules.maxDrawdownPct === null
      ? "not_set" as const
      : statusFor((peak - equity) * 10_000n, peak * basisPoints(rules.maxDrawdownPct), true)
  };

  const findings: RiskFinding[] = [];
  const recommendations: RiskRecommendation[] = [];
  const day = input.day;

  for (const stock of stocks) {
    if (stock.status === "ok") continue;
    const breach = stock.status === "breach";
    const targetValue = equity * basisPoints(rules.maxSingleStockConcentrationPct) / 10_000n;
    const excess = BigInt(stock.marketValuePaise) - targetValue;
    const sharesToSell = breach && stock.pricePaise > 0
      ? Number((excess + BigInt(stock.pricePaise) - 1n) / BigInt(stock.pricePaise))
      : 0;
    const message = breach
      ? `${stock.symbol} is ${stock.concentrationPct}% of equity, above your ${stock.limitPct}% single-stock limit`
      : `${stock.symbol} is ${stock.concentrationPct}% of equity, within ${WARNING_RATIO_PCT}% of your ${stock.limitPct}% single-stock limit`;
    findings.push({
      alertType: breach ? "STOCK_CONCENTRATION_BREACH" : "STOCK_CONCENTRATION_WARNING",
      severity: breach ? "critical" : "warning",
      subject: stock.symbol,
      message,
      details: { day, subject: stock.symbol, concentrationPct: stock.concentrationPct, limitPct: stock.limitPct, marketValuePaise: stock.marketValuePaise, equityPaise: Number(equity) }
    });
    recommendations.push({
      id: `stock-${stock.symbol}`,
      severity: breach ? "critical" : "warning",
      title: breach ? `Reduce ${stock.symbol}` : `${stock.symbol} is close to its limit`,
      explanation: `${message}. Holding value ${formatRupees(stock.marketValuePaise)} against total equity ${formatRupees(Number(equity))}. New buys of ${stock.symbol} that push it over the limit are rejected.`,
      formula: "concentration = holding market value ÷ total equity (cash + market value of all holdings)",
      action: breach
        ? `Selling about ${sharesToSell.toLocaleString("en-IN")} ${stock.symbol} shares at ${formatRupees(stock.pricePaise)} brings it back to ${stock.limitPct}%.`
        : `Avoid adding to ${stock.symbol}; it can grow by about ${formatRupees(Number(targetValue - BigInt(stock.marketValuePaise)))} before reaching the limit.`
    });
  }

  for (const sector of sectors) {
    if (sector.status === "ok") continue;
    const breach = sector.status === "breach";
    const message = breach
      ? `${sector.name} sector is ${sector.concentrationPct}% of equity, above your ${sector.limitPct}% sector limit`
      : `${sector.name} sector is ${sector.concentrationPct}% of equity, within ${WARNING_RATIO_PCT}% of your ${sector.limitPct}% sector limit`;
    findings.push({
      alertType: breach ? "SECTOR_CONCENTRATION_BREACH" : "SECTOR_CONCENTRATION_WARNING",
      severity: breach ? "critical" : "warning",
      subject: sector.name,
      message,
      details: { day, subject: sector.name, concentrationPct: sector.concentrationPct, limitPct: sector.limitPct, symbols: sector.symbols }
    });
    const excess = BigInt(sector.marketValuePaise) - equity * basisPoints(rules.maxSectorConcentrationPct) / 10_000n;
    recommendations.push({
      id: `sector-${sector.name}`,
      severity: breach ? "critical" : "warning",
      title: breach ? `Reduce ${sector.name} exposure` : `${sector.name} exposure is close to its limit`,
      explanation: `${message}. Holdings in this sector: ${sector.symbols.join(", ")}.`,
      formula: "sector concentration = Σ market value of holdings in the sector ÷ total equity",
      action: breach
        ? `Reduce ${sector.name} holdings by about ${formatRupees(Number(excess))}, or add holdings in other sectors.`
        : `New ${sector.name} buys will soon be rejected; consider other sectors.`
    });
  }

  for (const position of positions) {
    if (position.status !== "warning" && position.status !== "breach") continue;
    const breach = position.status === "breach";
    const committed = position.quantity + position.pendingBuyQuantity;
    const message = breach
      ? `${position.symbol}: ${committed.toLocaleString("en-IN")} shares held or on order, above your ${position.limit!.toLocaleString("en-IN")}-share position limit`
      : `${position.symbol}: ${committed.toLocaleString("en-IN")} of ${position.limit!.toLocaleString("en-IN")} allowed shares (${position.utilisationPct}%)`;
    findings.push({
      alertType: breach ? "POSITION_LIMIT_BREACH" : "POSITION_LIMIT_WARNING",
      severity: breach ? "critical" : "warning",
      subject: position.symbol,
      message,
      details: { day, subject: position.symbol, quantity: position.quantity, pendingBuyQuantity: position.pendingBuyQuantity, limit: position.limit }
    });
    recommendations.push({
      id: `position-${position.symbol}`,
      severity: breach ? "critical" : "warning",
      title: breach ? `${position.symbol} is over its position limit` : `${position.symbol} is near its position limit`,
      explanation: `${message}. Buy orders that would take the total above the limit are rejected.`,
      formula: "position usage = (shares held + remaining shares on open buy orders) ÷ position limit",
      action: breach ? `Sell or cancel open buys for at least ${(committed - position.limit!).toLocaleString("en-IN")} shares.` : null
    });
  }

  if (daily.status === "warning" || daily.status === "breach") {
    const breach = daily.status === "breach";
    const message = breach
      ? `Today's loss of ${formatRupees(daily.lossPaise)} has reached your ${formatRupees(daily.limitPaise!)} daily loss limit`
      : `Today's loss of ${formatRupees(daily.lossPaise)} is ${daily.utilisationPct}% of your ${formatRupees(daily.limitPaise!)} daily loss limit`;
    findings.push({
      alertType: breach ? "DAILY_LOSS_LIMIT_BREACH" : "DAILY_LOSS_LIMIT_WARNING",
      severity: breach ? "critical" : "warning",
      subject: "account",
      message,
      details: { day, subject: "account", lossPaise: daily.lossPaise, limitPaise: daily.limitPaise, startOfDayEquityPaise: daily.startOfDayEquityPaise }
    });
    recommendations.push({
      id: "daily-loss",
      severity: breach ? "critical" : "warning",
      title: breach ? "Daily loss limit reached" : "Approaching your daily loss limit",
      explanation: `${message}. Equity started the day at ${formatRupees(daily.startOfDayEquityPaise)} and is now ${formatRupees(Number(equity))}.`,
      formula: "daily loss = max(0, equity at start of day − current equity); the day starts at 00:00 Asia/Kolkata",
      action: breach
        ? "New buy orders are blocked until the next trading day. Sells and cancellations are still allowed."
        : "Consider reducing position sizes for the rest of the day."
    });
  }

  if (drawdown.status === "warning" || drawdown.status === "breach") {
    const breach = drawdown.status === "breach";
    const message = breach
      ? `Equity is ${drawdown.currentPct}% below its peak, at or beyond your ${drawdown.limitPct}% drawdown limit`
      : `Equity is ${drawdown.currentPct}% below its peak, approaching your ${drawdown.limitPct}% drawdown limit`;
    findings.push({
      alertType: breach ? "DRAWDOWN_LIMIT_BREACH" : "DRAWDOWN_LIMIT_WARNING",
      severity: breach ? "critical" : "warning",
      subject: "account",
      message,
      details: { day, subject: "account", currentPct: drawdown.currentPct, limitPct: drawdown.limitPct, peakEquityPaise: drawdown.peakEquityPaise }
    });
    recommendations.push({
      id: "drawdown",
      severity: breach ? "critical" : "warning",
      title: breach ? "Drawdown limit reached" : "Drawdown is approaching your limit",
      explanation: `${message}. Peak equity ${formatRupees(drawdown.peakEquityPaise)}, current equity ${formatRupees(Number(equity))}.`,
      formula: "drawdown = (peak equity since last reset − current equity) ÷ peak equity",
      action: breach
        ? "New buy orders are blocked until equity recovers above the limit or you raise it. Sells are still allowed."
        : "Review losing positions before adding new risk."
    });
  }

  if (input.holdings.length > 0 && rating === "concentrated") {
    recommendations.push({
      id: "diversification",
      severity: "info",
      title: "Portfolio is concentrated",
      explanation: `Your holdings behave like ${effectiveHoldings} equally weighted positions across ${sectors.length} sector${sectors.length === 1 ? "" : "s"}. A single price move in your largest holding affects most of your invested value.`,
      formula: "effective holdings = 1 ÷ Σ(weight²), weight = holding value ÷ total invested value",
      action: "Spreading new purchases across more instruments and sectors raises the effective number of holdings."
    });
  }

  if (equity > 0n && buyingPower * 100n < equity * 5n) {
    recommendations.push({
      id: "buying-power",
      severity: "info",
      title: "Low buying power",
      explanation: `Available buying power is ${formatRupees(Number(buyingPower))} (${roundedPercent(buyingPower, equity)}% of equity); ${formatRupees(Number(reserved))} is reserved by open buy orders.`,
      formula: "buying power = cash − cash reserved for open buy orders",
      action: reserved > 0n ? "Cancelling open buy orders releases their reserved cash." : null
    });
  }

  return {
    equityPaise: Number(equity),
    cashPaise: input.cashPaise,
    reservedPaise: input.reservedPaise,
    buyingPowerPaise: Number(buyingPower),
    investedPaise: Number(invested),
    cashPct: roundedPercent(cash, equity),
    investedPct: roundedPercent(invested, equity),
    stocks,
    sectors,
    diversification: {
      holdingsCount: input.holdings.length,
      sectorCount: sectors.length,
      hhi,
      effectiveHoldings,
      largestPositionPct: stocks[0]?.concentrationPct ?? 0,
      rating
    },
    positions,
    dailyLoss: daily,
    drawdown,
    findings,
    recommendations
  };
}

export type RiskGuardianReport = ReturnType<typeof calculateRiskGuardian>;

// Trading day key in the exchange time zone, used to de-duplicate monitoring alerts per day.
export function tradingDay(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

export function guardianRulesFromRow(row: {
  max_order_notional: string | number;
  max_concentration_pct: string | number;
  max_sector_concentration_pct: string | number;
  max_position_quantity?: string | number | null;
  max_daily_loss?: string | number | null;
  max_drawdown_pct?: string | number | null;
}, toInteger: (value: string | number, description: string) => number): GuardianRules {
  const optional = (value: string | number | null | undefined, description: string) =>
    value === null || value === undefined ? null : toInteger(value, description);
  return {
    maxOrderNotionalPaise: toInteger(row.max_order_notional, "maximum order notional"),
    maxSingleStockConcentrationPct: Number(row.max_concentration_pct),
    maxSectorConcentrationPct: Number(row.max_sector_concentration_pct),
    maxPositionQuantity: optional(row.max_position_quantity, "maximum position quantity"),
    maxDailyLossPaise: optional(row.max_daily_loss, "maximum daily loss"),
    maxDrawdownPct: row.max_drawdown_pct === null || row.max_drawdown_pct === undefined ? null : Number(row.max_drawdown_pct)
  };
}
