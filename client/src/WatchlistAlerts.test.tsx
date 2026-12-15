import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WatchlistAlerts } from "./WatchlistAlerts";

const { apiRequestMock } = vi.hoisted(() => ({ apiRequestMock: vi.fn() }));
vi.mock("./api", () => ({ apiRequest: apiRequestMock }));

const lists = [{ id: "list-1", name: "Markets", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", instruments: [{ symbol: "ALFA", name: "Alfa Industries", pricePaise: 12_000 }] }];
const alert = { id: "alert-1", watchlistId: "list-1", watchlistName: "Markets", symbol: "ALFA", instrumentName: "Alfa Industries", condition: "above", targetPricePaise: 12_500, enabled: true, triggeredAt: null, triggeredPricePaise: null, createdAt: "2026-01-01T00:00:00.000Z" };

function renderAlerts() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(<QueryClientProvider client={queryClient}><WatchlistAlerts watchlists={lists} token="signed-token" /></QueryClientProvider>);
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); apiRequestMock.mockReset(); });

describe("watchlist price alerts", () => {
  it("validates target price and creates an alert for a watched instrument", async () => {
    apiRequestMock.mockImplementation((path: string, _schema: unknown, _token: string, init?: RequestInit) => {
      if (path === "/api/watchlists/alerts") return Promise.resolve({ alerts: [] });
      if (init?.method === "POST") return Promise.resolve(alert);
      return Promise.resolve({ alerts: [alert] });
    });
    renderAlerts();
    await screen.findByText("No price alerts yet.");
    fireEvent.change(screen.getByLabelText("Instrument"), { target: { value: "ALFA" } });
    fireEvent.change(screen.getByLabelText("Target price (₹)"), { target: { value: "125.00" } });
    fireEvent.click(screen.getByRole("button", { name: "Create alert" }));
    expect(await screen.findByText(/At or above/)).toBeTruthy();
    expect(apiRequestMock).toHaveBeenCalledWith("/api/watchlists/list-1/alerts", expect.anything(), "signed-token", expect.objectContaining({ method: "POST", body: JSON.stringify({ symbol: "ALFA", condition: "above", targetPricePaise: 12_500 }) }));
  });

  it("shows loading, empty and error states and blocks malformed price input", async () => {
    let reject!: (reason: Error) => void;
    apiRequestMock.mockImplementation(() => new Promise((_resolve, fail) => { reject = fail; }));
    renderAlerts();
    expect(screen.getByText("Loading alerts…")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Instrument"), { target: { value: "ALFA" } });
    fireEvent.change(screen.getByLabelText("Target price (₹)"), { target: { value: "12.999" } });
    expect(screen.getByRole("button", { name: "Create alert" }).hasAttribute("disabled")).toBe(true);
    reject(new Error("service unavailable"));
    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});
