import { describe, expect, it } from "vitest";
import { buildOrderInvestigation, describeCancelReason } from "./order-investigation.js";
import type { InvestigationOrderInput } from "./order-investigation.js";

const orderId = "4b8fbe96-52f4-45b9-a373-195af22bcf22";
const makerId = "5b8fbe96-52f4-45b9-a373-195af22bcf22";
const fillA = "6b8fbe96-52f4-45b9-a373-195af22bcf22";
const fillB = "7b8fbe96-52f4-45b9-a373-195af22bcf22";
const requestId = "8b8fbe96-52f4-45b9-a373-195af22bcf22";

const baseOrder: InvestigationOrderInput = {
  id: orderId,
  accountId: "ac8fbe96-52f4-45b9-a373-195af22bcf22",
  instrumentId: "dc8fbe96-52f4-45b9-a373-195af22bcf22",
  symbol: "ALFA",
  side: "buy",
  type: "limit",
  quantity: 150,
  limitPricePaise: 120_000,
  filledQuantity: 100,
  status: "cancelled",
  idempotencyKey: "key-1",
  createdAt: "2026-12-10T10:00:00.000Z",
  cancelReason: "USER_CANCELLED",
  reservedAmountPaise: 0
};

function event(sequenceNumber: number, eventType: string, payload: Record<string, unknown>, createdAt = "2026-12-10T10:00:00.000Z") {
  return { id: `00000000-0000-4000-8000-${String(sequenceNumber).padStart(12, "0")}`, eventType, sequenceNumber, payload, requestId, createdAt };
}

const rules = { maxOrderNotionalPaise: 20_000_000, maxSingleStockConcentrationPct: 100, maxSectorConcentrationPct: 100 };

describe("order investigation", () => {
  it("explains a partially filled then user-cancelled order from persisted rows only", () => {
    const result = buildOrderInvestigation({
      viewer: "owner",
      order: baseOrder,
      events: [
        event(6, "ORDER_OPEN", { status: "partially_filled", reservedAmountPaise: 6_000_000 }),
        event(1, "ORDER_VALIDATED", { symbol: "ALFA", quantity: 150 }),
        event(2, "RISK_CHECK_PASSED", { symbol: "ALFA", orderNotionalPaise: 18_000_000, rules }),
        event(3, "ORDER_ACCEPTED", { symbol: "ALFA", quantity: 150 }),
        event(4, "ORDER_MATCHED", { symbol: "ALFA", fillCount: 1, restingOrdersConsidered: 2 }),
        event(5, "ORDER_FILLED", { fillId: fillA, pricePaise: 100_100, quantity: 100 }),
        event(7, "ORDER_CANCELLED", { reason: "USER_CANCELLED", releasedReservationPaise: 6_000_000 }, "2026-12-10T10:05:00.000Z")
      ],
      fills: [{ id: fillA, takerOrderId: orderId, pricePaise: 100_100, quantity: 100, executedAt: "2026-12-10T10:00:00.000Z", executionSequence: 9 }],
      ledger: [
        { id: "a1000000-0000-4000-8000-000000000001", fillId: fillA, entryType: "trade_debit", amountPaise: -10_010_000, balanceAfterPaise: 89_990_000, realizedPnlPaise: 0, createdAt: "2026-12-10T10:00:00.000Z" },
        { id: "a1000000-0000-4000-8000-000000000002", fillId: fillA, entryType: "fee", amountPaise: -2_500, balanceAfterPaise: 89_987_500, realizedPnlPaise: 0, createdAt: "2026-12-10T10:00:00.000Z" },
        { id: "a1000000-0000-4000-8000-000000000003", fillId: null, entryType: "reserve", amountPaise: -6_000_000, balanceAfterPaise: 89_987_500, realizedPnlPaise: 0, createdAt: "2026-12-10T10:00:00.000Z" },
        { id: "a1000000-0000-4000-8000-000000000004", fillId: null, entryType: "release", amountPaise: 6_000_000, balanceAfterPaise: 89_987_500, realizedPnlPaise: 0, createdAt: "2026-12-10T10:05:00.000Z" }
      ]
    });

    expect(result.events.map((item) => item.sequenceNumber)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(result.events.map((item) => item.category)).toEqual(
      ["validation", "risk", "lifecycle", "matching", "fill", "lifecycle", "cancellation"]
    );
    expect(Object.fromEntries(result.stages.map((stage) => [stage.key, stage.status]))).toEqual({
      placement: "passed",
      authentication: "passed",
      validation: "passed",
      risk: "passed",
      matching: "passed",
      outcome: "failed"
    });
    expect(result.stages.find((stage) => stage.key === "risk")?.detail).toContain("limit ₹2,00,000.00");
    expect(result.stages.find((stage) => stage.key === "matching")?.detail).toContain("1 fill on arrival against 2 resting opposite orders");
    expect(result.stages.find((stage) => stage.key === "outcome")?.detail).toBe(
      "Cancelled after filling 100 of 150 shares. Cancelled by the account owner; any reserved cash was released."
    );
    expect(result.order).toMatchObject({ remainingQuantity: 50, averageFillPricePaise: 100_100, cancelReason: "USER_CANCELLED" });
    expect(result.fills).toEqual([expect.objectContaining({ role: "taker", notionalPaise: 10_010_000, feePaise: 2_500 })]);
    expect(result.ledger.map((entry) => entry.linkedBy)).toEqual(["fill", "fill", "transaction", "transaction"]);
    expect(result.impact).toEqual({
      cashChangePaise: -10_012_500,
      reservedChangePaise: 0,
      sharesChange: 100,
      feesPaise: 2_500,
      realizedPnlPaise: 0
    });
  });

  it("reports risk rejections with the rule and skips matching", () => {
    const result = buildOrderInvestigation({
      viewer: "owner",
      order: { ...baseOrder, quantity: 200, filledQuantity: 0, status: "rejected", cancelReason: "Order notional exceeds the maximum" },
      events: [
        event(1, "ORDER_VALIDATED", { symbol: "ALFA", quantity: 200 }),
        event(2, "RISK_CHECK_FAILED", { rule: "MAX_ORDER_NOTIONAL", reason: "Order notional exceeds the maximum", orderNotionalPaise: 24_000_000, rules }),
        event(3, "RISK_REJECTED", { rule: "MAX_ORDER_NOTIONAL", reason: "Order notional exceeds the maximum" })
      ],
      fills: [],
      ledger: []
    });

    const risk = result.stages.find((stage) => stage.key === "risk");
    expect(risk?.status).toBe("failed");
    expect(risk?.detail).toContain("rule MAX_ORDER_NOTIONAL");
    expect(risk?.detail).toContain("order notional ₹2,40,000.00");
    expect(result.stages.find((stage) => stage.key === "matching")?.status).toBe("skipped");
    expect(result.stages.find((stage) => stage.key === "outcome")?.detail).toBe("Rejected: Order notional exceeds the maximum");
    expect(result.order.averageFillPricePaise).toBeNull();
    expect(result.impact.sharesChange).toBe(0);
  });

  it("shows state and per-fill events as distinct timeline entries", () => {
    const result = buildOrderInvestigation({
      viewer: "owner",
      order: { ...baseOrder, quantity: 1, filledQuantity: 1, status: "filled", cancelReason: null },
      events: [
        event(1, "ORDER_VALIDATED", { symbol: "ALFA", quantity: 1 }),
        event(2, "RISK_CHECK_PASSED", { symbol: "ALFA", orderNotionalPaise: 100_100, rules }),
        event(3, "ORDER_ACCEPTED", { symbol: "ALFA", quantity: 1 }),
        event(4, "ORDER_MATCHED", { symbol: "ALFA", fillCount: 1, restingOrdersConsidered: 1 }),
        event(5, "ORDER_FILLED", { orderId, status: "filled", filledQuantity: 1 }),
        event(6, "ORDER_FILL_DETAIL", { orderId, fillId: fillA, pricePaise: 100_100, quantity: 1 })
      ],
      fills: [{ id: fillA, takerOrderId: orderId, pricePaise: 100_100, quantity: 1, executedAt: "2026-12-10T10:00:00.000Z", executionSequence: 1 }],
      ledger: []
    });

    expect(result.events.slice(-2).map(({ eventType, category, message }) => ({ eventType, category, message }))).toEqual([
      { eventType: "ORDER_FILLED", category: "fill", message: "Order filled" },
      { eventType: "ORDER_FILL_DETAIL", category: "fill", message: "Order fill executed for 1 shares" }
    ]);
  });

  it("marks missing stages as not recorded instead of inventing them", () => {
    const result = buildOrderInvestigation({
      viewer: "admin",
      order: { ...baseOrder, filledQuantity: 0, status: "open", cancelReason: null },
      events: [{ ...event(1, "ORDER_ACCEPTED", { symbol: "ALFA" }), requestId: null }],
      fills: [],
      ledger: []
    });

    expect(result.viewer).toBe("admin");
    for (const key of ["authentication", "validation", "risk", "matching"]) {
      expect(result.stages.find((stage) => stage.key === key)?.status).toBe("not_recorded");
    }
    expect(result.stages.find((stage) => stage.key === "risk")?.detail).toBe("No risk decision was recorded.");
  });

  it("identifies market-maker orders as system liquidity filled as the maker", () => {
    const result = buildOrderInvestigation({
      viewer: "admin",
      order: { ...baseOrder, id: makerId, side: "sell", quantity: 100, filledQuantity: 100, status: "filled", cancelReason: null },
      events: [
        { ...event(1, "ORDER_ACCEPTED", { side: "sell", symbol: "ALFA", source: "market-maker" }), requestId: null },
        event(2, "ORDER_FILLED", { fillId: fillB, pricePaise: 100_100, quantity: 100 })
      ],
      fills: [{ id: fillB, takerOrderId: orderId, pricePaise: 100_100, quantity: 100, executedAt: "2026-12-10T10:00:00.000Z", executionSequence: 3 }],
      ledger: [
        { id: "a1000000-0000-4000-8000-000000000005", fillId: fillB, entryType: "trade_credit", amountPaise: 10_010_000, balanceAfterPaise: 20_000_000, realizedPnlPaise: 7_000, createdAt: "2026-12-10T10:00:00.000Z" }
      ]
    });

    expect(result.stages.find((stage) => stage.key === "authentication")?.status).toBe("system");
    expect(result.stages.find((stage) => stage.key === "matching")?.status).toBe("system");
    expect(result.fills[0]?.role).toBe("maker");
    expect(result.fills[0]?.feePaise).toBeNull();
    expect(result.impact).toMatchObject({ sharesChange: -100, realizedPnlPaise: 7_000, cashChangePaise: 10_010_000 });
  });

  it("describes known cancellation reasons and passes unknown ones through", () => {
    expect(describeCancelReason("NO_LIQUIDITY")).toContain("no further resting liquidity");
    expect(describeCancelReason("ACCOUNT_RESET")).toContain("virtual account was reset");
    expect(describeCancelReason("SOMETHING_ELSE")).toBe("SOMETHING_ELSE");
    expect(describeCancelReason(null)).toBeNull();
  });
});
