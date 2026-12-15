import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger } from "./logger.js";

describe("structured log redaction", () => {
  it("redacts credentials in headers and nested error metadata", () => {
    let output = "";
    const destination = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        output += chunk.toString();
        callback();
      }
    });
    const logger = createLogger(destination);
    logger.info({
      headers: { Authorization: "header-secret" },
      password: "password-secret",
      token: "token-secret",
      details: { access_token: "nested-token-secret" },
      safe: "visible"
    }, "redaction fixture");

    expect(output).toContain("visible");
    for (const secret of ["header-secret", "password-secret", "token-secret", "nested-token-secret"]) {
      expect(output).not.toContain(secret);
    }
    expect(output.match(/\[Redacted\]/g)?.length).toBeGreaterThanOrEqual(4);
    logger.flush();
  });
});
