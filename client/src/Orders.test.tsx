import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { OrdersPage } from "./Orders";

const { apiRequestMock, useAuthMock } = vi.hoisted(() => ({
  apiRequestMock: vi.fn(),
  useAuthMock: vi.fn()
}));

vi.mock("./api", () => ({ apiRequest: apiRequestMock }));
vi.mock("./auth", () => ({ useAuth: useAuthMock }));

const order = {
  id: "4b8fbe96-52f4-45b9-a373-195af22bcf22",
  accountId: "ac8fbe96-52f4-45b9-a373-195af22bcf22",
  instrumentId: "dc8fbe96-52f4-45b9-a373-195af22bcf22",
  symbol: "ALFA",
  side: "buy",
  type: "limit",
  quantity: 4,
  limitPricePaise: 12_500,
  filledQuantity: 0,
  status: "open",
  idempotencyKey: "key",
  createdAt: "2026-10-25T10:00:00.000Z",
  pricePaise: 12_500,
  totalPaise: 50_000
};

const fillId = "8b8fbe96-52f4-45b9-a373-195af22bcf22";
const investigation = {
  viewer: "owner",
  order: {
    ...order,
    quantity: 150,
    filledQuantity: 100,
    status: "cancelled",
    remainingQuantity: 50,
    cancelReason: "USER_CANCELLED",
    cancelReasonText: "Cancelled by the account owner; any reserved cash was released.",
    reservedAmountPaise: 0,
    averageFillPricePaise: 12_400
  },
  stages: [
    { key: "placement", label: "Order placed", status: "passed", detail: "BUY LIMIT for 150 ALFA shares.", at: "2026-10-25T10:00:00.000Z" },
    { key: "authentication", label: "Authentication", status: "passed", detail: "Signed-in request placed this order.", at: "2026-10-25T10:00:00.000Z" },
    { key: "validation", label: "Request validation", status: "passed", detail: "Order validation passed for ALFA (150 shares)", at: "2026-10-25T10:00:00.000Z" },
    { key: "risk", label: "Pre-trade risk", status: "passed", detail: "Pre-trade risk checks passed for ALFA (order notional ₹187.50).", at: "2026-10-25T10:00:01.000Z" },
    { key: "matching", label: "Matching engine", status: "passed", detail: "1 fill on arrival against 1 resting opposite order.", at: "2026-10-25T10:00:01.000Z" },
    { key: "outcome", label: "Outcome", status: "failed", detail: "Cancelled after filling 100 of 150 shares.", at: "2026-10-25T10:05:00.000Z" }
  ],
  events: [
    {
      id: "5b8fbe96-52f4-45b9-a373-195af22bcf22",
      eventType: "RISK_CHECK_PASSED",
      category: "risk",
      sequenceNumber: 2,
      message: "Pre-trade risk checks passed for ALFA",
      payload: { symbol: "ALFA" },
      requestId: null,
      createdAt: "2026-10-25T10:00:01.000Z"
    },
    {
      id: "9b8fbe96-52f4-45b9-a373-195af22bcf22",
      eventType: "ORDER_FILLED",
      category: "fill",
      sequenceNumber: 5,
      message: "Order fill executed for 100 shares",
      payload: { fillId, quantity: 100 },
      requestId: null,
      createdAt: "2026-10-25T10:00:01.000Z"
    }
  ],
  fills: [{
    id: fillId,
    role: "taker",
    pricePaise: 12_400,
    quantity: 100,
    notionalPaise: 1_240_000,
    feePaise: 310,
    executionSequence: 7,
    executedAt: "2026-10-25T10:00:01.000Z"
  }],
  ledger: [
    {
      id: "aa8fbe96-52f4-45b9-a373-195af22bcf22",
      fillId,
      entryType: "trade_debit",
      amountPaise: -1_240_000,
      balanceAfterPaise: 8_760_000,
      realizedPnlPaise: 0,
      linkedBy: "fill",
      createdAt: "2026-10-25T10:00:01.000Z"
    },
    {
      id: "ab8fbe96-52f4-45b9-a373-195af22bcf22",
      fillId: null,
      entryType: "release",
      amountPaise: 625_000,
      balanceAfterPaise: 8_759_690,
      realizedPnlPaise: 0,
      linkedBy: "transaction",
      createdAt: "2026-10-25T10:05:00.000Z"
    }
  ],
  impact: { cashChangePaise: -1_240_310, reservedChangePaise: 0, sharesChange: 100, feesPaise: 310, realizedPnlPaise: 0 }
};

function renderOrders(path = "/app/orders") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<OrdersPage />} path="/app/orders" />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  apiRequestMock.mockReset();
  useAuthMock.mockReturnValue({ token: "signed-token" });
  apiRequestMock.mockImplementation((path: string) => {
    if (path.startsWith("/api/v1/orders?")) {
      const offset = new URLSearchParams(path.split("?")[1]).get("offset");
      return Promise.resolve({
        orders: [order],
        pagination: { limit: 20, offset: Number(offset ?? 0), total: offset === "40" ? 41 : 1 }
      });
    }
    if (path.endsWith("/investigation")) return Promise.resolve(investigation);
    if (path.endsWith("/replay")) return Promise.resolve({
      orderId: order.id,
      frames: [
        {
          eventId: "6b8fbe96-52f4-45b9-a373-195af22bcf22",
          eventType: "ORDER_VALIDATED",
          message: "Order validation passed for ALFA",
          createdAt: "2026-10-25T10:00:00.000Z",
          cashBalancePaise: 50_000,
          holdings: []
        },
        {
          eventId: "7b8fbe96-52f4-45b9-a373-195af22bcf22",
          eventType: "ORDER_ACCEPTED",
          message: "Order accepted for ALFA",
          createdAt: "2026-10-25T10:00:02.000Z",
          cashBalancePaise: 49_000,
          holdings: [{ symbol: "ALFA", quantity: 1, averageCostPaise: 12_500 }]
        }
      ]
    });
    if (path.endsWith("/cancel")) return Promise.resolve({ id: order.id, status: "cancelled", releasedReservationPaise: 50_000 });
    return Promise.reject(new Error(`Unexpected API request: ${path}`));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("orders workspace", () => {
  it("applies filters from URL query parameters and paginates through the API", async () => {
    renderOrders("/app/orders?status=open&side=buy&symbol=alfa&date=2026-10-25&page=2");
    expect(await screen.findByText("ALFA")).toBeTruthy();
    expect(apiRequestMock).toHaveBeenCalledWith(
      "/api/v1/orders?limit=20&offset=40&status=open&side=buy&symbol=ALFA&date=2026-10-25",
      expect.anything(),
      "signed-token"
    );
    expect(screen.getByText("Showing 41–41 of 41")).toBeTruthy();
  });

  it("opens timeline and steps through cash and holdings replay", async () => {
    renderOrders();
    const row = await screen.findByRole("row", { name: /ALFA/ });
    fireEvent.click(row);

    expect(await screen.findByRole("dialog", { name: "ALFA order" })).toBeTruthy();
    expect(await screen.findByText("Pre-trade risk checks passed for ALFA")).toBeTruthy();
    expect(apiRequestMock).toHaveBeenCalledWith(`/api/v1/orders/${order.id}/investigation`, expect.anything(), "signed-token");
    fireEvent.click(await screen.findByRole("button", { name: "Next replay step" }));
    expect(await screen.findByText("Order validation passed for ALFA")).toBeTruthy();
    expect(screen.getByText("₹500.00")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next replay step" }));
    expect(await screen.findByText("Order accepted for ALFA")).toBeTruthy();
    expect(screen.getByText("₹490.00")).toBeTruthy();
    expect(screen.getByText("ALFA · 1 shares")).toBeTruthy();
  });

  it("cancels an open order without opening the detail modal", async () => {
    renderOrders();
    const row = await screen.findByRole("row", { name: /ALFA/ });
    fireEvent.click(within(row).getByRole("button", { name: "Cancel ALFA order" }));

    await waitFor(() => expect(apiRequestMock).toHaveBeenCalledWith(
      `/api/v1/orders/${order.id}/cancel`,
      expect.anything(),
      "signed-token",
      { method: "POST" }
    ));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("surfaces invalid dates from the URL instead of sending an ambiguous filter", async () => {
    renderOrders("/app/orders?date=not-a-date");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(apiRequestMock).not.toHaveBeenCalled();
  });

  it("shows the decision trail, cancellation reason, fills, ledger effects and filters events", async () => {
    renderOrders();
    fireEvent.click(await screen.findByRole("row", { name: /ALFA/ }));
    const dialog = await screen.findByRole("dialog", { name: "ALFA order" });

    const stages = await within(dialog).findByRole("list", { name: "Order decision stages" });
    expect(within(stages).getAllByRole("listitem")).toHaveLength(6);
    expect(within(stages).getByText("Pre-trade risk")).toBeTruthy();
    expect(within(stages).getByText("Cancelled after filling 100 of 150 shares.")).toBeTruthy();
    expect(within(dialog).getByRole("note").textContent).toContain(
      "Cancellation reason: Cancelled by the account owner; any reserved cash was released."
    );

    const impact = within(dialog).getByLabelText("Portfolio impact figures");
    expect(impact.textContent).toContain("−₹12,403.10");
    expect(impact.textContent).toContain("+100 ALFA");
    expect(impact.textContent).toContain("₹3.10");

    const fills = within(dialog).getByRole("region", { name: "Scrollable fills table" });
    expect(within(fills).getByText("Taker")).toBeTruthy();
    expect(within(fills).getByText("₹12,400.00")).toBeTruthy();

    const ledger = within(dialog).getByRole("region", { name: "Scrollable ledger table" });
    expect(within(ledger).getByText("Purchase debit")).toBeTruthy();
    expect(within(ledger).getByText("Reservation released")).toBeTruthy();

    const timeline = within(dialog).getByRole("list", { name: "Order event timeline" });
    expect(within(timeline).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(within(dialog).getByRole("button", { name: "Fills (1)" }));
    expect(within(timeline).getAllByRole("listitem")).toHaveLength(1);
    expect(within(timeline).getByText("Order fill executed for 100 shares")).toBeTruthy();
  });

  it("explains when the investigation cannot be loaded", async () => {
    const defaultImplementation = apiRequestMock.getMockImplementation()!;
    apiRequestMock.mockImplementation((path: string, ...rest: unknown[]) => path.endsWith("/investigation")
      ? Promise.reject(new Error("Order was not found"))
      : defaultImplementation(path, ...rest));
    renderOrders();
    fireEvent.click(await screen.findByRole("row", { name: /ALFA/ }));

    expect((await screen.findByText(/Order investigation could not be loaded/)).textContent)
      .toBe("Order investigation could not be loaded: Order was not found");
  });

  it("explains a rejected order from the recorded risk result and includes its educational disclaimer", async () => {
    const rejected = { ...order, status: "rejected" };
    const response = {
      source: "template",
      order: { id: rejected.id, symbol: "ALFA", side: "buy", type: "limit", quantity: 4, limitPricePaise: 12_500 },
      rejection: { rule: "MAX_ORDER_NOTIONAL", reason: "Recorded risk rule exceeded.", orderNotionalPaise: 50_000, totalEquityPaise: 100_000 },
      explanation: "The order was rejected by the recorded maximum order size check.",
      highlights: ["Recorded order notional: ₹500.00."],
      metrics: { totalEquityPaise: 112_000_000, cashBalancePaise: 90_000_000, contributedCapitalPaise: 100_000_000, returnPct: 12, realizedPnlPaise: 500_000, unrealizedPnlPaise: 2_000_000, dayChangePaise: 1_000_000, holdings: [] },
      disclaimer: "Educational explanation based on recorded simulated-trading data. Not financial advice or a recommendation.",
      generatedAt: "2026-12-10T10:00:00.000Z"
    };
    apiRequestMock.mockImplementation((path: string) => {
      if (path.startsWith("/api/v1/orders?")) return Promise.resolve({ orders: [rejected], pagination: { limit: 20, offset: 0, total: 1 } });
      if (path === "/api/ai/order-explain") return Promise.resolve(response);
      if (path.endsWith("/investigation")) return Promise.resolve(investigation);
      if (path.endsWith("/replay")) return Promise.resolve({ orderId: order.id, frames: [] });
      return Promise.reject(new Error(`Unexpected API request: ${path}`));
    });
    renderOrders();
    fireEvent.click(await screen.findByRole("row", { name: /ALFA/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Explain rejection" }));
    expect(await screen.findByText(response.explanation)).toBeTruthy();
    expect(screen.getByText(response.disclaimer, { exact: false })).toBeTruthy();
    expect(apiRequestMock).toHaveBeenCalledWith("/api/ai/order-explain", expect.anything(), "signed-token", {
      method: "POST", body: JSON.stringify({ orderId: rejected.id })
    });
  });

  it("shows loading and an error for rejection explanations", async () => {
    const rejected = { ...order, status: "rejected" };
    let rejectExplain!: (error: Error) => void;
    apiRequestMock.mockImplementation((path: string) => {
      if (path.startsWith("/api/v1/orders?")) return Promise.resolve({ orders: [rejected], pagination: { limit: 20, offset: 0, total: 1 } });
      if (path === "/api/ai/order-explain") return new Promise((_resolve, reject) => { rejectExplain = reject; });
      if (path.endsWith("/investigation")) return Promise.resolve(investigation);
      if (path.endsWith("/replay")) return Promise.resolve({ orderId: order.id, frames: [] });
      return Promise.reject(new Error(`Unexpected API request: ${path}`));
    });
    renderOrders();
    fireEvent.click(await screen.findByRole("row", { name: /ALFA/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Explain rejection" }));
    expect(await screen.findByRole("status")).toBeTruthy();
    rejectExplain(new Error("model unavailable"));
    expect((await screen.findByRole("alert")).textContent).toContain("Rejection explanation could not be loaded");
  });
});
