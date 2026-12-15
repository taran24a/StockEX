import { OrderStatusTransitions } from "@tradewise/shared";
import { describe, expect, it } from "vitest";
import {
  InvalidOrderTransitionError,
  OrderBook,
  OrderBookError,
  transitionOrderStatus
} from "./order-book.js";
import type { NewOrder, OrderState } from "./order-book.js";

function limitOrder(
  id: string,
  side: "buy" | "sell",
  quantity: number,
  limitPricePaise: number
): NewOrder {
  return { id, symbol: "ALFA", side, type: "limit", quantity, limitPricePaise };
}

function marketOrder(id: string, side: "buy" | "sell", quantity: number): NewOrder {
  return { id, symbol: "ALFA", side, type: "market", quantity };
}

describe("OrderBook", () => {
  it("matches best price first and FIFO within a price level", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("ask-first", "sell", 1, 110));
    book.match(limitOrder("ask-second", "sell", 1, 110));
    book.match(limitOrder("best-ask", "sell", 1, 105));

    const result = book.match(marketOrder("buyer", "buy", 3));

    expect(result.fills.map(({ makerOrderId, pricePaise }) => [makerOrderId, pricePaise])).toEqual([
      ["best-ask", 105],
      ["ask-first", 110],
      ["ask-second", 110]
    ]);
    expect(result.orders.find(({ id }) => id === "buyer")?.status).toBe("filled");
  });

  it("keeps a partially filled limit order open with its remaining quantity", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("ask", "sell", 2, 100));

    const result = book.match(limitOrder("bid", "buy", 5, 105));

    expect(result.fills).toEqual([{
      symbol: "ALFA",
      makerOrderId: "ask",
      takerOrderId: "bid",
      pricePaise: 100,
      quantity: 2
    }]);
    expect(result.orders.find(({ id }) => id === "ask")).toMatchObject({
      status: "filled",
      filledQuantity: 2,
      remainingQuantity: 0
    });
    expect(result.orders.find(({ id }) => id === "bid")).toMatchObject({
      status: "partially_filled",
      filledQuantity: 2,
      remainingQuantity: 3
    });
    expect(book.getOpenOrders().map(({ id }) => id)).toEqual(["bid"]);
  });

  it("cancels a resting order and removes it from matching liquidity", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("ask", "sell", 2, 100));

    expect(book.cancel("ask").status).toBe("cancelled");
    const result = book.match(marketOrder("buyer", "buy", 1));

    expect(result.fills).toEqual([]);
    expect(result.orders[0]).toMatchObject({
      id: "buyer",
      status: "cancelled",
      reason: "NO_LIQUIDITY"
    });
  });

  it("does not cross the spread until the limit price reaches the opposite quote", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("ask", "sell", 1, 105));

    const nonCrossing = book.match(limitOrder("low-bid", "buy", 1, 100));
    expect(nonCrossing.fills).toEqual([]);
    expect(nonCrossing.orders[0]?.status).toBe("open");

    const crossing = book.match(limitOrder("crossing-bid", "buy", 1, 105));
    expect(crossing.fills).toEqual([{
      symbol: "ALFA",
      makerOrderId: "ask",
      takerOrderId: "crossing-bid",
      pricePaise: 105,
      quantity: 1
    }]);
    expect(book.getOrder("low-bid")?.status).toBe("open");
  });

  it("rejects invalid state transitions", () => {
    const openOrder: OrderState = {
      ...limitOrder("bid", "buy", 1, 100),
      status: "open",
      filledQuantity: 0,
      remainingQuantity: 1
    };

    expect(() => transitionOrderStatus(openOrder, "pending"))
      .toThrowError(InvalidOrderTransitionError);
  });

  it("cancels an unfilled market order when there is no liquidity", () => {
    const result = new OrderBook("ALFA").match(marketOrder("buyer", "buy", 3));

    expect(result.fills).toEqual([]);
    expect(result.orders[0]).toMatchObject({
      id: "buyer",
      status: "cancelled",
      filledQuantity: 0,
      remainingQuantity: 3,
      reason: "NO_LIQUIDITY"
    });
  });

  it("never executes a buy above or a sell below its limit", () => {
    const buyBook = new OrderBook("ALFA");
    buyBook.match(limitOrder("sell-maker", "sell", 1, 100));
    const buyFill = buyBook.match(limitOrder("buy-taker", "buy", 1, 101)).fills[0];
    expect(buyFill?.pricePaise).toBe(100);
    expect(buyFill?.pricePaise).toBeLessThanOrEqual(101);

    const sellBook = new OrderBook("ALFA");
    sellBook.match(limitOrder("buy-maker", "buy", 1, 101));
    const sellFill = sellBook.match(limitOrder("sell-taker", "sell", 1, 100)).fills[0];
    expect(sellFill?.pricePaise).toBe(101);
    expect(sellFill?.pricePaise).toBeGreaterThanOrEqual(100);
  });

  it("gives sell takers the highest bid first and FIFO among equal bids", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("bid-first", "buy", 1, 100));
    book.match(limitOrder("best-bid", "buy", 1, 102));
    book.match(limitOrder("bid-second", "buy", 1, 100));
    book.match(limitOrder("low-bid", "buy", 1, 90));

    const result = book.match(limitOrder("seller", "sell", 3, 95));

    expect(result.fills.map(({ makerOrderId, pricePaise }) => [makerOrderId, pricePaise])).toEqual([
      ["best-bid", 102],
      ["bid-first", 100],
      ["bid-second", 100]
    ]);
    expect(book.getOrder("low-bid")?.status).toBe("open");
    expect(result.orders.find(({ id }) => id === "seller")?.status).toBe("filled");
  });

  it("keeps time priority for a partially filled maker over later orders at its price", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("early", "sell", 5, 100));
    book.match(limitOrder("late", "sell", 5, 100));
    book.match(marketOrder("first-buyer", "buy", 2));

    const result = book.match(marketOrder("second-buyer", "buy", 4));

    expect(result.fills.map(({ makerOrderId, quantity }) => [makerOrderId, quantity])).toEqual([
      ["early", 3],
      ["late", 1]
    ]);
    expect(book.getOrder("early")).toMatchObject({ status: "filled", filledQuantity: 5, remainingQuantity: 0 });
    expect(book.getOrder("late")).toMatchObject({ status: "partially_filled", filledQuantity: 1, remainingQuantity: 4 });
  });

  it("walks several price levels and cancels only the unfilled market remainder", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("a1", "sell", 2, 100));
    book.match(limitOrder("a2", "sell", 3, 101));

    const result = book.match(marketOrder("sweep", "buy", 10));

    expect(result.fills.map(({ pricePaise, quantity }) => [pricePaise, quantity])).toEqual([[100, 2], [101, 3]]);
    expect(result.orders.find(({ id }) => id === "sweep")).toMatchObject({
      status: "cancelled",
      filledQuantity: 5,
      remainingQuantity: 5,
      reason: "NO_LIQUIDITY"
    });
    expect(book.getOpenOrders()).toEqual([]);
  });

  it("executes a market sell against the best bids", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("bid-low", "buy", 4, 98));
    book.match(limitOrder("bid-high", "buy", 1, 99));

    const result = book.match(marketOrder("seller", "sell", 3));

    expect(result.fills.map(({ makerOrderId, pricePaise, quantity }) => [makerOrderId, pricePaise, quantity])).toEqual([
      ["bid-high", 99, 1],
      ["bid-low", 98, 2]
    ]);
    expect(book.getOrder("bid-low")).toMatchObject({ status: "partially_filled", remainingQuantity: 2 });
  });

  it("never matches an order against its own side", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("bid", "buy", 1, 100));

    const sameSide = book.match(limitOrder("bid-2", "buy", 1, 200));

    expect(sameSide.fills).toEqual([]);
    expect(book.getOpenOrders().map(({ id }) => id)).toEqual(["bid", "bid-2"]);
  });

  it("rejects a duplicate order ID without touching the original order", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("same", "sell", 2, 100));

    const duplicate = book.match(limitOrder("same", "sell", 9, 50));

    expect(duplicate.fills).toEqual([]);
    expect(duplicate.orders[0]).toMatchObject({ status: "rejected", reason: "Order ID already exists in this book" });
    expect(book.getOrder("same")).toMatchObject({ status: "open", quantity: 2, limitPricePaise: 100 });
  });

  it.each([
    ["a zero quantity", { quantity: 0 }],
    ["a fractional quantity", { quantity: 1.5 }],
    ["a non-positive limit price", { limitPricePaise: 0 }],
    ["a fractional limit price", { limitPricePaise: 100.5 }],
    ["a different symbol", { symbol: "BETA" }]
  ])("rejects an order with %s and leaves the book unchanged", (_label, override) => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("resting", "sell", 1, 100));

    const result = book.match({ ...limitOrder("bad", "buy", 1, 100), ...override });

    expect(result.fills).toEqual([]);
    expect(result.orders[0]?.status).toBe("rejected");
    expect(book.getOrder("bad")).toBeUndefined();
    expect(book.getOrder("resting")?.status).toBe("open");
  });

  it("rejects a market order that carries a limit price", () => {
    const result = new OrderBook("ALFA").match({ ...marketOrder("m", "buy", 1), limitPricePaise: 100 });
    expect(result.orders[0]).toMatchObject({ status: "rejected", reason: "Market orders cannot specify a limit price" });
  });

  it("refuses to cancel an order that is already filled, cancelled or unknown", () => {
    const book = new OrderBook("ALFA");
    book.match(limitOrder("ask", "sell", 1, 100));
    book.match(limitOrder("other", "sell", 1, 101));
    book.match(marketOrder("buyer", "buy", 1));
    book.cancel("other");

    expect(book.getOrder("ask")?.status).toBe("filled");
    expect(() => book.cancel("ask")).toThrowError(InvalidOrderTransitionError);
    expect(() => book.cancel("other")).toThrowError(InvalidOrderTransitionError);
    expect(() => book.cancel("missing")).toThrowError(OrderBookError);
  });

  it("follows the shared order status state machine exactly", () => {
    const statuses = ["pending", "open", "partially_filled", "filled", "cancelled", "rejected"] as const;
    for (const from of statuses) {
      for (const to of statuses) {
        const order: OrderState = { ...limitOrder("x", "buy", 2, 100), status: from, filledQuantity: 0, remainingQuantity: 2 };
        const allowed = (OrderStatusTransitions[from] as readonly string[]).includes(to);
        if (allowed) {
          expect(transitionOrderStatus(order, to).status).toBe(to);
        } else {
          expect(() => transitionOrderStatus(order, to), `${from} -> ${to}`).toThrowError(InvalidOrderTransitionError);
        }
      }
    }
    expect(OrderStatusTransitions.filled).toEqual([]);
    expect(OrderStatusTransitions.cancelled).toEqual([]);
    expect(OrderStatusTransitions.partially_filled).not.toContain("rejected");
  });

  it("restores resting orders with their fills and keeps restore order as time priority", () => {
    const book = new OrderBook("ALFA");
    book.restore(limitOrder("restored-partial", "sell", 5, 100), 2, "partially_filled");
    book.restore(limitOrder("restored-open", "sell", 5, 100), 0, "open");

    const result = book.match(marketOrder("buyer", "buy", 4));

    expect(result.fills.map(({ makerOrderId, quantity }) => [makerOrderId, quantity])).toEqual([
      ["restored-partial", 3],
      ["restored-open", 1]
    ]);
    expect(book.getOrder("restored-partial")).toMatchObject({ status: "filled", filledQuantity: 5 });
  });

  it.each([
    ["a fill equal to the quantity", 5, "partially_filled" as const],
    ["a negative fill", -1, "open" as const],
    ["an open order with fills", 2, "open" as const],
    ["a partially filled order without fills", 0, "partially_filled" as const]
  ])("refuses to restore %s", (_label, filled, status) => {
    const book = new OrderBook("ALFA");
    expect(() => book.restore(limitOrder("r", "sell", 5, 100), filled, status)).toThrowError(OrderBookError);
    expect(book.getOrder("r")).toBeUndefined();
  });

  it("refuses to restore a duplicate or invalid order", () => {
    const book = new OrderBook("ALFA");
    book.restore(limitOrder("r", "sell", 5, 100), 0, "open");
    expect(() => book.restore(limitOrder("r", "sell", 5, 100), 0, "open")).toThrowError(OrderBookError);
    expect(() => book.restore(limitOrder("bad", "sell", 0, 100), 0, "open")).toThrowError(OrderBookError);
  });

  it("conserves quantity and never leaves a crossed book over a randomised order sequence", () => {
    let seed = 42;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const book = new OrderBook("ALFA");
    const traded = new Map<string, number>();
    let bought = 0;
    let sold = 0;
    const submitted: NewOrder[] = [];
    for (let index = 0; index < 400; index += 1) {
      const side = random() < 0.5 ? "buy" : "sell";
      const quantity = 1 + Math.floor(random() * 10);
      const order = random() < 0.2
        ? marketOrder(`o${index}`, side, quantity)
        : limitOrder(`o${index}`, side, quantity, 95 + Math.floor(random() * 10));
      submitted.push(order);
      const result = book.match(order);
      for (const fill of result.fills) {
        traded.set(fill.makerOrderId, (traded.get(fill.makerOrderId) ?? 0) + fill.quantity);
        traded.set(fill.takerOrderId, (traded.get(fill.takerOrderId) ?? 0) + fill.quantity);
        if (side === "buy") bought += fill.quantity; else sold += fill.quantity;
        const maker = book.getOrder(fill.makerOrderId)!;
        expect(maker.side).not.toBe(side);
        expect(fill.pricePaise).toBe(maker.limitPricePaise);
        if (order.type === "limit") {
          if (side === "buy") expect(fill.pricePaise).toBeLessThanOrEqual(order.limitPricePaise!);
          else expect(fill.pricePaise).toBeGreaterThanOrEqual(order.limitPricePaise!);
        }
      }
      const open = book.getOpenOrders();
      const bids = open.filter((item) => item.side === "buy").map((item) => item.limitPricePaise!);
      const asks = open.filter((item) => item.side === "sell").map((item) => item.limitPricePaise!);
      if (bids.length > 0 && asks.length > 0) {
        expect(Math.max(...bids)).toBeLessThan(Math.min(...asks));
      }
    }
    for (const order of submitted) {
      const state = book.getOrder(order.id)!;
      expect(state.filledQuantity).toBe(traded.get(order.id) ?? 0);
      expect(state.filledQuantity + state.remainingQuantity).toBe(state.quantity);
      if (state.type === "market") expect(["filled", "cancelled"]).toContain(state.status);
    }
    expect(bought + sold).toBeGreaterThan(0);
  });
});
