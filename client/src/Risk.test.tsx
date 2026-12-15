import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { RiskPage } from "./Risk";

const { apiRequestMock, useAuthMock } = vi.hoisted(() => ({
  apiRequestMock: vi.fn(),
  useAuthMock: vi.fn()
}));

vi.mock("./api", () => ({ apiRequest: apiRequestMock }));
vi.mock("./auth", () => ({ useAuth: useAuthMock }));

const accountId = "773a2a95-9244-44ad-93f0-66f210c47918";
const instrumentId = "e246e1cb-8d22-4e59-b139-8fbaf801874d";
const alertId = "cf54e518-69f6-4bc9-9961-96eec0917c93";
const rules = {
  accountId,
  maxOrderNotionalPaise: 1_000_000,
  maxSingleStockConcentrationPct: 45,
  maxSectorConcentrationPct: 55,
  createdAt: "2026-10-25T10:00:00.000Z",
  updatedAt: "2026-10-25T10:00:00.000Z"
};
const summary = {
  accountId,
  totalEquityPaise: 100_000,
  singleStocks: [{ name: "ALFA", sector: "Technology", marketValuePaise: 42_000, concentrationPct: 42 }],
  sectors: [{ name: "Technology", marketValuePaise: 42_000, concentrationPct: 42 }],
  warnings: []
};
const instrument = {
  id: instrumentId,
  symbol: "ALFA",
  name: "Alfa Industries",
  sector: "Technology",
  tickSizePaise: 1,
  lastPricePaise: 10_000,
  createdAt: "2026-10-25T10:00:00.000Z",
  updatedAt: "2026-10-25T10:00:00.000Z"
};
let acknowledgedAt: string | null;
const guardian = {
  asOf: "2026-12-10T10:00:00.000Z",
  tradingDay: "2026-12-10",
  equityPaise: 100_000,
  cashPaise: 58_000,
  reservedPaise: 3_000,
  buyingPowerPaise: 55_000,
  investedPaise: 42_000,
  cashPct: 58,
  investedPct: 42,
  rules: { ...rules, maxPositionQuantity: 10, maxDailyLossPaise: 10_000, maxDrawdownPct: 20 },
  stocks: [{ symbol: "ALFA", sector: "Technology", quantity: 4, pricePaise: 10_500, marketValuePaise: 42_000, concentrationPct: 42, limitPct: 45, status: "warning" }],
  sectors: [{ name: "Technology", symbols: ["ALFA"], marketValuePaise: 42_000, concentrationPct: 42, limitPct: 55, status: "ok" }],
  diversification: { holdingsCount: 1, sectorCount: 1, hhi: 1, effectiveHoldings: 1, largestPositionPct: 42, rating: "concentrated" },
  positions: [{ symbol: "ALFA", quantity: 4, pendingBuyQuantity: 5, limit: 10, utilisationPct: 90, status: "warning" }],
  dailyLoss: { startOfDayEquityPaise: 108_000, pnlPaise: -8_000, pnlPct: -7.41, lossPaise: 8_000, limitPaise: 10_000, utilisationPct: 80, status: "warning" },
  drawdown: { peakEquityPaise: 110_000, currentPct: 9.09, maxPct: 12.5, limitPct: 20, status: "ok" },
  recommendations: [{
    id: "daily-loss",
    severity: "warning",
    title: "Approaching your daily loss limit",
    explanation: "Today's loss of ₹80.00 is 80% of your ₹100.00 daily loss limit.",
    formula: "daily loss = max(0, equity at start of day − current equity)",
    action: "Consider reducing position sizes for the rest of the day."
  }]
};

function renderRiskPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter><RiskPage /></MemoryRouter>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  acknowledgedAt = null;
  apiRequestMock.mockReset();
  useAuthMock.mockReturnValue({ token: "signed-token" });
  apiRequestMock.mockImplementation((path: string, _schema: unknown, _token: string | undefined, init?: RequestInit) => {
    if (path === "/api/v1/risk/rules" && init?.method === "PUT") return Promise.resolve(rules);
    if (path === "/api/v1/risk/rules") return Promise.resolve(rules);
    if (path === "/api/v1/risk/summary") return Promise.resolve(summary);
    if (path === "/api/v1/risk/guardian") return Promise.resolve(guardian);
    if (path === "/api/market/instruments") return Promise.resolve({ instruments: [{ instrument, quote: null }] });
    if (path.startsWith("/api/v1/risk/alerts?")) return Promise.resolve({
      alerts: [{
        id: alertId,
        accountId,
        ruleId: null,
        orderId: null,
        alertType: "CONCENTRATION_WARNING",
        severity: "warning",
        message: "ALFA is approaching its single-stock threshold",
        details: {},
        acknowledgedAt,
        createdAt: "2026-10-25T10:00:00.000Z"
      }],
      pagination: { limit: 50, offset: 0, total: 1 }
    });
    if (path === "/api/v1/risk/preview") return Promise.resolve({
      symbol: "ALFA",
      sector: "Technology",
      side: "buy",
      quantity: 2,
      pricePaise: 10_000,
      orderNotionalPaise: 20_000,
      totalEquityPaise: 100_000,
      currentStockPct: 42,
      projectedStockPct: 62,
      currentSectorPct: 42,
      projectedSectorPct: 62,
      rejection: "This trade would raise ALFA from 42% to 62%, exceeding your 45% limit"
    });
    if (path === `/api/v1/risk/alerts/${alertId}`) {
      const input = JSON.parse(String(init?.body)) as { acknowledged: boolean };
      acknowledgedAt = input.acknowledged ? "2026-10-25T11:00:00.000Z" : null;
      return Promise.resolve({
        id: alertId,
        accountId,
        ruleId: null,
        orderId: null,
        alertType: "CONCENTRATION_WARNING",
        severity: "warning",
        message: "ALFA is approaching its single-stock threshold",
        details: {},
        acknowledgedAt,
        createdAt: "2026-10-25T10:00:00.000Z"
      });
    }
    return Promise.reject(new Error(`Unexpected API request: ${path}`));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("risk workspace", () => {
  it("validates and saves risk thresholds and colors near-limit concentrations", async () => {
    renderRiskPage();
    expect(await screen.findByRole("meter", { name: /Stock ALFA concentration/ })).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Maximum single-stock concentration/), { target: { value: "101" } });
    fireEvent.click(screen.getByRole("button", { name: "Save risk limits" }));
    expect(screen.getByLabelText(/Maximum single-stock concentration/).getAttribute("aria-invalid")).toBe("true");
    expect(apiRequestMock).not.toHaveBeenCalledWith(
      "/api/v1/risk/rules",
      expect.anything(),
      "signed-token",
      expect.objectContaining({ method: "PUT" })
    );

    fireEvent.change(screen.getByLabelText(/Maximum single-stock concentration/), { target: { value: "50" } });
    fireEvent.click(screen.getByRole("button", { name: "Save risk limits" }));
    await waitFor(() => expect(apiRequestMock).toHaveBeenCalledWith(
      "/api/v1/risk/rules",
      expect.anything(),
      "signed-token",
      { method: "PUT", body: JSON.stringify({
        maxOrderNotionalPaise: 1_000_000,
        maxSingleStockConcentrationPct: 50,
        maxSectorConcentrationPct: 55
      }) }
    ));
  });

  it("previews a hypothetical order and clearly shows a risk rejection", async () => {
    renderRiskPage();
    fireEvent.change(await screen.findByLabelText("Instrument"), { target: { value: "ALFA" } });
    fireEvent.change(screen.getByLabelText("Quantity"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview concentration" }));

    const result = await screen.findByRole("status", { name: "What-if preview result" });
    expect(within(result).getByText("Would be rejected by risk limits")).toBeTruthy();
    expect(within(result).getByText(/exceeding your 45% limit/)).toBeTruthy();
    expect(apiRequestMock).toHaveBeenCalledWith(
      "/api/v1/risk/preview",
      expect.anything(),
      "signed-token",
      { method: "POST", body: JSON.stringify({ symbol: "ALFA", side: "buy", quantity: 2 }) }
    );
  });

  it("toggles risk alerts between unread and read", async () => {
    renderRiskPage();
    const alert = await screen.findByText("ALFA is approaching its single-stock threshold");
    const alertRow = alert.closest("li");
    if (alertRow === null) throw new Error("Risk alert row was not rendered");
    fireEvent.click(within(alertRow).getByRole("button", { name: "Mark as read" }));
    expect(await within(alertRow).findByText("Read")).toBeTruthy();
    expect(apiRequestMock).toHaveBeenCalledWith(
      `/api/v1/risk/alerts/${alertId}`,
      expect.anything(),
      "signed-token",
      { method: "PATCH", body: JSON.stringify({ acknowledged: true }) }
    );
  });

  it("shows the risk guardian figures, limit status and explainable recommendations", async () => {
    renderRiskPage();
    const metrics = await screen.findByRole("group", { name: "Risk guardian metrics" });
    expect(within(metrics).getByText("Buying power")).toBeTruthy();
    expect(within(metrics).getByText("₹550.00")).toBeTruthy();
    expect(within(metrics).getByText("−₹80.00 (-7.41%)")).toBeTruthy();
    expect(within(metrics).getByText(/Near limit · Loss ₹80.00 of ₹100.00/)).toBeTruthy();
    expect(within(metrics).getByText("9.09%")).toBeTruthy();
    expect(within(metrics).getByText("1.0 effective · Concentrated")).toBeTruthy();

    const positions = screen.getByRole("region", { name: "Scrollable position limits table" });
    const alfaRow = within(positions).getByRole("row", { name: /ALFA/ });
    expect(within(alfaRow).getByText("90.0%")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Scrollable sector exposure table" })).toBeTruthy();

    const recommendations = screen.getByRole("region", { name: "Risk recommendations" });
    expect(within(recommendations).getByText("Approaching your daily loss limit")).toBeTruthy();
    expect(within(recommendations).getByText("Consider reducing position sizes for the rest of the day.")).toBeTruthy();
    expect(within(recommendations).getByText(/equity at start of day − current equity/)).toBeTruthy();
  });

  it("validates and saves the optional guardian limits, sending null for a cleared limit", async () => {
    const defaultImplementation = apiRequestMock.getMockImplementation()!;
    apiRequestMock.mockImplementation((path: string, ...rest: unknown[]) => path === "/api/v1/risk/rules" && rest[2] === undefined
      ? Promise.resolve({ ...rules, maxPositionQuantity: null, maxDailyLossPaise: null, maxDrawdownPct: 20 })
      : defaultImplementation(path, ...rest));
    renderRiskPage();
    const positionInput = await screen.findByLabelText("Maximum position size (shares)");
    fireEvent.change(positionInput, { target: { value: "2.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save risk limits" }));
    expect(positionInput.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Enter a whole number of shares, or leave blank for no limit.")).toBeTruthy();

    fireEvent.change(positionInput, { target: { value: "250" } });
    fireEvent.change(screen.getByLabelText("Daily loss limit (₹)"), { target: { value: "1500.50" } });
    fireEvent.change(screen.getByLabelText("Maximum drawdown (%)"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save risk limits" }));
    await waitFor(() => expect(apiRequestMock).toHaveBeenCalledWith(
      "/api/v1/risk/rules",
      expect.anything(),
      "signed-token",
      { method: "PUT", body: JSON.stringify({
        maxOrderNotionalPaise: 1_000_000,
        maxSingleStockConcentrationPct: 45,
        maxSectorConcentrationPct: 55,
        maxPositionQuantity: 250,
        maxDailyLossPaise: 150_050,
        maxDrawdownPct: null
      }) }
    ));
  });
});
