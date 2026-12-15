import type {
  OrderInvestigationEventCategory,
  OrderInvestigationResponse,
  OrderInvestigationStage
} from "@tradewise/shared";
import { humanizeOrderEvent } from "./portfolio-replay.js";

export interface InvestigationOrderInput {
  id: string;
  accountId: string;
  instrumentId: string;
  symbol: string;
  side: "buy" | "sell";
  type: "market" | "limit";
  quantity: number;
  limitPricePaise: number | null;
  filledQuantity: number;
  status: OrderInvestigationResponse["order"]["status"];
  idempotencyKey: string | null;
  createdAt: string;
  cancelReason: string | null;
  reservedAmountPaise: number;
}

export interface InvestigationEventInput {
  id: string;
  eventType: string;
  sequenceNumber: number;
  payload: Record<string, unknown>;
  requestId: string | null;
  createdAt: string;
}

export interface InvestigationFillInput {
  id: string;
  takerOrderId: string;
  pricePaise: number;
  quantity: number;
  executedAt: string;
  executionSequence: number;
}

export interface InvestigationLedgerInput {
  id: string;
  fillId: string | null;
  entryType: string;
  amountPaise: number;
  balanceAfterPaise: number;
  realizedPnlPaise: number;
  createdAt: string;
}

const EVENT_CATEGORIES: Record<string, OrderInvestigationEventCategory> = {
  ORDER_VALIDATED: "validation",
  RISK_CHECK_PASSED: "risk",
  RISK_CHECK_FAILED: "risk",
  RISK_REJECTED: "rejection",
  ORDER_ACCEPTED: "lifecycle",
  ORDER_MATCHED: "matching",
  ORDER_OPEN: "lifecycle",
  ORDER_FILLED: "fill",
  ORDER_PARTIALLY_FILLED: "fill",
  ORDER_FILL_DETAIL: "fill",
  ORDER_CANCELLED: "cancellation"
};

const CANCEL_REASONS: Record<string, string> = {
  USER_CANCELLED: "Cancelled by the account owner; any reserved cash was released.",
  ACCOUNT_RESET: "Cancelled automatically when the virtual account was reset.",
  NO_LIQUIDITY: "Market order found no further resting liquidity, so the unfilled remainder was cancelled.",
  QUOTE_REFRESH: "Market-maker quote was withdrawn because the reference price moved away from it.",
  CANCELLED: "Order was cancelled."
};

export function describeCancelReason(reason: string | null | undefined): string | null {
  if (reason === null || reason === undefined || reason === "") {
    return null;
  }
  return CANCEL_REASONS[reason] ?? reason;
}

function numberField(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key];
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringField(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function formatPaise(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const absolute = Math.abs(paise);
  return `${sign}₹${Math.floor(absolute / 100).toLocaleString("en-IN")}.${String(absolute % 100).padStart(2, "0")}`;
}

function riskDetail(payload: Record<string, unknown>): string | undefined {
  const notional = numberField(payload, "orderNotionalPaise");
  const rules = payload.rules;
  if (notional === undefined || typeof rules !== "object" || rules === null) {
    return undefined;
  }
  const values = rules as Record<string, unknown>;
  const parts = [`order notional ${formatPaise(notional)}`];
  const maxNotional = numberField(values, "maxOrderNotionalPaise");
  if (maxNotional !== undefined) parts.push(`limit ${formatPaise(maxNotional)}`);
  const stock = numberField(values, "maxSingleStockConcentrationPct");
  if (stock !== undefined) parts.push(`single-stock cap ${stock}%`);
  const sector = numberField(values, "maxSectorConcentrationPct");
  if (sector !== undefined) parts.push(`sector cap ${sector}%`);
  return parts.join(", ");
}

/**
 * Builds the investigation view for one order purely from persisted rows.
 * No stage is invented: a stage without a recorded event is reported as "not_recorded".
 */
export function buildOrderInvestigation(input: {
  order: InvestigationOrderInput;
  events: InvestigationEventInput[];
  fills: InvestigationFillInput[];
  ledger: InvestigationLedgerInput[];
  viewer: "owner" | "admin";
}): OrderInvestigationResponse {
  const { order, viewer } = input;
  const events = [...input.events].sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  const fills = [...input.fills].sort((a, b) => a.executionSequence - b.executionSequence);
  const byType = (type: string) => events.find((event) => event.eventType === type);
  const fillIds = new Set(fills.map((fill) => fill.id));

  const requestIds = [...new Set(events.map((event) => event.requestId).filter((id): id is string => id !== null))];
  const systemGenerated = events.some((event) => event.payload.source === "market-maker");
  const placedEvent = events[0];

  const stages: OrderInvestigationStage[] = [];
  stages.push({
    key: "placement",
    label: "Order placed",
    status: "passed",
    detail: `${order.side.toUpperCase()} ${order.type.toUpperCase()} for ${order.quantity} ${order.symbol} shares` +
      (order.limitPricePaise === null ? " at the market price" : ` with a ${formatPaise(order.limitPricePaise)} limit`) +
      (order.idempotencyKey === null ? "." : `, idempotency key ${order.idempotencyKey}.`),
    at: order.createdAt
  });

  stages.push(systemGenerated
    ? {
        key: "authentication",
        label: "Authentication",
        status: "system",
        detail: "Created by the platform market maker, not by an authenticated user request.",
        at: placedEvent?.createdAt ?? null
      }
    : requestIds.length > 0
      ? {
          key: "authentication",
          label: "Authentication",
          status: "passed",
          detail: `Signed-in request ${requestIds[0]} placed this order for the owning account.`,
          at: placedEvent?.createdAt ?? null
        }
      : {
          key: "authentication",
          label: "Authentication",
          status: "not_recorded",
          detail: "No request identifier was stored with this order's events.",
          at: null
        });

  const validated = byType("ORDER_VALIDATED");
  stages.push(validated === undefined
    ? {
        key: "validation",
        label: "Request validation",
        status: "not_recorded",
        detail: systemGenerated ? "Market-maker orders are generated internally without request validation." : "No validation event was recorded.",
        at: null
      }
    : {
        key: "validation",
        label: "Request validation",
        status: "passed",
        detail: humanizeOrderEvent(validated.eventType, validated.payload),
        at: validated.createdAt
      });

  const riskFailed = byType("RISK_REJECTED") ?? byType("RISK_CHECK_FAILED");
  const riskPassed = byType("RISK_CHECK_PASSED");
  if (riskFailed !== undefined) {
    const failedCheck = byType("RISK_CHECK_FAILED") ?? riskFailed;
    const rule = stringField(riskFailed.payload, "rule");
    const current = numberField(riskFailed.payload, "currentPct");
    const projected = numberField(riskFailed.payload, "projectedPct");
    const extra = [
      rule === undefined ? undefined : `rule ${rule}`,
      current === undefined ? undefined : `current ${current}%`,
      projected === undefined ? undefined : `projected ${projected}%`,
      riskDetail(failedCheck.payload)
    ].filter((part): part is string => part !== undefined);
    stages.push({
      key: "risk",
      label: "Pre-trade risk",
      status: "failed",
      detail: humanizeOrderEvent(riskFailed.eventType, riskFailed.payload) + (extra.length === 0 ? "" : ` (${extra.join("; ")})`),
      at: riskFailed.createdAt
    });
  } else if (riskPassed !== undefined) {
    const detail = riskDetail(riskPassed.payload);
    stages.push({
      key: "risk",
      label: "Pre-trade risk",
      status: "passed",
      detail: humanizeOrderEvent(riskPassed.eventType, riskPassed.payload) +
        (detail === undefined ? " (rule values were not recorded for this order)." : ` (${detail}).`),
      at: riskPassed.createdAt
    });
  } else {
    stages.push({
      key: "risk",
      label: "Pre-trade risk",
      status: "not_recorded",
      detail: systemGenerated ? "Market-maker orders bypass user risk rules." : "No risk decision was recorded.",
      at: null
    });
  }

  const matched = byType("ORDER_MATCHED");
  if (riskFailed !== undefined) {
    stages.push({ key: "matching", label: "Matching engine", status: "skipped", detail: "The order never reached the order book because risk checks rejected it.", at: null });
  } else if (matched !== undefined) {
    const considered = numberField(matched.payload, "restingOrdersConsidered");
    const fillCount = numberField(matched.payload, "fillCount") ?? 0;
    stages.push({
      key: "matching",
      label: "Matching engine",
      status: "passed",
      detail: `${fillCount} fill${fillCount === 1 ? "" : "s"} on arrival` +
        (considered === undefined ? "" : ` against ${considered} resting opposite order${considered === 1 ? "" : "s"}`) +
        `; prices cross when the buy limit is at or above the sell limit, and each fill executes at the resting order's price.`,
      at: matched.createdAt
    });
  } else {
    stages.push({
      key: "matching",
      label: "Matching engine",
      status: systemGenerated ? "system" : "not_recorded",
      detail: systemGenerated ? "Rested directly in the book as platform liquidity; it fills when an incoming order crosses its price." : "No matching decision was recorded.",
      at: null
    });
  }

  const filledQuantity = order.filledQuantity;
  const remainingQuantity = Math.max(order.quantity - filledQuantity, 0);
  const cancelText = describeCancelReason(order.cancelReason);
  const outcome: OrderInvestigationStage = (() => {
    switch (order.status) {
      case "filled":
        return { key: "outcome", label: "Outcome", status: "passed", detail: `Fully filled: ${filledQuantity} of ${order.quantity} shares.`, at: events.at(-1)?.createdAt ?? null };
      case "partially_filled":
        return { key: "outcome", label: "Outcome", status: "pending", detail: `Partially filled: ${filledQuantity} of ${order.quantity} shares; ${remainingQuantity} resting in the book.`, at: events.at(-1)?.createdAt ?? null };
      case "open":
        return { key: "outcome", label: "Outcome", status: "pending", detail: `Resting in the book with ${remainingQuantity} shares unfilled.`, at: events.at(-1)?.createdAt ?? null };
      case "cancelled":
        return { key: "outcome", label: "Outcome", status: "failed", detail: `Cancelled after filling ${filledQuantity} of ${order.quantity} shares. ${cancelText ?? "No cancellation reason was stored."}`, at: byType("ORDER_CANCELLED")?.createdAt ?? null };
      case "rejected":
        return { key: "outcome", label: "Outcome", status: "failed", detail: `Rejected: ${order.cancelReason ?? "no rejection reason was stored."}`, at: riskFailed?.createdAt ?? null };
      default:
        return { key: "outcome", label: "Outcome", status: "pending", detail: "Order is pending.", at: null };
    }
  })();
  stages.push(outcome);

  const ledgerEntries = input.ledger.map((entry) => ({
    id: entry.id,
    fillId: entry.fillId,
    entryType: entry.entryType,
    amountPaise: entry.amountPaise,
    balanceAfterPaise: entry.balanceAfterPaise,
    realizedPnlPaise: entry.realizedPnlPaise,
    linkedBy: entry.fillId !== null && fillIds.has(entry.fillId) ? "fill" as const : "transaction" as const,
    createdAt: entry.createdAt
  }));

  const feeByFill = new Map<string, number>();
  for (const entry of ledgerEntries) {
    if (entry.entryType === "fee" && entry.fillId !== null) {
      feeByFill.set(entry.fillId, (feeByFill.get(entry.fillId) ?? 0) - entry.amountPaise);
    }
  }

  let cashChange = 0;
  let reservedChange = 0;
  let realizedPnl = 0;
  let fees = 0;
  for (const entry of ledgerEntries) {
    if (entry.entryType === "reserve" || entry.entryType === "release") {
      reservedChange -= entry.amountPaise;
    } else {
      cashChange += entry.amountPaise;
    }
    if (entry.entryType === "fee") fees -= entry.amountPaise;
    if (entry.entryType === "trade_credit") realizedPnl += entry.realizedPnlPaise;
  }
  const filledFromFills = fills.reduce((total, fill) => total + fill.quantity, 0);
  const notional = fills.reduce((total, fill) => total + fill.pricePaise * fill.quantity, 0);

  return {
    viewer,
    order: {
      id: order.id,
      accountId: order.accountId,
      instrumentId: order.instrumentId,
      symbol: order.symbol,
      side: order.side,
      type: order.type,
      quantity: order.quantity,
      limitPricePaise: order.limitPricePaise,
      filledQuantity,
      remainingQuantity,
      status: order.status,
      idempotencyKey: order.idempotencyKey,
      createdAt: order.createdAt,
      cancelReason: order.cancelReason,
      cancelReasonText: cancelText,
      reservedAmountPaise: order.reservedAmountPaise,
      averageFillPricePaise: filledFromFills === 0 ? null : Math.round(notional / filledFromFills)
    },
    stages,
    events: events.map((event) => ({
      id: event.id,
      eventType: event.eventType,
      category: EVENT_CATEGORIES[event.eventType] ?? "lifecycle",
      sequenceNumber: event.sequenceNumber,
      message: humanizeOrderEvent(event.eventType, event.payload),
      payload: event.payload,
      requestId: event.requestId,
      createdAt: event.createdAt
    })),
    fills: fills.map((fill) => ({
      id: fill.id,
      role: fill.takerOrderId === order.id ? "taker" as const : "maker" as const,
      pricePaise: fill.pricePaise,
      quantity: fill.quantity,
      notionalPaise: fill.pricePaise * fill.quantity,
      feePaise: feeByFill.get(fill.id) ?? null,
      executionSequence: fill.executionSequence,
      executedAt: fill.executedAt
    })),
    ledger: ledgerEntries,
    impact: {
      cashChangePaise: cashChange,
      reservedChangePaise: reservedChange,
      sharesChange: order.side === "buy" ? filledFromFills : -filledFromFills,
      feesPaise: fees,
      realizedPnlPaise: realizedPnl
    }
  };
}
