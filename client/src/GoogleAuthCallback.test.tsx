import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { GoogleAuthCallback } from "./GoogleAuthCallback";

const { completeGoogleSignIn } = vi.hoisted(() => ({ completeGoogleSignIn: vi.fn() }));
vi.mock("./auth", () => ({ useAuth: () => ({ completeGoogleSignIn }) }));

afterEach(() => {
  cleanup();
  completeGoogleSignIn.mockReset();
  window.history.replaceState({}, "", "/");
});

function renderCallback() {
  return render(<MemoryRouter initialEntries={["/auth/google/callback"]}>
    <Routes>
      <Route element={<GoogleAuthCallback />} path="/auth/google/callback" />
      <Route element={<p>Signed in</p>} path="/app/dashboard" />
    </Routes>
  </MemoryRouter>);
}

describe("Google OAuth callback", () => {
  it("exchanges the one-time handoff and completes navigation", async () => {
    window.history.replaceState({}, "", "/auth/google/callback#handoff=one-time-code-value-123456789012345678901234567890");
    completeGoogleSignIn.mockResolvedValue(undefined);
    renderCallback();

    expect(await screen.findByText("Signed in")).toBeTruthy();
    expect(completeGoogleSignIn).toHaveBeenCalledWith("one-time-code-value-123456789012345678901234567890");
    expect(window.location.hash).toBe("");
  });

  it("explains cancelled provider login without attempting an exchange", async () => {
    window.history.replaceState({}, "", "/auth/google/callback#error=cancelled");
    renderCallback();

    expect((await screen.findByRole("alert")).textContent).toMatch(/was cancelled/i);
    expect(screen.getByRole("link", { name: "Return to sign in" }).getAttribute("href")).toBe("/login");
    expect(completeGoogleSignIn).not.toHaveBeenCalled();
  });

  it("shows exchange failures and allows a retry from login", async () => {
    window.history.replaceState({}, "", "/auth/google/callback#handoff=one-time-code-value-123456789012345678901234567890");
    completeGoogleSignIn.mockRejectedValue(new Error("Google sign-in has expired. Please try again."));
    renderCallback();

    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/expired/i));
    expect(screen.getByRole("link", { name: "Return to sign in" })).toBeTruthy();
  });
});
