import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";

export interface GoogleFlowState {
  state: string;
  nonce: string;
  codeVerifier: string;
  expiresAt: number;
}

export function createGoogleFlowState(): GoogleFlowState {
  return {
    state: randomBytes(32).toString("base64url"),
    nonce: randomBytes(32).toString("base64url"),
    codeVerifier: randomBytes(32).toString("base64url"),
    expiresAt: Date.now() + 10 * 60_000
  };
}

export function sealGoogleFlowState(flow: GoogleFlowState, secret: string): string {
  const payload = Buffer.from(JSON.stringify(flow)).toString("base64url");
  const signature = createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

export function openGoogleFlowState(value: string, secret: string): GoogleFlowState | null {
  const [payload, signature] = value.split(".");
  if (!payload || !signature) return null;
  const expected = createHmac("sha256", secret).update(payload).digest();
  let actual: Buffer;
  try {
    actual = Buffer.from(signature, "base64url");
  } catch {
    return null;
  }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const flow = parsed as Partial<GoogleFlowState>;
    if (typeof flow.state !== "string" || typeof flow.nonce !== "string" ||
        typeof flow.codeVerifier !== "string" || typeof flow.expiresAt !== "number" ||
        flow.expiresAt <= Date.now()) return null;
    return flow as GoogleFlowState;
  } catch {
    return null;
  }
}

export function createGoogleOAuthClient(clientId: string, clientSecret: string, redirectUri: string): OAuth2Client {
  return new OAuth2Client(clientId, clientSecret, redirectUri);
}

export function createGoogleAuthorizationUrl(client: OAuth2Client, flow: GoogleFlowState): string {
  const challenge = createHashForPkce(flow.codeVerifier);
  return client.generateAuthUrl({
    response_type: "code",
    scope: ["openid", "email", "profile"],
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: challenge,
    code_challenge_method: CodeChallengeMethod.S256,
    prompt: "select_account"
  });
}

function createHashForPkce(verifier: string): string {
  // Kept isolated so tests can assert the exact S256 challenge derivation.
  return createHash("sha256").update(verifier).digest("base64url");
}

