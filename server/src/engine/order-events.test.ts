import { describe, expect, it } from "vitest";
import { planMatchingOrderEvents } from "./order-events.js";

const fill = {
  fillId: "6b8fbe96-52f4-45b9-a373-195af22bcf22",
  makerOrderId: "5b8fbe96-52f4-45b9-a373-195af22bcf22",
  takerOrderId: "4b8fbe96-52f4-45b9-a373-195af22bcf22",
  pricePaise: 4_250_000,
  quantity: 1
};

describe("matching order domain events", () => {
  it("records one state transition and one detailed fill event per participant", () => {
    const events = planMatchingOrderEvents([
      { orderId: fill.makerOrderId, previousStatus: "open", status: "filled", filledQuantity: 1 },
      { orderId: fill.takerOrderId, previousStatus: "open", status: "filled", filledQuantity: 1 }
    ], [fill]);

    for (const orderId of [fill.makerOrderId, fill.takerOrderId]) {
      const orderEvents = events.filter((event) => event.aggregateId === orderId);
      expect(orderEvents.filter((event) => event.eventType === "ORDER_FILLED")).toHaveLength(1);
      expect(orderEvents.filter((event) => event.eventType === "ORDER_FILL_DETAIL")).toHaveLength(1);
    }

    expect(events).toEqual([
      {
        aggregateId: fill.makerOrderId,
        eventType: "ORDER_FILLED",
        payload: { orderId: fill.makerOrderId, status: "filled", filledQuantity: 1 }
      },
      {
        aggregateId: fill.takerOrderId,
        eventType: "ORDER_FILLED",
        payload: { orderId: fill.takerOrderId, status: "filled", filledQuantity: 1 }
      },
      {
        aggregateId: fill.takerOrderId,
        eventType: "ORDER_FILL_DETAIL",
        payload: {
          orderId: fill.takerOrderId,
          counterOrderId: fill.makerOrderId,
          fillId: fill.fillId,
          pricePaise: 4_250_000,
          quantity: 1
        }
      },
      {
        aggregateId: fill.makerOrderId,
        eventType: "ORDER_FILL_DETAIL",
        payload: {
          orderId: fill.makerOrderId,
          counterOrderId: fill.takerOrderId,
          fillId: fill.fillId,
          pricePaise: 4_250_000,
          quantity: 1
        }
      }
    ]);
  });

  it("keeps each subsequent partial-fill detail without repeating an unchanged status event", () => {
    const laterFill = { ...fill, fillId: "7b8fbe96-52f4-45b9-a373-195af22bcf22", quantity: 2 };
    const events = planMatchingOrderEvents([
      { orderId: fill.makerOrderId, previousStatus: "partially_filled", status: "partially_filled", filledQuantity: 3 },
      { orderId: fill.takerOrderId, previousStatus: "open", status: "filled", filledQuantity: 2 }
    ], [laterFill]);

    expect(events.filter((event) => event.aggregateId === fill.makerOrderId)).toEqual([
      {
        aggregateId: fill.makerOrderId,
        eventType: "ORDER_FILL_DETAIL",
        payload: {
          orderId: fill.makerOrderId,
          counterOrderId: fill.takerOrderId,
          fillId: laterFill.fillId,
          pricePaise: 4_250_000,
          quantity: 2
        }
      }
    ]);
    expect(events.filter((event) => event.aggregateId === fill.takerOrderId)
      .map((event) => event.eventType)).toEqual(["ORDER_FILLED", "ORDER_FILL_DETAIL"]);
  });
});
