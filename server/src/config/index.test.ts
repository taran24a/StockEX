import { describe, expect, it } from "vitest";
import { loadEnvironment } from "./index.js";

const secureProductionConfig = {
  NODE_ENV: "production",
  DATABASE_URL: "postgres://tw-app:very-long-production-password@db.internal:5432/tradewise",
  JWT_SECRET: "p".repeat(64),
  MINIO_ACCESS_KEY: "tradewise-production",
  MINIO_SECRET_KEY: "m".repeat(40),
  CLIENT_ORIGIN: "https://trade.example"
};

describe("environment validation", () => {
  it("requires explicit production secrets, storage credentials, database and HTTPS browser origin", () => {
    expect(() => loadEnvironment({ NODE_ENV: "production" })).toThrow(/DATABASE_URL.*JWT_SECRET/);
    expect(() => loadEnvironment({
      ...secureProductionConfig,
      CLIENT_ORIGIN: "http://trade.example"
    })).toThrow(/CLIENT_ORIGIN/);
    expect(() => loadEnvironment({
      ...secureProductionConfig,
      MINIO_SECRET_KEY: "tradewise-local"
    })).toThrow(/MINIO_SECRET_KEY/);
    expect(() => loadEnvironment({
      ...secureProductionConfig,
      JWT_SECRET: "w".repeat(40)
    })).toThrow(/JWT_SECRET/);
    expect(() => loadEnvironment({
      ...secureProductionConfig,
      DATABASE_URL: "postgres://tradewise:tradewise@db.internal:5432/tradewise"
    })).toThrow(/DATABASE_URL/);
  });

  it("reports invalid environment key names without echoing credential values", () => {
    const secretValue = "private-db-password-that-must-not-be-echoed";
    let error: unknown;
    try {
      loadEnvironment({
        DATABASE_URL: `not-a-url-${secretValue}`,
        JWT_SECRET: "test-secret-that-is-long-enough-for-this-suite"
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("DATABASE_URL");
    expect((error as Error).message).not.toContain(secretValue);
  });

  it("defaults trusted proxy hops to zero and bounds configured hop counts", () => {
    expect(loadEnvironment({ JWT_SECRET: "test-secret-that-is-long-enough-for-this-suite" }).TRUST_PROXY_HOPS).toBe(0);
    expect(loadEnvironment({
      JWT_SECRET: "test-secret-that-is-long-enough-for-this-suite",
      TRUST_PROXY_HOPS: "1"
    }).TRUST_PROXY_HOPS).toBe(1);
    expect(() => loadEnvironment({ TRUST_PROXY_HOPS: "6" })).toThrow(/TRUST_PROXY_HOPS/);
  });

  it("requires Google OAuth client ID and secret to be configured together", () => {
    expect(() => loadEnvironment({
      GOOGLE_CLIENT_ID: "client-id",
      JWT_SECRET: "test-secret-that-is-long-enough-for-this-suite"
    })).toThrow(/GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/);
    expect(loadEnvironment({
      GOOGLE_CLIENT_ID: "client-id",
      GOOGLE_CLIENT_SECRET: "client-secret",
      JWT_SECRET: "test-secret-that-is-long-enough-for-this-suite"
    }).GOOGLE_REDIRECT_URI).toContain("/api/auth/google/callback");
  });
});
