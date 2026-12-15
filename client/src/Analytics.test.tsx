import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnalyticsPage } from "./Analytics";

const { apiRequestMock, useAuthMock } = vi.hoisted(() => ({
  apiRequestMock: vi.fn(),
  useAuthMock: vi.fn()
}));

vi.mock("./api", () => ({ apiRequest: apiRequestMock }));
vi.mock("./auth", () => ({ useAuth: useAuthMock }));

const analytics = {
  realizedPnlPaise: 700,
  unrealizedPnlPaise: -200,
  totalPnlPaise: 500,
  closedTradeCount: 3,
  winningTradeCount: 2,
  losingTradeCount: 1,
  breakevenTradeCount: 0,
  winRatePct: 66.67,
  bestTrade: { symbol: "ALFA", quantity: 3, realizedPnlPaise: 900, executedAt: "2026-12-09T10:00:00.000Z" },
  worstTrade: { symbol: "BETA", quantity: 1, realizedPnlPaise: -200, executedAt: "2026-12-08T10:00:00.000Z" }
};

function renderAnalytics() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <AnalyticsPage />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  apiRequestMock.mockReset();
  useAuthMock.mockReturnValue({ token: "signed-token" });
  apiRequestMock.mockResolvedValue(analytics);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("analytics page", () => {
  it("shows persisted P&L, closed-fill outcomes, extrema and their formulas", async () => {
    renderAnalytics();
    expect(await screen.findByText("+₹7.00")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Portfolio performance" })).getByText("−₹2.00")).toBeTruthy();
    expect(screen.getByText("+₹5.00")).toBeTruthy();
    expect(screen.getByText("66.67%")).toBeTruthy();
    expect(screen.getByText(/3 closed fills · 2 profitable · 1 loss-making · 0 break-even/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Best realized fill" })).toBeTruthy();
    expect(screen.getByText("ALFA · 3 shares")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Worst realized fill" })).toBeTruthy();
    expect(screen.getByText("BETA · 1 share")).toBeTruthy();
    expect(screen.getByText(/Realized P&L is summed from persisted/)).toBeTruthy();
    expect(apiRequestMock).toHaveBeenCalledWith("/api/v1/portfolio/analytics", expect.anything(), "signed-token");
  });

  it("shows explicit empty states when the account has no closed fills", async () => {
    apiRequestMock.mockResolvedValue({
      ...analytics,
      realizedPnlPaise: 0,
      totalPnlPaise: -200,
      closedTradeCount: 0,
      winningTradeCount: 0,
      losingTradeCount: 0,
      breakevenTradeCount: 0,
      winRatePct: 0,
      bestTrade: null,
      worstTrade: null
    });
    renderAnalytics();
    expect(await screen.findAllByText("No closed fills to show yet.")).toHaveLength(2);
    expect(screen.getByText(/0 closed fills/)).toBeTruthy();
  });

  it("shows loading and API errors accessibly", async () => {
    let rejectRequest!: (reason: Error) => void;
    apiRequestMock.mockImplementation(() => new Promise((_resolve, reject) => { rejectRequest = reject; }));
    renderAnalytics();
    expect(screen.getByRole("status").textContent).toContain("Loading account analytics");
    await waitFor(() => expect(rejectRequest).toBeTypeOf("function"));
    rejectRequest(new Error("service unavailable"));
    expect((await screen.findByRole("alert")).textContent).toContain("Analytics could not be loaded");
  });
});
