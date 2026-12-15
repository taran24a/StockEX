import { describe, expect, it } from "vitest";
import { createGoogleAuthorizationUrl, createGoogleFlowState, openGoogleFlowState, sealGoogleFlowState } from "./google-oauth.js";

describe("Google OAuth flow state", () => {
  it("creates signed short-lived state with independent nonce and PKCE verifier", () => {
    const flow = createGoogleFlowState();
    const sealed = sealGoogleFlowState(flow, "test-secret");

    expect(openGoogleFlowState(sealed, "test-secret")).toEqual(flow);
    expect(flow.state).not.toBe(flow.nonce);
    expect(flow.codeVerifier).not.toBe(flow.state);
    expect(flow.expiresAt).toBeGreaterThan(Date.now());
    expect(openGoogleFlowState(sealed, "wrong-secret")).toBeNull();
    expect(openGoogleFlowState(`${sealed}x`, "test-secret")).toBeNull();
  });

  it("rejects expired signed state", () => {
    const sealed = sealGoogleFlowState({
      state: "state", nonce: "nonce", codeVerifier: "verifier", expiresAt: Date.now() - 1
    }, "test-secret");
    expect(openGoogleFlowState(sealed, "test-secret")).toBeNull();
  });

  it("sends OIDC scopes, nonce, state and an S256 PKCE challenge to Google", () => {
    const flow = createGoogleFlowState();
    let captured: Record<string, unknown> | undefined;
    const client = {
      generateAuthUrl(options: Record<string, unknown>) {
        captured = options;
        return "https://accounts.google.com/o/oauth2/v2/auth";
      }
    } as never;

    expect(createGoogleAuthorizationUrl(client, flow)).toContain("accounts.google.com");
    expect(captured).toMatchObject({ state: flow.state, nonce: flow.nonce, code_challenge_method: "S256" });
    expect(captured?.scope).toEqual(["openid", "email", "profile"]);
    expect(captured?.code_challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
