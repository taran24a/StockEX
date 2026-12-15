export interface PreTradeRiskRules {
  maxOrderNotionalPaise: number;
  maxSingleStockConcentrationPct: number;
  maxSectorConcentrationPct: number;
  // Optional guardian limits (Phase D). Undefined or null means the limit is not set.
  maxPositionQuantity?: number | null;
  maxDailyLossPaise?: number | null;
  maxDrawdownPct?: number | null;
}

export interface ExistingRiskHolding {
  symbol: string;
  sector: string;
  marketValuePaise: number;
}

export interface PreTradeRiskInput {
  symbol: string;
  sector: string;
  side: "buy" | "sell";
  orderNotionalPaise: number;
  totalEquityPaise: number;
  holdings: ExistingRiskHolding[];
  // Guardian context, needed only when the matching optional limit is set.
  quantity?: number;
  heldQuantity?: number;
  pendingBuyQuantity?: number;
  dailyLossPaise?: number;
  drawdownPct?: number;
}

export interface RiskRejection {
  rule:
    | "MAX_ORDER_NOTIONAL"
    | "MAX_SINGLE_STOCK_CONCENTRATION"
    | "MAX_SECTOR_CONCENTRATION"
    | "MAX_POSITION_QUANTITY"
    | "DAILY_LOSS_LIMIT"
    | "MAX_DRAWDOWN";
  message: string;
  currentPct?: number;
  projectedPct?: number;
}

export const DEFAULT_PRE_TRADE_RISK_RULES: PreTradeRiskRules = {
  maxOrderNotionalPaise: 10_000_000,
  maxSingleStockConcentrationPct: 45,
  maxSectorConcentrationPct: 45
};

function roundedPercent(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n) {
    return 0;
  }
  return Number((numerator * 10_000n + denominator / 2n) / denominator) / 100;
}

function exceedsConcentrationLimit(exposure: bigint, equity: bigint, limitPct: number): boolean {
  return exposure * 10_000n > equity * BigInt(Math.round(limitPct * 100));
}

function formatRupees(paise: number): string {
  const whole = Math.floor(paise / 100);
  const fraction = paise % 100;
  return `₹${whole}.${fraction.toString().padStart(2, "0")}`;
}

function projectedConcentration(
  currentExposure: bigint,
  orderNotional: bigint,
  side: "buy" | "sell",
  totalEquity: bigint,
  limitPct: number,
  label: string,
  rule: RiskRejection["rule"]
): RiskRejection | null {
  const direction = side === "buy" ? orderNotional : -orderNotional;
  const projectedExposure = currentExposure + direction < 0n ? 0n : currentExposure + direction;
  const currentPct = roundedPercent(currentExposure, totalEquity);
  const projectedPct = roundedPercent(projectedExposure, totalEquity);
  const limitBasisPoints = Math.round(limitPct * 100);

  if (projectedExposure * 10_000n > totalEquity * BigInt(limitBasisPoints)) {
    return {
      rule,
      message: `This trade would raise ${label} from ${currentPct}% to ${projectedPct}%, exceeding your ${limitPct}% limit`,
      currentPct,
      projectedPct
    };
  }
  return null;
}

export function evaluatePreTradeRisk(
  input: PreTradeRiskInput,
  rules: PreTradeRiskRules
): RiskRejection | null {
  if (!Number.isSafeInteger(input.orderNotionalPaise) || input.orderNotionalPaise <= 0) {
    throw new RangeError("Order notional must be a positive safe integer");
  }
  for (const [name, value] of Object.entries(rules)) {
    if (value === null || value === undefined) continue;
    const percentRule = name.endsWith("Pct");
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || (percentRule && value > 100)) {
      throw new RangeError(`Risk rule ${name} is invalid`);
    }
  }
  if (!Number.isSafeInteger(input.totalEquityPaise) || input.totalEquityPaise < 0) {
    throw new RangeError("Total equity must be a nonnegative safe integer");
  }
  if (input.orderNotionalPaise > rules.maxOrderNotionalPaise) {
    return {
      rule: "MAX_ORDER_NOTIONAL",
      message: `Order notional ${formatRupees(input.orderNotionalPaise)} exceeds your ${formatRupees(rules.maxOrderNotionalPaise)} maximum`
    };
  }
  // Loss stops and position limits only restrict buys: selling always reduces risk.
  if (input.side === "buy") {
    if (rules.maxDailyLossPaise !== null && rules.maxDailyLossPaise !== undefined &&
        (input.dailyLossPaise ?? 0) >= rules.maxDailyLossPaise) {
      return {
        rule: "DAILY_LOSS_LIMIT",
        message: `Today's loss of ${formatRupees(input.dailyLossPaise ?? 0)} has reached your ${formatRupees(rules.maxDailyLossPaise)} daily loss limit; new buys are blocked until tomorrow`
      };
    }
    if (rules.maxDrawdownPct !== null && rules.maxDrawdownPct !== undefined &&
        (input.drawdownPct ?? 0) >= rules.maxDrawdownPct) {
      return {
        rule: "MAX_DRAWDOWN",
        message: `Equity is ${input.drawdownPct ?? 0}% below its peak, at or beyond your ${rules.maxDrawdownPct}% drawdown limit; new buys are blocked`,
        currentPct: input.drawdownPct ?? 0
      };
    }
    if (rules.maxPositionQuantity !== null && rules.maxPositionQuantity !== undefined && input.quantity !== undefined) {
      const committed = (input.heldQuantity ?? 0) + (input.pendingBuyQuantity ?? 0);
      if (committed + input.quantity > rules.maxPositionQuantity) {
        return {
          rule: "MAX_POSITION_QUANTITY",
          message: `This trade would take ${input.symbol} to ${committed + input.quantity} shares including open buy orders, above your ${rules.maxPositionQuantity}-share position limit`
        };
      }
    }
  }
  if (input.totalEquityPaise === 0) {
    return null;
  }

  const orderNotional = BigInt(input.orderNotionalPaise);
  const totalEquity = BigInt(input.totalEquityPaise);
  const stockExposure = input.holdings
    .filter((holding) => holding.symbol === input.symbol)
    .reduce((total, holding) => total + BigInt(holding.marketValuePaise), 0n);
  const stockRejection = projectedConcentration(
    stockExposure,
    orderNotional,
    input.side,
    totalEquity,
    rules.maxSingleStockConcentrationPct,
    input.symbol,
    "MAX_SINGLE_STOCK_CONCENTRATION"
  );
  if (stockRejection !== null) {
    return stockRejection;
  }

  const sectorExposure = input.holdings
    .filter((holding) => holding.sector === input.sector)
    .reduce((total, holding) => total + BigInt(holding.marketValuePaise), 0n);
  return projectedConcentration(
    sectorExposure,
    orderNotional,
    input.side,
    totalEquity,
    rules.maxSectorConcentrationPct,
    input.sector,
    "MAX_SECTOR_CONCENTRATION"
  );
}

export function findRiskWarnings(
  holdings: ExistingRiskHolding[],
  totalEquityPaise: number,
  rules: PreTradeRiskRules
): string[] {
  if (totalEquityPaise <= 0) {
    return [];
  }
  const totalEquity = BigInt(totalEquityPaise);
  const warnings: string[] = [];
  for (const holding of holdings) {
    const exposure = BigInt(holding.marketValuePaise);
    const concentrationPct = roundedPercent(exposure, totalEquity);
    if (exceedsConcentrationLimit(exposure, totalEquity, rules.maxSingleStockConcentrationPct)) {
      warnings.push(`${holding.symbol} is at ${concentrationPct}%, above your ${rules.maxSingleStockConcentrationPct}% single-stock limit`);
    }
  }
  const sectorExposure = new Map<string, bigint>();
  for (const holding of holdings) {
    sectorExposure.set(
      holding.sector,
      (sectorExposure.get(holding.sector) ?? 0n) + BigInt(holding.marketValuePaise)
    );
  }
  for (const [sector, exposure] of sectorExposure) {
    const concentrationPct = roundedPercent(exposure, totalEquity);
    if (exceedsConcentrationLimit(exposure, totalEquity, rules.maxSectorConcentrationPct)) {
      warnings.push(`${sector} is at ${concentrationPct}%, above your ${rules.maxSectorConcentrationPct}% sector limit`);
    }
  }
  return warnings;
}
