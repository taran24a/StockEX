import process from "node:process";
import { spawnSync } from "node:child_process";
import { URL, fileURLToPath } from "node:url";

if (process.env.SMOKE_DATABASE_URL === undefined) {
  process.stderr.write("Set SMOKE_DATABASE_URL to the dedicated tradewise_test database before running the smoke test.\n");
  process.exit(1);
}

const vitestCli = fileURLToPath(new URL("../../node_modules/vitest/vitest.mjs", import.meta.url));
const result = spawnSync(
  process.execPath,
  // Both suites share tradewise_test and the smoke test runs the market maker, so they run one file at a time.
  [vitestCli, "run", "src/smoke.e2e.test.ts", "src/matching.integration.test.ts", "src/risk-guardian.integration.test.ts", "--no-file-parallelism"],
  {
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    env: process.env,
    stdio: "inherit"
  }
);

if (result.error !== undefined) {
  throw result.error;
}
process.exitCode = result.status ?? 1;
