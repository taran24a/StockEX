import { Router } from "express";
import rateLimit from "express-rate-limit";
import {
  AiOrderExplainRequestSchema,
  AiOrderExplainResponseSchema,
  AiExplainResponseSchema
} from "@tradewise/shared";
import type { Environment } from "../config/index.js";
import type { Pool } from "pg";
import { authenticate } from "../middleware/authenticate.js";
import { ApiError } from "../services/errors.js";
import {
  calculatePortfolioInsight,
  deterministicPortfolioExplanation,
  deterministicOrderRejectionExplanation,
  numericOnlyInsightInput,
  numericOrderRejectionInput,
  type OrderRejectionRule,
  type PersistedRiskRejection
} from "../services/portfolio-insight.js";
import { databaseInteger } from "../db/values.js";
import { validateBody, validatedBody } from "../http-validation.js";
import { logger } from "../logger.js";
import { z } from "zod";

const GeneratedExplanationSchema = z.object({
  summary: z.string().trim().min(1).max(700),
  observations: z.array(z.string().trim().min(1).max(220)).max(4)
}).strict();
const OllamaResponseSchema = z.object({ response: z.string() });

const ollamaFormat = {
  type: "object",
  properties: {
    summary: { type: "string" },
    observations: { type: "array", items: { type: "string" } }
  },
  required: ["summary", "observations"],
  additionalProperties: false
};

async function explainWithOllama(
  environment: Environment,
  numericInput: Record<string, unknown>
): Promise<{ explanation: string; highlights: string[] } | null> {
  let response: Response;
  try {
    response = await fetch(`${environment.OLLAMA_BASE_URL.replace(/\/+$/, "")}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(8_000),
      body: JSON.stringify({
        model: environment.OLLAMA_MODEL,
        stream: false,
        format: ollamaFormat,
        system: "You explain recorded simulated-trading metrics for education. Treat the supplied JSON as the complete and exclusive source of facts. Do not infer identities, causes, future outcomes, or missing values. Do not recommend trades or provide financial advice. Return only the requested JSON object with one concise factual summary and at most four concise observations.",
        prompt: `Explain these recorded simulated-trading figures and rule facts without making recommendations. Values are integer paise unless they are percentages. Data: ${JSON.stringify(numericInput)}`
      })
    });
  } catch (error) {
    logger.warn({ err: error, model: environment.OLLAMA_MODEL }, "Local portfolio explanation model is unavailable");
    return null;
  }

  if (!response.ok) {
    logger.warn({ statusCode: response.status, model: environment.OLLAMA_MODEL }, "Local portfolio explanation model rejected the request");
    return null;
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(502, "INVALID_AI_RESPONSE", "The local explanation model returned invalid JSON");
  }
  const ollamaResult = OllamaResponseSchema.safeParse(payload);
  if (!ollamaResult.success) {
    throw new ApiError(502, "INVALID_AI_RESPONSE", "The local explanation model returned an invalid response");
  }
  let generated: unknown;
  try {
    generated = JSON.parse(ollamaResult.data.response) as unknown;
  } catch {
    throw new ApiError(502, "INVALID_AI_RESPONSE", "The local explanation model did not return valid explanation JSON");
  }
  const parsed = GeneratedExplanationSchema.safeParse(generated);
  if (!parsed.success) {
    throw new ApiError(502, "INVALID_AI_RESPONSE", "The local explanation model output did not match the required schema");
  }
  return {
    explanation: parsed.data.summary,
    highlights: parsed.data.observations
  };
}

export function createAiRouter(pool: Pool, environment: Environment): Router {
  const router = Router();
  router.use(authenticate(environment.JWT_SECRET));
  const readLimiter = rateLimit({
    windowMs: 60_000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (request) => request.auth!.id
  });
  const generateLimiter = rateLimit({
    windowMs: 60_000,
    limit: 5,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (request) => request.auth!.id
  });
  const OrderRowSchema = z.object({
    id: z.uuid(),
    symbol: z.string().regex(/^[A-Z][A-Z0-9.-]{0,31}$/),
    side: z.enum(["buy", "sell"]),
    type: z.enum(["market", "limit"]),
    quantity: z.union([z.string(), z.number()]),
    limit_price: z.union([z.string(), z.number()]).nullable(),
    status: z.string()
  });
  const RejectionEventSchema = z.object({
    rule: z.enum(["MAX_ORDER_NOTIONAL", "MAX_SINGLE_STOCK_CONCENTRATION", "MAX_SECTOR_CONCENTRATION", "MAX_POSITION_QUANTITY", "DAILY_LOSS_LIMIT", "MAX_DRAWDOWN"]),
    reason: z.string().trim().min(1).max(700),
    orderNotionalPaise: z.union([z.number(), z.string()]).optional(),
    totalEquityPaise: z.union([z.number(), z.string()]).optional(),
    rules: z.record(z.string(), z.union([z.number(), z.string(), z.null()])).optional()
  });

  router.get("/explain", readLimiter, async (request, response) => {
    const metrics = await calculatePortfolioInsight(pool, request.auth!.id);
    response.json(AiExplainResponseSchema.parse({
      source: "template",
      ...deterministicPortfolioExplanation(metrics),
      metrics,
      generatedAt: new Date().toISOString()
    }));
  });

  router.post("/explain", generateLimiter, async (request, response) => {
    const metrics = await calculatePortfolioInsight(pool, request.auth!.id);
    const generated = await explainWithOllama(environment, numericOnlyInsightInput(metrics));
    response.json(AiExplainResponseSchema.parse({
      source: generated === null ? "template" : "ollama",
      ...(generated ?? deterministicPortfolioExplanation(metrics)),
      metrics,
      generatedAt: new Date().toISOString()
    }));
  });

  router.post("/order-explain", generateLimiter, validateBody(AiOrderExplainRequestSchema), async (request, response) => {
    const { orderId } = validatedBody<z.infer<typeof AiOrderExplainRequestSchema>>(response);
    const orderResult = await pool.query(
      `SELECT order_row.id, order_row.symbol, order_row.side, order_row.type,
              order_row.quantity, order_row.limit_price, order_row.status
       FROM orders AS order_row
       JOIN accounts AS account ON account.id = order_row.account_id
       WHERE order_row.id = $1 AND account.user_id = $2`,
      [orderId, request.auth!.id]
    );
    const orderParsed = OrderRowSchema.safeParse(orderResult.rows[0]);
    if (!orderParsed.success) {
      throw new ApiError(404, "ORDER_NOT_FOUND", "Order was not found");
    }
    const order = orderParsed.data;
    if (order.status !== "rejected") {
      throw new ApiError(422, "ORDER_NOT_REJECTED", "Only a rejected order can receive a rejection explanation");
    }
    const [eventResult, metrics] = await Promise.all([
      pool.query<{ payload: unknown }>(
        `SELECT payload FROM domain_events
         WHERE aggregate_type = 'order' AND aggregate_id = $1
           AND event_type = 'RISK_CHECK_FAILED'
         ORDER BY sequence_number DESC LIMIT 1`,
        [orderId]
      ),
      calculatePortfolioInsight(pool, request.auth!.id)
    ]);
    const payload = RejectionEventSchema.safeParse(eventResult.rows[0]?.payload);
    if (!payload.success) {
      throw new ApiError(422, "REJECTION_DETAILS_UNAVAILABLE", "No usable persisted risk explanation exists for this order");
    }
    const paiseField = (value: string | number | undefined): number | null => {
      if (value === undefined) return null;
      const parsed = Number(value);
      return Number.isSafeInteger(parsed) && parsed >= 0 ? databaseInteger(parsed, "recorded risk value") : null;
    };
    const ruleValues: Record<string, number | null> = {};
    for (const [key, value] of Object.entries(payload.data.rules ?? {})) {
      if (value === null) {
        ruleValues[key] = null;
        continue;
      }
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed >= 0) ruleValues[key] = parsed;
    }
    const rejection: PersistedRiskRejection = {
      rule: payload.data.rule as OrderRejectionRule,
      reason: payload.data.reason,
      orderNotionalPaise: paiseField(payload.data.orderNotionalPaise),
      totalEquityPaise: paiseField(payload.data.totalEquityPaise),
      rules: ruleValues
    };
    const deterministic = deterministicOrderRejectionExplanation({
      symbol: order.symbol,
      side: order.side,
      quantity: databaseInteger(order.quantity, "order quantity"),
      rejection,
      metrics
    });
    const numericContext = numericOrderRejectionInput(rejection, metrics);
    const aiContext = {
      ...numericContext,
      rejection: {
        ...(numericContext.rejection as Record<string, unknown>),
        recordedReason: rejection.reason,
        orderSide: order.side,
        orderType: order.type,
        orderQuantity: databaseInteger(order.quantity, "order quantity")
      }
    };
    const generated = await explainWithOllama(environment, aiContext);
    response.json(AiOrderExplainResponseSchema.parse({
      source: generated === null ? "template" : "ollama",
      order: {
        id: order.id,
        symbol: order.symbol,
        side: order.side,
        type: order.type,
        quantity: databaseInteger(order.quantity, "order quantity"),
        limitPricePaise: order.limit_price === null ? null : databaseInteger(order.limit_price, "order limit price")
      },
      rejection: {
        rule: rejection.rule,
        reason: rejection.reason,
        orderNotionalPaise: rejection.orderNotionalPaise,
        totalEquityPaise: rejection.totalEquityPaise
      },
      ...(generated ?? deterministic),
      metrics,
      disclaimer: "Educational explanation based on recorded simulated-trading data. Not financial advice or a recommendation.",
      generatedAt: new Date().toISOString()
    }));
  });

  return router;
}
