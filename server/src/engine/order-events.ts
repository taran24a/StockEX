import type { OrderStatus } from "./order-book.js";

export interface MatchingOrderTransition {
  orderId: string;
  previousStatus: OrderStatus;
  status: OrderStatus;
  filledQuantity: number;
}

export interface MatchingFillDetail {
  fillId: string;
  makerOrderId: string;
  takerOrderId: string;
  pricePaise: number;
  quantity: number;
}

export interface PlannedOrderEvent {
  aggregateId: string;
  eventType: "ORDER_FILLED" | "ORDER_PARTIALLY_FILLED" | "ORDER_FILL_DETAIL";
  payload: Record<string, unknown>;
}

/**
 * Keep order-state transitions separate from per-fill details. Each participant gets one
 * state event when its fill status changes, and one detail event for each fill it takes part in.
 */
export function planMatchingOrderEvents(
  transitions: readonly MatchingOrderTransition[],
  fills: readonly MatchingFillDetail[]
): PlannedOrderEvent[] {
  const stateEvents: PlannedOrderEvent[] = transitions.flatMap((transition) => {
    if (
      transition.previousStatus === transition.status ||
      (transition.status !== "filled" && transition.status !== "partially_filled")
    ) {
      return [];
    }
    return [{
      aggregateId: transition.orderId,
      eventType: transition.status === "filled" ? "ORDER_FILLED" : "ORDER_PARTIALLY_FILLED",
      payload: {
        orderId: transition.orderId,
        status: transition.status,
        filledQuantity: transition.filledQuantity
      }
    }];
  });

  const fillEvents: PlannedOrderEvent[] = fills.flatMap((fill) => [
    {
      aggregateId: fill.takerOrderId,
      eventType: "ORDER_FILL_DETAIL" as const,
      payload: {
        orderId: fill.takerOrderId,
        counterOrderId: fill.makerOrderId,
        fillId: fill.fillId,
        pricePaise: fill.pricePaise,
        quantity: fill.quantity
      }
    },
    {
      aggregateId: fill.makerOrderId,
      eventType: "ORDER_FILL_DETAIL" as const,
      payload: {
        orderId: fill.makerOrderId,
        counterOrderId: fill.takerOrderId,
        fillId: fill.fillId,
        pricePaise: fill.pricePaise,
        quantity: fill.quantity
      }
    }
  ]);

  return [...stateEvents, ...fillEvents];
}
