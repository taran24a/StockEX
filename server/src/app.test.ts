import express from "express";
import * as Minio from "minio";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ErrorResponseSchema, HealthResponseSchema } from "@tradewise/shared";
import { app, createApp } from "./app.js";
import { loadEnvironment } from "./config/index.js";
import { NotFoundError } from "./services/errors.js";
import { errorHandler } from "./middleware/error-handler.js";
import { sanitizeRequest } from "./middleware/sanitize-request.js";
import { validateBody, validateParams, validateQuery } from "./http-validation.js";
import type { Pool } from "pg";

const validationApp = express();
validationApp.use(express.json());
validationApp.use(sanitizeRequest);
validationApp.post(
  "/body",
  validateBody(z.object({ name: z.string().min(2) })),
  (request, response) => response.json(request.body)
);
validationApp.get(
  "/params/:id",
  validateParams(z.object({ id: z.uuid() })),
  (_request, response) => response.sendStatus(204)
);
validationApp.get(
  "/query",
  validateQuery(z.object({ limit: z.coerce.number().int().min(1).max(10) })),
  (_request, response) => response.sendStatus(204)
);
validationApp.use((_request, _response, next) => next(new NotFoundError()));
validationApp.use(errorHandler);

describe("GET /api/v1/health", () => {
  it("serves the hand-maintained OpenAPI YAML through Swagger UI", async () => {
    const docsRedirect = await request(app).get("/api/docs");
    const docs = await request(app).get("/api/docs/");
    const swaggerInitializer = await request(app).get("/api/docs/swagger-ui-init.js");
    const specification = await request(app).get("/api/docs/openapi.yaml");

    expect(docsRedirect.status).toBe(301);
    expect(docsRedirect.headers.location).toBe("/api/docs/");
    expect(docs.status).toBe(200);
    expect(swaggerInitializer.status).toBe(200);
    expect(swaggerInitializer.text).toContain("/api/docs/openapi.yaml");
    expect(specification.status).toBe(200);
    expect(specification.text).toContain("openapi: 3.1.0");
    expect(specification.text).toContain("/api/v1/orders/{id}/timeline:");
    expect(specification.text).toContain("/api/admin/instruments/import:");
  });

  describe("GET /api/health/database", () => {
    const environment = loadEnvironment({
      DATABASE_URL: "postgres://test-user:test-password@localhost:5432/tradewise",
      JWT_SECRET: "test-secret-that-is-long-enough-for-this-suite"
    });
    const objectStorage = new Minio.Client({
      endPoint: environment.MINIO_ENDPOINT,
      port: environment.MINIO_PORT,
      useSSL: environment.MINIO_USE_SSL,
      accessKey: environment.MINIO_ACCESS_KEY,
      secretKey: environment.MINIO_SECRET_KEY
    });

    it("reports the connected database name without exposing credentials", async () => {
      const pool = {
        query: vi.fn().mockResolvedValue({ rows: [{ database: "tradewise" }] })
      } as unknown as Pool;
      const healthApp = createApp({ pool, environment, objectStorage });

      const response = await request(healthApp).get("/api/health/database");

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ status: "ok", database: "tradewise" });
      expect(JSON.stringify(response.body)).not.toContain("test-password");
    });

    it("reports a safe unavailable status when PostgreSQL cannot be reached", async () => {
      const pool = {
        query: vi.fn().mockRejectedValue(new Error("connection refused"))
      } as unknown as Pool;
      const healthApp = createApp({ pool, environment, objectStorage });

      const response = await request(healthApp).get("/api/health/database");

      expect(response.status).toBe(503);
      expect(response.body).toEqual({ status: "error", database: "tradewise" });
      expect(JSON.stringify(response.body)).not.toContain("connection refused");
      expect(JSON.stringify(response.body)).not.toContain("test-password");
    });

    it("uses only the explicitly configured trusted proxy hop count", () => {
      const trustedEnvironment = loadEnvironment({
        DATABASE_URL: "postgres://test-user:test-password@localhost:5432/tradewise",
        JWT_SECRET: "test-secret-that-is-long-enough-for-this-suite",
        TRUST_PROXY_HOPS: "1"
      });
      const healthApp = createApp({
        pool: { query: vi.fn() } as unknown as Pool,
        environment: trustedEnvironment,
        objectStorage
      });

      expect(healthApp.get("trust proxy")).toBe(1);
    });
  });

  it("returns a response matching the shared health contract", async () => {
    // SYLLABUS: Postman-alternative testing
    const response = await request(app).get("/api/v1/health");

    expect(response.status).toBe(200);
    expect(HealthResponseSchema.parse(response.body)).toEqual({ status: "ok" });
    expect(response.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["strict-transport-security"]).toContain("max-age=31536000");
  });

  it("returns a shared error response for unknown routes", async () => {
    const response = await request(app).get("/api/not-a-route");

    expect(response.status).toBe(404);
    expect(ErrorResponseSchema.parse(response.body).error.code).toBe("NOT_FOUND");
  });

  it("returns a shared validation error for an invalid request body", async () => {
    const response = await request(validationApp).post("/body").send({ name: "x" });

    expect(response.status).toBe(400);
    expect(ErrorResponseSchema.parse(response.body).error.code).toBe("VALIDATION_ERROR");
  });

  it("sanitizes request strings without changing password values", async () => {
    const response = await request(validationApp)
      .post("/body")
      .send({ name: "<b>Trader</b>", password: "<b>unchanged</b>" });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ name: "Trader", password: "<b>unchanged</b>" });
  });

  it("validates route parameters and query parameters", async () => {
    const invalidParams = await request(validationApp).get("/params/not-a-uuid");
    const invalidQuery = await request(validationApp).get("/query?limit=11");

    expect(invalidParams.status).toBe(400);
    expect(ErrorResponseSchema.parse(invalidParams.body).error.code).toBe("VALIDATION_ERROR");
    expect(invalidQuery.status).toBe(400);
    expect(ErrorResponseSchema.parse(invalidQuery.body).error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects malformed JSON with a client error", async () => {
    const response = await request(app).post("/api/not-a-route").set("Content-Type", "application/json").send("{");

    expect(response.status).toBe(400);
    expect(ErrorResponseSchema.parse(response.body).error.code).toBe("INVALID_JSON");
  });
});
