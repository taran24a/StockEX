# Explainable simulated-trading assistant

The assistant has two owner-authenticated explanations. The dashboard's existing portfolio explainer summarizes account metrics. The Orders view now adds **Explain rejection** for rejected orders.

## Rejection explanation lifecycle

1. The client submits only the rejected order UUID to `POST /api/ai/order-explain`.
2. The API validates the UUID, scopes the order lookup to the signed-in user's account, and requires a persisted `RISK_CHECK_FAILED` domain event. It does not accept a client-supplied rejection reason or metrics.
3. The response combines the stored rule, reason, order facts and risk-check values with a separately calculated current portfolio snapshot. It clearly marks that snapshot as current, which may differ from the values at rejection time.
4. If configured Ollama is available, its output must match the strict explanation schema. Otherwise the route returns a deterministic explanation derived from the recorded facts. Both paths include an educational disclaimer. Requests are rate-limited per user.

No endpoint changes, retries or approves the rejected order. Neither path gives trading recommendations or financial advice. Model output is optional and validated for shape; the recorded rule and reason remain separately visible as source facts.

## Verification limits

The rejection route and metric calculations use mocked PostgreSQL fixtures in tests. The database route reads `orders`, `accounts`, `domain_events`, `positions`, `instruments`, `candles` and `ledger_entries`; PostgreSQL-backed validation remains pending provisioning of `tradewise_test`. E6 adds no migration. The model path is tested with mocked Ollama responses; production model availability and generated-content quality are not guaranteed. The deterministic template works when Ollama is unavailable.
