import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LeaguePage } from "./League";

const { apiRequestMock, useAuthMock } = vi.hoisted(() => ({
  apiRequestMock: vi.fn(),
  useAuthMock: vi.fn()
}));

vi.mock("./api", () => ({ apiRequest: apiRequestMock }));
vi.mock("./auth", () => ({ useAuth: useAuthMock }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("league workspace", () => {
  it("shows paginated standings and requests the next page", async () => {
    useAuthMock.mockReturnValue({ token: "user-token" });
    apiRequestMock.mockImplementation((path: string) => Promise.resolve(path === "/api/league/challenges" ? { challenges: [] } : {
      entries: [{
        rank: path.includes("offset=20") ? 21 : 1,
        displayName: "Trader",
        currentEquityPaise: 110_000_000,
        returnPct: 10,
        maxDrawdownPct: 2,
        riskAdjustedScore: 5,
        updatedAt: "2026-10-25T05:00:00.000Z"
      }],
      pagination: {
        limit: 20,
        offset: path.includes("offset=20") ? 20 : 0,
        total: 25
      }
    }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <LeaguePage />
      </QueryClientProvider>
    );
    expect(await screen.findByRole("rowheader", { name: "Trader" })).toBeTruthy();
    expect(screen.getByText("+10.00%")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(apiRequestMock).toHaveBeenCalledWith(
      "/api/league?limit=20&offset=20",
      expect.anything(),
      "user-token"
    ));
    expect(await screen.findByText("#21")).toBeTruthy();
  });

  it("lets admins create a challenge and shows scheduled entries", async () => {
    useAuthMock.mockReturnValue({ token: "admin-token", user: { role: "admin" } });
    const challenge = {
      id: "8a90b645-9222-4f70-99c5-8602dd1ae90a", name: "Spring Sprint", description: "Trade carefully",
      startsAt: new Date(Date.now() + 60 * 60_000).toISOString(), endsAt: new Date(Date.now() + 25 * 60 * 60_000).toISOString(),
      activatedAt: null, completedAt: null, status: "scheduled", participantCount: 0,
      entryStatus: "not_joined", canJoin: false, canLeave: false
    };
    apiRequestMock.mockImplementation((path: string, _schema: unknown, _token: string, options?: RequestInit) => {
      if (path === "/api/league/challenges" && options?.method === "POST") return Promise.resolve(challenge);
      if (path === "/api/league/challenges") return Promise.resolve({ challenges: [challenge] });
      if (path.includes("/leaderboard")) return Promise.resolve({ challenge, entries: [], pagination: { limit: 50, offset: 0, total: 0 } });
      return Promise.resolve({ entries: [], pagination: { limit: 20, offset: 0, total: 0 } });
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><LeaguePage /></QueryClientProvider>);
    expect(await screen.findByText("Spring Sprint")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Challenge name"), { target: { value: "New Sprint" } });
    fireEvent.change(screen.getByLabelText("Challenge starts at"), { target: { value: "2027-01-01T12:00" } });
    fireEvent.change(screen.getByLabelText("Challenge ends at"), { target: { value: "2027-01-01T14:00" } });
    fireEvent.click(screen.getByRole("button", { name: "Create challenge" }));
    await waitFor(() => expect(apiRequestMock).toHaveBeenCalledWith(
      "/api/league/challenges", expect.anything(), "admin-token", expect.objectContaining({ method: "POST" })
    ));
  });

  it("shows challenge loading and error states", async () => {
    useAuthMock.mockReturnValue({ token: "user-token", user: { role: "user" } });
    apiRequestMock.mockImplementation((path: string) => path === "/api/league/challenges"
      ? Promise.reject(new Error("offline"))
      : Promise.resolve({ entries: [], pagination: { limit: 20, offset: 0, total: 0 } }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><LeaguePage /></QueryClientProvider>);
    expect(await screen.findByText(/Challenges could not be loaded: offline/i)).toBeTruthy();
  });

  it("lets an eligible trader join and opens the challenge standings", async () => {
    useAuthMock.mockReturnValue({ token: "user-token", user: { role: "user" } });
    const challenge = {
      id: "8a90b645-9222-4f70-99c5-8602dd1ae90a", name: "Spring Sprint", description: "Trade carefully",
      startsAt: new Date(Date.now() + 60 * 60_000).toISOString(), endsAt: new Date(Date.now() + 25 * 60 * 60_000).toISOString(),
      activatedAt: null, completedAt: null, status: "scheduled", participantCount: 3,
      entryStatus: "not_joined", canJoin: true, canLeave: false
    };
    apiRequestMock.mockImplementation((path: string, _schema: unknown, _token: string, options?: RequestInit) => {
      if (path.endsWith("/join") && options?.method === "POST") return Promise.resolve({ joined: true });
      if (path.includes("/leaderboard")) return Promise.resolve({ challenge, entries: [], pagination: { limit: 50, offset: 0, total: 0 } });
      if (path === "/api/league/challenges") return Promise.resolve({ challenges: [challenge] });
      return Promise.resolve({ entries: [], pagination: { limit: 20, offset: 0, total: 0 } });
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={queryClient}><LeaguePage /></QueryClientProvider>);
    expect(await screen.findByText("Spring Sprint")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Join" }));
    await waitFor(() => expect(apiRequestMock).toHaveBeenCalledWith(
      `/api/league/challenges/${challenge.id}/join`, expect.anything(), "user-token", { method: "POST" }
    ));
    expect(await screen.findByText("Standings appear after the server records the challenge start snapshot.")).toBeTruthy();
  });
});
