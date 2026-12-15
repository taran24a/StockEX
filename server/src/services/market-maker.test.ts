import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { startMarketMaker } from "./market-maker.js";

describe("market-maker lifecycle", () => {
  it("waits for an active database tick before stopping", async () => {
    let finishQuery: ((result: { rows: never[] }) => void) | undefined;
    const query = vi.fn(() => new Promise<{ rows: never[] }>((resolve) => {
      finishQuery = resolve;
    }));
    const pool = { query } as unknown as Pool;
    const stop = startMarketMaker(pool, 60_000);

    expect(query).toHaveBeenCalledTimes(1);
    let stopped = false;
    const stopping = stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);

    finishQuery?.({ rows: [] });
    await stopping;

    expect(stopped).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
  });
});
