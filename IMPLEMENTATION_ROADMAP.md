# TradeWise Implementation Roadmap

Prioritised by impact on correctness, security and demonstrability, and by effort. Each item names the evidence it addresses in `PROJECT_AUDIT.md`. Effort: S (under a day), M (a few days), L (over a week).

## Phase A: Restore a green baseline (do first)

| # | Item | Why | Effort | Files |
|---|---|---|---|---|
| A1 | Fix the `normalizePricePoints` mock in `DashboardOverview.test.tsx` by using `importOriginal` or adding the export to the mock | Five dashboard tests fail for a mock defect | S | `client/src/DashboardOverview.test.tsx` |
| A2 | Diagnose the `Markets.test.tsx` idempotent-order test failure and fix the test or the component, whichever is wrong | One failing test covering order placement UI | S–M | `client/src/Markets.test.tsx`, `client/src/Markets.tsx` |
| A3 | Review and explain the uncommitted 4-line deletion in `client/src/Admin.tsx`; commit or revert it on purpose | Unexplained working-tree change | S | `client/src/Admin.tsx` |
| A4 | Run the smoke test against a dedicated `tradewise_test` database and record the result | The only end-to-end path has not been exercised | S | `server/src/smoke.e2e.test.ts` |
| A5 | Commit the verified test fixes (admin import, landing alert scope) with clear messages | Preserve the working state | S | test files only |

Exit criterion: client tests, server tests, lint, typecheck and build all pass, and the smoke test passes against `tradewise_test`.

**Historical status (2026-12-10):** At that point server 96 plus smoke 1 passed, client 70/70, lint/typechecks/builds passed. Final verification on 2026-12-15 is recorded at the end of this roadmap and in `PROJECT_AUDIT.md`; it supersedes old migration and test availability notes.

## Phase B (delivered 2026-12-10): Order investigation and replay

Delivered as the user's Phase B, ahead of the security items below (now scheduled with Phase G).

- `GET /api/v1/orders/:id/investigation` built only from persisted orders, domain events, fills and ledger rows; stages with no recorded event are reported as "not recorded", never inferred.
- Risk and matching events now persist their decision inputs (order notional, equity, rule values, resting orders considered).
- Migration 014 (additive): `ledger_entries.order_id` links reserve/release rows to their order. Older rows fall back to same-transaction timestamps.
- Account reset now records an `ORDER_CANCELLED` event for each order it cancels (previously silent).
- Client: investigation view in the Orders modal; admin "Investigate an order" panel.
- Tests: service unit tests, route access tests (owner, admin, other user, unauthenticated), client tests, smoke test extended.

## Security and deployment hardening (was Phase B; to be done in Phase G)

| # | Item | Why | Effort | Files |
|---|---|---|---|---|
| B1 | Remove or replace the default `JWT_SECRET` in `docker-compose.yml`; fail startup if unset in production mode | Known default secret in repository | S | `docker-compose.yml`, `server/src/config` |
| B2 | Remove fixed demo/admin passwords from `server/src/db/seed.ts`; require explicit local seed credentials and document the setup without publishing passwords | Source still includes predictable demo/admin credentials even though README no longer prints their literal values | S | `README.md`, `server/src/db/seed.ts` |
| B3 | Add TLS termination and HTTP to HTTPS redirect at the proxy layer, with HSTS, as a documented deployment profile | No transport encryption in repo | M | `client/nginx.conf`, compose profile |
| B4 | Add token revocation: store a token version per user and increment on logout, or add a short-lived access token with refresh | Stolen 12-hour tokens cannot be revoked | M–L | `auth.ts`, `authenticate.ts`, migration |
| B5 | Audit every route for parameterised SQL and authorisation, and record the result | Only reviewed routes are confirmed | M | `server/src/routes/*.ts` |
| B6 | Confirm every admin action writes an audit record; add one where missing | Audit completeness unverified | S–M | `server/src/routes/admin.ts` |

## Phase C (delivered 2026-12-10): Matching engine hardening

| # | Item | Result |
|---|---|---|
| C1 | Price-time priority incl. ties, both sides, multi-level sweeps, partially filled makers keeping time priority | Done: unit tests in `order-book.test.ts` plus DB test |
| C2 | Remove `partially_filled/filled/cancelled → rejected` | Done: engine now uses the shared `OrderStatusTransitions`; exhaustive 6×6 transition test |
| C3 | Concurrency against a real database | Done: `server/src/matching.integration.test.ts` (idempotency race, cash over-reservation race, share oversell race, crossing-order conservation) |
| C4 | `portfolio/verify` against real ledger data | Done: verified for every trader in the integration suite after concurrent trading |
| C7 | Market maker left stale quotes after large price moves, blocking its own requoting | Done: quotes more than 5% from the reference price are cancelled (`QUOTE_REFRESH`) with events and release ledger rows |

Remaining from the original Phase C list:

| # | Item | Why | Effort | Files |
|---|---|---|---|---|
| C5 | Investigate legacy `wallets` and `trades` compatibility; remove only after callers and writes are retired | Done: both tables still have mounted route/seed/runtime dependencies; no safe removal migration is justified. See `docs/database-compatibility.md`. | M | `docs/database-compatibility.md` |
| C6 | Add indexes shown missing by representative `EXPLAIN (ANALYZE, BUFFERS)` plans | Pending: `tradewise_test` is now provisioned and migrations are applied, but no representative query plans have been collected. Do not add speculative indexes; migration 018 is used by Google OAuth, so any justified index migration would be 019. See `docs/database-index-review.md`. | M | new migration 019 only if justified by test-DB plans |

## Phase D (delivered 2026-12-10): Risk Guardian

- Pure risk calculations with documented formulas for concentration, sector exposure, diversification (HHI), position utilisation, buying power, daily loss and peak-to-trough drawdown.
- Asia/Kolkata trading-day boundaries; equity history begins at the prior day's last point, or the first point today, and is bounded by the evaluation time.
- Optional position, daily-loss and drawdown rules; buy-side enforcement is inside order placement, while sells remain available.
- Authenticated guardian report and rule endpoints, daily alert deduplication, and a periodic background monitor.
- Unit and route tests pass. The latest full server run passed 202 with 11 DB-related skips; the Risk Guardian PostgreSQL suite remains unrun. Matching was separately verified on `tradewise_test` (6 passed). The smoke suite was excluded because it changes ALFA and starts a market-maker worker.

## Real-time reliability backlog (phase assignment pending)

| # | Item | Why | Effort | Files |
|---|---|---|---|---|
| RT1 | On reconnect, fetch authoritative order and portfolio state over REST rather than relying on missed events | Done in client: subscription acknowledgement invalidates order/portfolio and related state queries; persisted recent order and watchlist-alert notifications reload from REST. WebSocket hook tests cover reconnect recovery invalidations. PostgreSQL behavior remains pending. | M | `client/src/hooks/useQuotesSocket.ts`, `server/src/routes/v1-orders.ts`, `WorkspaceLayout.tsx` |
| RT2 | Add an end-to-end test: order placed, WebSocket event received, UI updated | Partial: server WebSocket fanout and client UI/cache updates are tested separately with local sockets and mocks. A single integrated order-placement-to-browser test remains pending. | M | client and server test harness |
| RT3 | Document that the event bus and quote cache are process-local, and add a note on the multi-instance limit | Done: `docs/ARCHITECTURE.md` records process-local fanout and explicitly makes no multi-instance reliability claim. | S | `docs/ARCHITECTURE.md` |

## Phase E: Product features that differentiate the platform

Prioritised by feasibility. Only items that the current data model can support are listed first.

| # | Item | Why | Effort | Files |
|---|---|---|---|---|
| E1 | Order investigation view: show timeline, validations, risk outcome, fills and ledger effects for a completed order | Uses existing persisted events and replay | M | `client/src/Orders.tsx`, `v1-orders.ts` timeline |
| E2 | Advanced risk dashboard with concentration, sector exposure and drawdown explained in plain language | Done in the current tree: guardian dashboard provides account exposure, drawdown, recommendations and formulas; covered by `Risk.test.tsx`. DB-backed validation remains pending. | M | `Risk.tsx`, `pre-trade-risk.ts` |
| E3 | Analytics: realised and unrealised P&L, win rate, best and worst trades, with formulas documented | Done: account-scoped API and workspace page use fill-linked ledger P&L and current persisted positions; definitions in `docs/portfolio-analytics.md`; unit, route-mock and frontend-mock tests. No DB integration claim. | M–L | `v1-portfolio.ts`, `portfolio-analytics.ts`, `Analytics.tsx` |
| E4 | Watchlist price alerts (simulated) | Implemented: one-shot above/below rules, atomic feed evaluation, private WebSocket notification and management UI. Migration 016 is applied on `tradewise_test`; PostgreSQL alert lifecycle validation remains pending. See `docs/watchlist-price-alerts.md`. | M | `016_watchlist_price_alerts.ts`, `watchlists.ts`, `WatchlistAlerts.tsx` |
| E5 | Trading terminal: order preview and recent trades panel | Implemented: detailed buy/sell estimates, authenticated recent fills API, and refreshable trade tape. PostgreSQL-backed route validation remains pending; see `docs/trading-terminal.md`. | L | `Markets.tsx`, `market.ts` |
| E6 | Explainable assistant for rejections and metrics, with a clear educational disclaimer | Implemented: owner-scoped explanations use persisted risk rejection events and account metrics, with validated Ollama output or deterministic fallback; rejected orders expose the explanation in the Orders view. PostgreSQL and live model verification remain pending; see `docs/explainable-assistant.md`. | M | `ai.ts`, `portfolio-insight.ts`, `Orders.tsx` |
| E7 | Challenges and leaderboards | Implemented: scheduled challenges, server-scored equity snapshots, risk-adjusted standings and management UI. Migration 017 is applied on `tradewise_test`; PostgreSQL enrollment/scoring/leaderboard validation remains pending. See `docs/trading-challenges.md`. | L | `017_trading_challenges.ts`, `league.ts`, `challenge-snapshot.ts`, `League.tsx` |

E1 was delivered in Phase B (including the admin investigation panel and replay data). It should be treated as complete; the remaining Phase E scope is E2–E7.

## Phase F: UI and performance

| # | Item | Why | Effort | Files |
|---|---|---|---|---|
| F1 | Route-level code splitting to address the production chunk-size warning | Implemented and measured: the main JS chunk is 455.28 kB minified (137.68 kB gzip), down from the recorded 650.08 kB; `lightweight-charts` is deferred into a 172.00 kB chunk. | S | `WorkspaceLayout.tsx`, `Markets.tsx`, `MarketChart.tsx` |
| F2 | Responsive and accessibility check of the workspace and landing pages | Source review completed for chart resizing, table scroll wrappers, keyboard navigation/skip link and chart labeling. Browser/device visual verification remains pending. | M | client components |
| F3 | Measure API latency for order placement and portfolio queries under a small load | No performance numbers exist | M | benchmark script (new) |

## Items not planned

- Replacing PostgreSQL, adding Redis or MongoDB: no requirement shown in the code that these would solve.
- Exchange-grade matching or real-money functionality: outside the project's stated scope (paper trading only).

## Consolidated completion roadmap (2026-12-11)

This is validation and hardening work for the existing A–E scope, not a new product phase. Priorities are ordered by the evidence needed for a trustworthy final demonstration. No PostgreSQL work may target the development database.

| Priority | Work | Completion evidence |
|---|---|---|
| P0 | Preserve and verify the existing dedicated test DB | Complete: read-only identity confirmed `127.0.0.1:5432/tradewise_test`; migration history through 018 is present. Do not recreate, reseed or reapply migrations. |
| P0 | Current matching/concurrency regression | Complete: `matching.integration.test.ts` passed 6 tests; before/after table counts matched. The smoke suite remains intentionally unrun because it mutates ALFA and starts a market-maker worker. |
| P0 | Validate Phase D / E2 persistence and enforcement (015). | Real account/position/history calculations, optional rules, buy enforcement while sells remain possible, daily alert dedupe and monitor behavior. |
| P1 | Validate E3 analytics and E5 recent-fill queries against current persisted rows. | API aggregates reconcile to fills/ledger/positions; legacy-history exclusion is documented; recent fills are correctly ordered/paginated and account-private. |
| P1 | Validate E4 alert lifecycle and migration 016. | Duplicate constraint/creation race, owner scope, feed crossing, single persisted trigger, private notification, and reload/reconnect state are verified. |
| P1 | Validate E6 persisted rejection explanation. | Owner-only access, persisted risk event facts and rejected-status behavior pass. Separately verify configured Ollama availability; mocked model tests do not prove a live model works. |
| P1 | Validate E7 challenge lifecycle and migration 017. | Enrollment races/close time, exact paise constraints, account cash and marked position equity without double-counting reserved cash, reset disqualification, sampled scoring, exclusion rules, completion and leaderboard ordering pass. |
| P2 | Complete C6 with evidence-driven plans and migration 019 only where needed. | `EXPLAIN (ANALYZE, BUFFERS)` for representative route/worker query patterns; compare before/after plans and record index write costs. |
| P2 | Resolve root lint errors in the local modernization hook without weakening lint. | Current `npm run lint` reports 18 errors in `guardModernizeDelegation.mjs`; targeted OAuth ESLint passed. |
| P2 | Finish B5/B6 security review, WebSocket recovery (RT1/RT2), responsive/accessibility review and measured API latency check. | Configured-origin and first-frame WebSocket authentication plus mocked reconnect recovery are implemented. Still pending: full route/admin audit, integrated order-to-browser E2E, browser/mobile visual checklist and database-backed latency baseline. |
| P3 | Resolve deployment hardening items B1–B4 before shared/public deployment. | Production config now rejects missing/default credentials and non-HTTPS browser origins; production seeding is blocked; current admin role is checked; proxy-hop support and forwarded headers exist; WebSocket first-frame authentication and Origin checks are tested. Still pending: revoke the exposed provider token, configure/verify TLS at the real ingress, configure exact trusted proxy hops and private API reachability, implement token revocation, add durable admin-action audit writes, and complete route-by-route authorization review. |

Detailed consolidated findings, historical versus current test evidence, outstanding database checks, lint error locations and security/performance risks are in `PROJECT_AUDIT.md`.

Matching-event follow-up (2026-12-15): state-transition events and per-fill detail events have distinct event types. Unit regressions and the PostgreSQL matching suite passed, with one intended maker/taker event of each type and unchanged before/after database counts.

## Final submission freeze (2026-12-15)

No additional product work is planned before submission. Migration 018 is applied on the dedicated test DB; real Google consent remains unverified, and OAuth database checks used mocked provider verification. Current tests: shared 2 passed, server 202 passed/11 skipped, client 95 passed; matching PostgreSQL regression 6 passed. Typechecks passed; production builds passed with the Vite runner-loader workaround. Root lint still has 18 errors. The latest npm audit request could not reach the registry; the last available audit recorded 16 vulnerable dependency entries. Remaining validation is listed in `PROJECT_AUDIT.md` and `FEATURE_STATUS.md`.
