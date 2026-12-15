import { describe, expect, it } from "vitest";
import { assertSeedAllowed } from "./seed-guard.js";

describe("development seed guard", () => {
  it("refuses to create known demo and administrator accounts in production", () => {
    expect(() => assertSeedAllowed("production")).toThrow("disabled in production");
  });

  it("allows explicit development and test environments", () => {
    expect(() => assertSeedAllowed("development")).not.toThrow();
    expect(() => assertSeedAllowed("test")).not.toThrow();
  });
});
