# TradeWise Project Audit

Audit date: 2026-12-10. Scope: the repository at `C:\Users\TARAN\Desktop\StockEx` as it stands, including uncommitted changes. This document records what was checked, what was observed, and what is still unverified. No application source was changed to produce it.

## 1. Method and evidence

- Repository layout, package manifests, migrations, route mounts (`server/src/app.ts`), client routes (`client/src/WorkspaceLayout.tsx`, `client/src/App.tsx`), and the Nginx proxy (`client/nginx.conf`) were read directly.
- Checks run in this audit:
  - Server typecheck: **pass**.
  - Client typecheck: **pass**.
  - Root lint (`eslint .`): **pass**.
  - Client production build: **pass** (with a chunk-size warning).
  - Server test suite (earlier run this session): 96 pass, 1 skipped (the smoke suite, which needs `tradewise_test`).
  - Client test suite: **6 of 70 fail** (see section 3). Fixed in Phase A: now 70/70.
  - Smoke end-to-end test against `tradewise_test`: **pass** (Phase A, after seeding the test database and correcting the test to read the `{ order, fills }` response envelope).
- Working tree at the time of audit: modified `client/src/Admin.tsx` (4 lines deleted, not yet investigated), `client/src/App.landing.test.tsx`, `client/src/LandingPage.tsx`, `server/src/routes/admin.test.ts`. Untracked: `.claude/`, `CLAUDE.md`, `PROJECT_CONTEXT.md`, `graphify-out/`.

Earlier documentation (`PROJECT_CONTEXT.md`) is treated as a claim to check, not as evidence.

## 2. Architecture as found

- **Monorepo** with npm workspaces: `shared` (Zod contracts), `server` (Express 5, TypeScript), `client` (React 19, Vite 7, Tailwind 4, TanStack Query, React Router 7).
- **API** mounted under `/api/v1` for current routes (auth, users, orders, portfolio, risk) and `/api/market`, `/api/quotes`, `/api/watchlists`, `/api/league`, `/api/ai`, `/api/admin` (`server/src/app.ts`, lines 189–207).
- **Legacy routes** still mounted: `/api/orders`, `/api/portfolio`, `/api/trades` (via `routes/orders.ts` and `routes/portfolio.ts`), and a second mount of the auth router at `/api/auth`. The active client calls `/api/v1` paths, and the legacy `Dashboard.tsx` is not imported by any routed page.
- **Database**: PostgreSQL 16. Thirteen migrations. Money as `numeric(20,0)` paise. Current tables include `accounts`, `instruments`, `orders`, `fills`, `positions`, `ledger_entries`, `domain_events`, `idempotency_records`, `risk_rules`, `risk_alerts`, `watchlists`, `league_*`, `system_settings`. Legacy tables `wallets`, `trades` and legacy `positions` columns are kept and synced by triggers (migration 002).
- **Order placement** (`server/src/routes/v1-orders.ts`): transaction; per-symbol advisory lock; account row `FOR UPDATE`; idempotency check on `(account_id, key)` with body hash comparison; risk evaluation; sell-share check; in-memory match via `OrderBook`; fills, ledger and domain events written; idempotency record stored; events emitted after commit.
- **Real-time**: separate feed process (`server/src/feed/index.ts`, port 4000) with synthetic or Groww quotes; trading WebSocket at `/ws` (proxied by Nginx); in-process event bus and quote cache.
- **Deployment**: Docker Compose with Postgres, RustFS (S3-compatible), feed, API and client (Nginx). Nginx listens on port 80 only.

## 3. Verified defects and failures

### 3.1 Client test failures (6 of 70)

1. **DashboardOverview.test.tsx (5 tests)** – the test mocks `./LivePriceChart` with only `LivePriceChart`. `DashboardOverview.tsx` imports `normalizePricePoints` from the same module (line 18), so every test that renders the dashboard fails with `No "normalizePricePoints" export is defined on the "./LivePriceChart" mock`. **Classification: test-mock defect.** The dashboard code is not shown to be wrong by this result, but its behaviour under these tests is unverified until the mock is corrected.
2. **Markets.test.tsx (1 test)** – "submits idempotent limit orders and supports B/S shortcuts without intercepting form input". The failure detail was not captured in this audit. **Classification: unverified.**

### 3.2 Landing page and build state (resolved this session)

- The committed `client/src/LandingPage.tsx` referenced `PricePoint`, `LivePriceChart`, `EmptyChartState` and `chartState` without defining or rendering them, so the client **build and typecheck were failing** at the start of this audit. This is now fixed by removing the unused code and restoring the static illustration. Build and typecheck pass.
- `App.landing.test.tsx`: the feed-error test now scopes its assertion to the ticker's region. All 10 landing tests pass.

### 3.3 Uncommitted change not yet explained

- `client/src/Admin.tsx`: 4 lines deleted in the working tree. Not made in this session and not investigated. **Classification: unverified; must be reviewed before any commit.**

### 3.4 Server test state

- 96 of 97 server tests pass; the one skipped test is the smoke suite. The previously failing admin import test is fixed in `server/src/routes/admin.test.ts` (expects the seven inserted values). The server test file change is uncommitted.

## 4. Security review (static, from source)

| Control | Finding | Severity |
|---|---|---|
| Token lifetime | Access token valid 12 hours (`auth.ts` line 32); logout is stateless, so tokens cannot be revoked | High |
| Transport | No TLS in the repository; Nginx listens on port 80 only | High (before any shared deployment) |
| Development credentials | Seeded admin and demo passwords are documented in README; `JWT_SECRET` default in `docker-compose.yml` | High if deployed as is |
| Encryption at rest | Not configured | Medium |
| Rate limiting | 120 requests/minute per process (`app.ts` lines 78–83); not shared across instances | Medium |
| Input validation | Zod schemas, `xss` sanitisation, 32 KB JSON body limit | Implemented |
| Password hashing | bcrypt cost 12 | Implemented |
| Log redaction | `Authorization`, `password`, `password_hash` redacted (`logger.ts`) | Implemented |
| CORS | Allowlist via `CLIENT_ORIGIN` | Implemented |
| SQL | Parameterised queries in the sections read | Implemented in reviewed routes; **not exhaustively verified across all routes** |
| File upload | Avatar limit 2 MB; JPEG/PNG/WebP | Implemented; content validation not verified in this audit |
| Admin authorisation | Role checks and a 403 test on admin endpoints | Implemented and tested |

## 5. Data integrity and correctness

- **Concurrency**: order placement serialises per symbol and per account. Exercised against PostgreSQL in Phase C (concurrent idempotent retries, cash and share over-commit races, crossing orders); not load-tested for throughput.
- **Idempotency**: enforced in code and by a unique constraint; 8 concurrent identical requests produce one order (Phase C test).
- **Ledger replay**: `GET /api/v1/portfolio/verify` returns `match: true` for every trader after concurrent trading (Phase C test).
- **Order state machine**: fixed in Phase C; the engine now uses the shared `OrderStatusTransitions`, so filled, cancelled and rejected are terminal.
- **Matching tie-breaking**: verified in Phase C: best price, then arrival sequence; restored orders keep restore order.
- **Legacy writes**: triggers keep `wallets`, legacy `positions` and `accounts` in step; the long-term plan for legacy tables is not documented.

## 6. Performance

- No benchmark, load test or latency measurement exists. No performance figure is claimed.
- Known structural limits: all order processing serialises on database row and advisory locks; the event bus and quote cache are per process; the league snapshot and market maker run in the API process.
- Client bundle: the production build succeeds with a chunk-size warning. Bundle size was not measured against a target.

## 7. Operations

- No backup or restore configuration. The Postgres named volume is the only copy of data.
- No replica. No metrics or alerting. Health endpoints exist (`/api/v1/health`, `/api/health/database`).
- CI (`.github/workflows/ci.yml`) runs lint, tests, build, seed and smoke on push. The current commit's CI status has not been observed.

## 7a. Phase B changes (2026-12-10)

- New endpoint `GET /api/v1/orders/:id/investigation` with owner-or-admin access (404 for other users, so order IDs are not confirmed to exist).
- Found and fixed: account reset cancelled open orders without writing a domain event, so their history ended without an explanation. It now records `ORDER_CANCELLED` with reason `ACCOUNT_RESET`.
- Found: reserve/release ledger rows had no link to their order. Added nullable `ledger_entries.order_id` (migration 014, additive) and populated it in all writers.
- Known limit: rows written before migration 014 are linked by matching transaction timestamps, which is accurate for rows from the same transaction but is a heuristic.

## 7b. Phase C changes (2026-12-10)

- Fixed: the engine's state machine allowed `partially_filled`, `filled` and `cancelled` orders to become `rejected`, contradicting the shared contract. It now reuses `OrderStatusTransitions`.
- Fixed: `OrderBook.restore` accepted a `partially_filled` order with zero fills.
- Found and fixed: the market maker never withdrew its own quotes, so after a large reference-price move it kept stale quotes forever and could not requote near the market. Quotes more than 5% away are now cancelled with reason `QUOTE_REFRESH`, an `ORDER_CANCELLED` event and a `release` ledger row.
- Test-only: the smoke test now waits for the bot's quote at the expected price and fails fast if a user bid would lock the market. `npm run test:smoke` runs the smoke and engine integration suites one file at a time.
- Known limits: integration tests create traders directly in the database (to avoid the registration rate limit); each run leaves no data except orphaned `ZT…` instruments from runs that crashed before cleanup (three remain in `tradewise_test`).

## 8. Items still unverified

1. ~~Smoke test~~ (passes, Phase A).
2. ~~`Markets.test.tsx` failure~~ (fixture/response-shape mismatch, fixed).
3. ~~`client/src/Admin.tsx` deletion~~ (conflict-marker removal, committed in a59230f).
4. Full set of parameterised SQL across all routes.
5. Whether every admin action writes an audit record.
6. Behaviour of the Groww mode with a real token (not available in this environment).
7. ~~Correctness of `portfolio/verify` against real ledger data~~ (verified in Phase C integration tests).

## 7c. Phase D — Risk Guardian (2026-12-10)

- Existing working-tree implementation inspected: pure calculations in `risk-guardian.ts`; database loading, alert insertion and monitor in `risk-guardian-data.ts`; migration 015 adds optional limits and a daily deduplication index; authenticated endpoints and pre-trade enforcement are wired into the existing risk and order routes. Formula and endpoint documentation is in `docs/risk-guardian.md`.
- The existing unit and route tests cover calculations, thresholds, trading-day behavior, rule updates, authorization and enforcement. No implementation changes were needed during this handover review.
- Configuration check: `SMOKE_DATABASE_URL` is absent from both the process environment and repository `.env`. No URL or credential was printed. The three DB-backed suites (smoke, matching integration and Risk Guardian integration) were therefore skipped by the server test runner; they were not pointed at the development database. No migrations or database writes were run.
- Verification actually run: server tests **148 passed, 11 skipped** (26 files passed, 3 skipped); client tests **75 passed**; workspace typecheck **passed**; production build **passed**. Build emits the existing >500 kB client chunk warning and dependency directive warnings.
- Root lint **failed** on 18 errors in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs` (unused declarations and missing `process` global). That file is outside the Phase D changes and was left untouched.
- The initial client test/build attempts were blocked by sandbox access to Vite/esbuild's parent-directory resolution; the client suite and complete build were rerun with approved elevated execution and passed.
- `graphify update .` completed; it reported no changed files in its scanned graph and warned that 77 unsupported files are not represented. No browser preview listener was found on ports 5173 or 4173. Process enumeration was denied by the environment, so a preview process on another port could not be checked conclusively.

## 9. Current handover status

- Phase D logic and non-database checks are complete. PostgreSQL validation remains blocked solely by missing `SMOKE_DATABASE_URL`; configure it to the localhost `tradewise_test` database before running the three DB-backed suites.
- The roadmap keeps C5/C6 as outstanding Phase C work. Phase E is the existing product-feature list E1–E7; E1 was already delivered in Phase B, leaving E2–E7. Real-time reliability tasks are retained as an unassigned backlog, rather than silently redefining Phase E.
- This handover did not edit application source or discard existing changes. It updates status documentation only.

## 10. Phase C5/C6 database review

- C5 reference tracing confirms `wallets` is still written by registration, seed, account reset and legacy order/account handlers, read by legacy wallet/portfolio handlers, and synchronized to `accounts` by the migration 002 trigger. `trades` is still written by the mounted legacy order route and read by `/api/trades`; the current UI's unrouted legacy Dashboard calls that endpoint. Historical migration 002 copied old trade rows to `fills`, but ongoing writes are not automatically mirrored there. Removing either table or disabling compatibility writes would break supported handlers and risk data divergence. No such changes were made; dependencies and the removal gate are recorded in `docs/database-compatibility.md`.
- C6 source review mapped the order, fill, event, position and ledger predicates to indexes/constraints already present in migrations 001, 002 and 014. `docs/database-index-review.md` records the mapping. The native PostgreSQL 18 service is running on port 5432 with `scram-sha-256`; Docker/port 5433 are unavailable. `SMOKE_DATABASE_URL` is absent. CI's `postgres:postgres` credentials fail against the native service (`28P01`), while the configured local `tradewise` role authenticates to the maintenance database but lacks `CREATEDB`; a read-only catalog check confirms `tradewise_test` is absent. The development database was not connected to. No execution plans, migrations or rollback tests were run, and no speculative indexes were added.
- Safe restoration requires an approved administrator to provision a separate `tradewise_test` database and a least-privilege test role, then supply its URL as process-level `SMOKE_DATABASE_URL`. No passwords were reset and no database was created.
- C5 investigation is complete without destructive changes. C6 is pending working credentials for the dedicated local test database so representative plans and a new migration, if justified by those plans, can be validated.

## 11. Phase E2/E3 feature batch

- E2 was already present in the current working tree: the Risk page renders concentration, sector exposure, diversification, daily P&L, drawdown, recommendations and formulas. `Risk.test.tsx` exercises its explanatory content. It is recorded complete, with PostgreSQL integration validation still pending.
- E3 adds `GET /api/v1/portfolio/analytics`, using authenticated account data, current positions/prices and fill-linked seller realized-P&L ledger rows. The workspace Analytics page presents realized/unrealized/combined P&L, closed-fill win rate and best/worst fills. Exact definitions and the limitation for legacy trades without canonical ledger rows are documented in `docs/portfolio-analytics.md`.
- E3 verification uses pure service tests, mocked route queries and frontend fixtures; no PostgreSQL test database was available, so no DB-backed result is claimed.

## 12. Phase E4 simulated watchlist price alerts

- Added a one-shot alert model scoped to watchlist items, inclusive above/below conditions, an authenticated management API, and a UI for create/list/enable/disable/delete with loading, empty, validation and error states.
- The existing price ticker evaluates quotes from its simulated market feed. It uses one conditional PostgreSQL update to record trigger time/price and disable the alert; only updated rows emit a user-scoped `watchlist.alert.triggered` message on the private alerts channel. REST reload on reconnect recovers persisted state.
- Migration 016 is authored and uses `NUMERIC(20,0)` paise, a composite watchlist-item FK, trigger-state constraint, threshold/management indexes and partial uniqueness for active duplicates. It was not executed; no PostgreSQL integration or migration/rollback verification is claimed. DB validation is pending `tradewise_test` provisioning.
- Unit and mocked integration coverage has been added for threshold selection and ticker event emission; route tests cover ownership, validation, listing, disabling/deleting and terminal trigger status; WebSocket tests cover user-only alert delivery; client tests cover form validation, creation and loading/error behavior.
- Verification actually run for this batch: server suite **162 passed, 11 skipped** (28 files passed, 3 skipped); client suite **81 passed** (23 files). Skips are database dependent; no migrations, database suites or PostgreSQL connections were made.
- Shared, server and client typechecks passed. Targeted ESLint over the E4 source and test files passed. Root lint still fails on 18 existing errors in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs`, outside this feature.
- Production build passed. It reports existing dependency directive warnings and the client bundle warning for a 648 kB main chunk. The initial sandboxed client test/build attempts failed because Vite/esbuild could not read the workspace parent directory; both client tests and build passed when rerun with elevated filesystem access.

## 13. Phase E5 interactive trading terminal

- Extended the order ticket preview to show the selected price basis, quantity, estimated trade value, fee, buy debit or sell proceeds, and buying power or held shares. The preview stays informational; server-side order validation remains authoritative.
- Added authenticated `GET /api/market/:symbol/trades`, which validates symbol/limit and reads newest canonical `fills` joined to their incoming orders. It returns price, quantity, execution time and initiating side without exposing account/order identifiers. The Markets detail view refreshes this persisted tape and handles loading, empty and error states; a successful order invalidates its trade query.
- E5 requires no migration. The route is covered with mocked PostgreSQL results and authorization/input tests; PostgreSQL-backed behavior remains pending `tradewise_test` provisioning. No database connection or migration was run.
- Verification actually run: server suite **164 passed, 11 skipped** (28 files passed, 3 skipped); client suite **83 passed** (23 files). Shared, server and client typechecks passed. Targeted ESLint on E5 files passed. Root lint still reports the same 18 pre-existing issues in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs`.
- The full production build passed. It retains the existing dependency directive warnings and 648 kB main bundle warning. The client test/build tools require elevated filesystem access because sandboxed Vite/esbuild cannot read the workspace parent directory; the completed client test suite and build passed with that access.

## 14. Phase E6 explainable rejection and metrics assistant

- Existing portfolio metric explanations remain available with the existing authenticated AI route, Ollama integration and deterministic fallback. E6 adds a separate owner-only `POST /api/ai/order-explain` accepting only an order UUID; the API checks account ownership, requires rejected status and reads its persisted `RISK_CHECK_FAILED` event rather than accepting client-provided reasons or risk facts.
- The result separates recorded rejection rule/reason and risk-check values from the current account metrics snapshot, explains that the snapshots can differ, and includes an educational-only disclaimer. Ollama output is schema validated; when unavailable, a deterministic explanation and factual highlights are returned. Requests share the per-user model-generation rate limit.
- Rejected orders in the Orders detail view now offer an explanation action with loading, error and result states. No order is modified or recommended by this flow. E6 adds no migration.
- Mock verification actually run: server suite **168 passed, 11 skipped** (28 files passed, 3 skipped); client suite **85 passed** (23 files). The server tests cover payload validation, authentication, ownership, non-rejected/missing-risk rejection errors, deterministic fallback, mocked model output and pure metric/explanation calculations. No PostgreSQL was connected; database-backed verification remains pending `tradewise_test` provisioning. Ollama behavior was tested only with mocked responses; live model availability and response quality are not verified.
- Shared/server/client typechecks passed. Targeted ESLint on E6 TypeScript files passed. Root lint still fails on the 18 pre-existing `guardModernizeDelegation.mjs` errors. Production build passed with existing dependency warnings and the 649 kB main bundle warning. Vite/esbuild tests and build required elevated filesystem access due the workspace parent directory restriction.

## 15. Phase E7 challenges and leaderboards

- The general league leaderboard and periodic snapshot code predated E7. E7 adds administrator scheduling, authenticated regular-user join/leave, entry closure at start, challenge-specific standings, persisted account equity snapshots, score calculation, reset/zero-equity disqualification, and challenge management/empty/loading/error states in the existing League page.
- Scores use server-calculated paise equity (account cash balance plus current simulated-price value of positions; reserved cash is already included in the cash balance), return divided by the greater of maximum observed drawdown or 1%, with stable tie breakers. Users cannot submit ranking inputs. Creators/admins and the liquidity bot are excluded; one account entry per challenge is enforced by a unique database constraint.
- Migration 017 is authored, not run. No PostgreSQL connection, migration, or database-backed verification was performed. Migration up/down and the SQL worker/route behavior remain pending a provisioned `tradewise_test` database; the development database was not accessed. Sampling cadence and boundaries are documented in `docs/trading-challenges.md`.
- Verification actually run: server suite **175 passed, 11 skipped** (29 files passed, 3 skipped); client suite **88 passed** (23 files); shared/server/client typechecks **passed**; targeted ESLint on all E7 TypeScript source/test files **passed**; production build **passed**. The 11 skips are existing database-dependent test cases; no DB was connected. Build retains the dependency directive warnings and 650 kB main bundle warning. Root-wide lint was not run; lint was targeted as requested.
- Exact lifecycle, scoring formula, worker sampling and deployment limitations are documented in `docs/trading-challenges.md`; the API paths are listed in `server/openapi.yaml`.

## 16. Consolidated Phase A–E audit (2026-12-11)

This section is the current summary and supersedes older status statements above when they conflict. It is based on source, route mounts, UI routing, migrations, tests and recorded validation. This review did not connect to PostgreSQL, execute migrations, or alter application code. Previously reported test counts are historical runs, not a fresh rerun for this audit.

At review time, `SMOKE_DATABASE_URL` was absent from both the process environment and root `.env` (checked without reading or printing any value). The dedicated `tradewise_test` migration/integration run therefore remains unavailable; this audit did not attempt a connection.

### Implementation and evidence by phase

| Scope | Implementation found | Current evidence / qualification |
|---|---|---|
| A — foundation and order lifecycle | React workspace, Express API, shared Zod contracts, JWT auth, PostgreSQL ledger/account model, market feed, order placement/cancel, seeded simulation and smoke harness are present. | Unit and route tests exist; smoke and order lifecycle were historically run against `tradewise_test`. Must rerun against the current schema. Current root lint fails as detailed below, so the original all-green lint exit criterion is not currently met. |
| B / E1 — order investigation and replay | Owner/admin investigation API, six-stage timeline, persisted risk/matching events, fills, linked ledger rows, portfolio impact, Orders UI and admin lookup are connected. Migration 014 supplies `ledger_entries.order_id`. | Service, route and UI tests exist; historical smoke checked a partial fill and rejection. Current migration 014 and end-to-end result need revalidation on a clean current-schema test DB. |
| C1–C4, C7 — matching | Price/time order book, state transitions, partial fills, idempotency, locking, ledger checks and stale market-maker quote replacement are present. | Unit/property tests and PostgreSQL concurrency/consistency suites exist. Historical DB runs are recorded; rerun the suites on the schema including migrations 014–017. |
| C5 — legacy compatibility | `wallets`/`trades` remain referenced by seed, registration/reset and mounted legacy route code; migration 002 also keeps legacy state synchronized. | Investigation is complete. Removing tables or disabling writes is not justified. Keep this compatibility surface until callers are retired and data reconciliation is proven. |
| C6 — indexes | Query predicates and existing indexes are inventoried in `docs/database-index-review.md`. | No representative execution plans were collected. There is no evidence-based new index migration yet. C6 remains pending. |
| D / E2 — Risk Guardian | Risk calculations, Asia/Kolkata trading-day logic, optional limits, buy-side pre-trade enforcement, authenticated report/rules/alerts and periodic monitor are connected to the UI. Migration 015 adds limits and alert deduplication. | Pure and mocked route/UI tests exist. `risk-guardian.integration.test.ts` exists but database cases were skipped; persistence, transaction enforcement, monitor and deduplication need current-schema DB validation. |
| E3 — portfolio analytics | Account-scoped route and Analytics page calculate realized P&L from fill-linked seller ledger rows, unrealized P&L from holdings, and trade statistics. | Unit, mocked SQL route and client tests exist. No current-schema query or reconciliation check. Legacy trades without canonical fill/ledger links are explicitly outside those realized-P&L totals. |
| E4 — watchlist alerts | Migration 016, owner-scoped CRUD, duplicate-rule constraint, simulated-feed evaluator, conditional one-shot trigger, private alert event and management UI are present. | Unit and mocked route/service/WebSocket/client tests exist. Database atomicity, constraints, cleanup and trigger delivery have not been integration-tested. |
| E5 — trading terminal | Order estimate and authenticated recent canonical-fill tape are integrated in Markets. | Frontend and mocked route tests exist. The fills SQL and pagination need test-DB validation; no migration is introduced by E5. |
| E6 — explainable assistant | Existing portfolio-metric explanation and E6 owner-scoped rejected-order explanation are wired to Orders. The server reads persisted risk rejection facts; output is schema-checked, with deterministic fallback and an educational disclaimer. | Service, mocked route/client tests exist. Persistence and authorization need current-schema validation. Ollama tests are mocked; live provider availability/output quality remains unverified. |
| E7 — challenges | Migration 017, admin scheduling, user enrollment, server equity snapshots, reset/zero-equity disqualification, score/rank routes, worker startup and League UI are present. Equity is account cash plus marked positions; reserved cash is already included in account cash. | Score, mocked route and client tests exist. Scheduler SQL, transaction/race behavior, constraints and migration lifecycle have not been tested in PostgreSQL. Sampling is approximate (about one minute); short-lived changes can be missed. |

The last recorded full test runs are server **175 passed, 11 skipped** (29 files passed, 3 skipped) and client **88 passed** (23 files). Shared/server/client typechecks, E7-targeted ESLint and production build passed in the E7 run. The 11 server skips are database-dependent. Root-wide lint was rerun for this audit and fails with 18 errors; details follow. These records do not establish that the current migration chain is installed in a database.

### Duplicated, incomplete and disconnected behavior

- **Legacy/current API overlap:** `/api/auth` and `/api/v1/auth` mount the same auth router. Legacy `/api/orders` and `/api/portfolio` coexist with the active `/api/v1` order and portfolio APIs. `client/src/Dashboard.tsx` still calls legacy `/api/orders`, `/api/wallet`, `/api/portfolio` and `/api/trades`, but it is not imported by routed UI; `WorkspaceLayout` uses `DashboardOverview`. These legacy routes and tables are still runtime compatibility dependencies, so retire them only after a usage and data migration plan.
- **AI status duplication:** the previous `FEATURE_STATUS.md` listed E6 rejection/metrics explanations twice. The duplicate row was removed; the E6 row now covers the retained metric explanation plus rejected-order explanation.
- **Parallel league scoring:** global league snapshots (`league-snapshot.ts` / `league_rankings`) and challenge snapshots (`challenge-snapshot.ts` / challenge tables) intentionally cover all-time and fixed-window competitions, but duplicate related return/drawdown scoring logic. Keep their definitions and tie-breakers aligned; no common scoring abstraction is currently shared.
- **Unrouted legacy dashboard:** the component remains in the tree and consumes legacy APIs but is not navigable from `App`/`WorkspaceLayout`. It is not the active dashboard; it should not be presented as a current feature in a demonstration.
- **Event recovery:** the browser reconnects with backoff and resubscribes. On connect it refreshes watchlist alert state, but it does not fetch authoritative orders/portfolio or replay missed order/fill events. In-memory “recent” notifications are lost on reload/reconnect. RT1/RT2 remain open.
- **Scope outside E1–E7:** daily-performance page, badges/prizes, Groww-token verification, responsive/accessibility review, global event replay and multi-instance event delivery are not complete. Badges/prizes are not E7 requirements; do not count them as E7 defects.

### Database-dependent validations still pending

No database operation was performed in this audit. Before making a current-schema claim, provision and confirm the dedicated `tradewise_test` target and run the following there only. Start from a clean disposable test DB and apply the complete migration chain through 017; do not use the development DB.

| Priority | Validation | Scope and evidence to capture |
|---|---|---|
| P0 | Current migration chain and baseline smoke | Apply 001–017 on a clean `tradewise_test`; verify migration history/schema, seed, then run smoke and portfolio replay. Check 014 order links and ensure ledger/account/position invariants hold. |
| P0 | Matching integration | Run `matching.integration.test.ts`: idempotency race, cash reservation race, sell oversubscription race, crossing trades, state/fill conservation and portfolio verification against this current schema. |
| P0 | Phase D / E2 persistence and enforcement | Apply/test 015. Verify persisted optional limits, Asia/Kolkata day boundaries with actual history, buy rejection and sell availability, alert insertion once per day/subject, reset effects, and monitor restart behavior. |
| P1 | E3 analytics reconciliation | Compare API realized P&L to fill-linked seller ledger rows, unrealized P&L to current position marks, and win/best/worst trade aggregates. Record legacy-trade omission explicitly. |
| P1 | E4 migration 016 and alert lifecycle | Validate FK/check/partial unique indexes, owner isolation, concurrent duplicate creation, enable/disable/delete, feed threshold crossing, exactly-once trigger persistence under concurrent evaluation, and private user delivery/reconnect state. |
| P1 | E5 recent fills | Validate symbol/limit SQL against actual fills, ordering and boundary pagination; confirm no account/order identifiers leak. No migration. |
| P1 | E6 persisted rejection explanation | Validate owner vs other-user access, rejected status and `RISK_CHECK_FAILED` fact lookup on persisted orders, rate-limit path and fallback behavior. Live Ollama availability is a separate non-DB check. |
| P1 | E7 migration 017 and challenge lifecycle | Validate constraints/indexes and schedule bounds; concurrent join uniqueness and close-at-start; starting equity as account cash plus positions without double-counting reserved funds; reset disqualification; score/drawdown snapshots; creator/admin/bot exclusion; completion and deterministic pagination. Exercise worker restart and duplicate-worker contention. |
| P2 | C6 execution-plan review | Capture representative `EXPLAIN (ANALYZE, BUFFERS)` plans for actual order, fill, portfolio, ledger, event, risk alert, watchlist alert, challenge-list and leaderboard queries using test-sized and realistic data. Add only indexes supported by plans; if needed, use migration 018 (014–017 are already assigned). Compare plans and write/read cost. |
| P2 | Migration rollback implications | Review 014 down (drops order links) and 015 down (drops configured limits) as data-losing changes. Migrations 016/017 intentionally refuse rollback while alert/challenge rows exist. Test rollback only on disposable test fixtures and confirm refusal behavior; never treat `down` as safe on user data. |

Historical smoke and C3 runs are useful evidence for the code at those earlier points, but the current migration chain and the new D/E persistence were not validated by those older results.

### Security, reliability and performance findings

| Priority | Finding | Recommended safe follow-up |
|---|---|---|
| High before shared deployment | Compose runs the API as development and supplies a known default JWT secret; config rejects that exact value only when `NODE_ENV=production`. The seed script still contains fixed demo/admin passwords. | Require deployment secrets and production mode explicitly; remove/disable predictable seed credentials outside local test setup. Verify startup fails with missing/known secrets. |
| High before shared deployment | JWTs last 12 hours and logout only clears the client session; it does not revoke a stolen token. Role is carried in the signed token and can remain stale after a role change. | Add token-version/revocation or short-lived access plus refresh, and decide whether privileged roles need a DB recheck. Test logout, role changes and expiry. |
| High before public deployment | Nginx serves HTTP on port 80; no TLS termination/HSTS profile exists. Compose ports bind loopback for local use, which is not a production TLS solution. | Add a documented TLS proxy profile, HTTPS redirect and HSTS before exposing the service. |
| High | WebSocket bearer token is carried in the `/ws?token=...` URL, and upgrade handling does not validate `Origin`. Query tokens can enter proxy/access logs; any browser origin can attempt a socket connection if it obtains the token. | Move socket authentication out of the URL (e.g. authenticate the initial socket message or secure same-site session design), validate the configured origin, and test rejection paths. Never log tokens. |
| Medium | Express rate limiting is in-memory. `trust proxy` is not configured while production API traffic passes through Nginx; default IP identification can collapse callers behind the proxy into one bucket. | Configure only the known proxy hop/network and forwarded-IP policy; test spoofed forwarding headers and limits through the real proxy. Use a shared limiter if multi-instance deployment becomes a requirement. |
| Medium | CORS is allowlisted for the configured client origin, request bodies are bounded, validation/sanitization and parameterized SQL are used in reviewed routes, and server-side ownership checks protect private order/fill/alert events. However, an exhaustive route-by-route SQL/authorization review and complete admin audit-log review remain open. | Complete roadmap B5/B6 with a route matrix and negative authorization tests; do not infer full coverage from sampled routes. |
| Medium | WebSocket event delivery is process-local. Owner lookups query PostgreSQL for each order/fill event; there is no durable event replay, bounded-send/backpressure policy or multi-instance fanout. | Complete RT1–RT3: REST recovery on reconnect, end-to-end event test, document single-process limits; add scaling infrastructure only if deployment needs it. |
| Medium | Last production build reports a **650.08 kB** minified main JS chunk (199.20 kB gzip), above Vite's 500 kB warning. Route chunks exist, but `WorkspaceLayout.tsx` statically imports `DashboardOverview`, which imports `LivePriceChart`/`lightweight-charts`; Markets also imports charts. | Measure chunk composition, lazy-load the dashboard/chart boundary and verify route chunks; compare cold-load network and interaction. Avoid adding a bundle dependency before measuring. |
| Medium | No API latency benchmark/load result exists. Several periodic jobs run inside the API process, alongside matching and per-event owner lookups. | After DB integration, measure order/portfolio latency and worker query cost on seeded test data; retain the single-process operating limit in deployment docs. |
| Low / hygiene | Responsive/accessibility checks are not documented as completed. The legacy Dashboard is disconnected and the old/new route surfaces are easy to confuse. | Include keyboard/mobile review in final demo QA; label or remove disconnected paths only after compatibility decisions and approval. |

### Root lint failure and safe repair proposal

`npm run lint` was run in this audit and fails with 18 errors, all in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs`: 14 `no-undef` reports for Node's `process` at lines 444–479, plus unused `crypto` import (line 1), unused `serializedToolInput` helper (line 214), unused `toolInput` parameter (line 225), and unused `payload` parameter (line 426). No application source errors were reported.

Safe fix proposal (not applied): scope an ESLint override to this single `.mjs` hook and declare the Node `process` global read-only (or import `process` from `node:process`); remove the demonstrably unused `crypto` import and `serializedToolInput` helper after confirming no generated extension depends on it; remove or underscore the two unused parameters and use a scoped `argsIgnorePattern` only if the exported hook signature must remain. Add/run the hook's own behavior tests before accepting the lint change. Do not disable lint for the whole `.github` tree or suppress `no-undef` globally.

## 17. Consolidated completion gate

1. Provision and verify the isolated `tradewise_test` database target; apply the current migration chain 001–017 there and capture migration/rollback evidence.
2. Run smoke, matching and Risk Guardian database suites; reconcile ledger, positions, risk alerts and order-investigation links.
3. Validate E3–E7 persistence and access paths, with particular focus on 016 alert atomicity and 017 challenge scheduling/scoring. Record the live Ollama check separately from database evidence.
4. Complete C6 with query plans and an index migration only if measured evidence justifies one; that migration would follow 017.
5. Root lint, workspace typechecks, mocked WebSocket/order-history tests, full client tests and the production build have been rerun as recorded in section 18.
6. Complete the route/admin audit, integrated order-to-browser WebSocket test, mobile/accessibility pass and an order-to-event demonstration against the dedicated test DB.
7. Close deployment blockers (secret/seed handling, token revocation, TLS, proxy-aware rate limits) before any shared/public deployment. Keep commits and release decisions owner-controlled.

## 18. Engineering hardening update (2026-12-11)

This section supersedes the earlier root-lint, WebSocket and bundle observations above. It records this hardening batch only; unrelated pre-existing working-tree changes remain intact.

### Root lint

`npm run lint` now passes. The 18 reported local-hook errors were addressed narrowly: unused crypto/helper code and unused parameters were removed, and Node's `process` is imported explicitly. No lint rule was disabled or reconfigured. The hook file itself is ignored by `.github/modernize/.runtime/agent-hooks/.gitignore`, so those source edits are local working-tree state rather than a tracked deliverable.

### WebSocket authentication and recovery

- `/ws` rejects a query-string token and any `Origin` that does not exactly match the configured `CLIENT_ORIGIN` origin. A JWT must be sent in the first `authenticate` frame. Unauthenticated sockets cannot subscribe and are closed after five seconds; duplicate authentication is rejected.
- Authenticated clients may subscribe/unsubscribe to quotes, orders, portfolio and alerts. Close handling clears the auth timeout and subscriptions; slow clients are closed above a bounded send buffer. Heartbeat, owner-only event resolution and private fanout remain process-local.
- After subscription acknowledgement, the client invalidates REST-backed order, portfolio, performance, risk, alert and challenge queries. Recent order notifications use authenticated `GET /api/v1/orders/events/recent` over existing persisted `domain_events`; watchlist alerts use the existing persisted alert endpoint. This restores current snapshots and recent notification history after reconnect, but is not a cursor-based replay of every event.
- `docs/ARCHITECTURE.md` and the OpenAPI description document these behaviors and explicitly make no multi-instance reliability claim. There is no shared pub/sub or durable cross-instance fanout.
- Tests run with local WebSocket/HTTP servers and mocked query results cover valid/invalid first-frame auth, Origin/query-token rejection, unauthenticated subscribe rejection, owner-only event fanout, unsubscribe cleanup, reconnect invalidation and owner-scoped recent-event retrieval. They do not constitute a full order-placement-to-browser E2E or PostgreSQL verification.

### Phase F bundle and interface review

The prior production build's main JS chunk was 650.08 kB minified / 199.20 kB gzip. The current production build emits a 455.10 kB / 137.63 kB gzip main chunk, a 23.90 kB lazy dashboard chunk, a 1.25 kB lazy chart wrapper and the 172.00 kB / 55.71 kB gzip `lightweight-charts` chunk separately. The chart library is no longer part of the initial chunk; detail chart code loads on the detail route, and dashboard chart dependencies load with the dashboard. This is a 194.80 kB (30.0%) reduction in main minified JS versus the recorded baseline. Dependency directive/comment warnings remain during Vite bundling; there is no chunk-size warning for the 455.10 kB main chunk.

Static interface review found responsive breakpoints and table overflow handling in place, keyboard close behavior and a main-content skip link in the workspace, reduced-motion rules, and a responsive/resizable chart with an accessible label. No real-browser viewport or assistive-technology session was run. Derived market rows are already memoized; no additional React memoization was justified by the code inspected, and chart queries do not use a polling interval.

### Validation actually run

- Root lint: passed.
- Targeted ESLint on changed hook, WebSocket, route and chart files: passed.
- Server targeted mocked suites (`trading-websocket.test.ts`, `v1-order-history.test.ts`): **12 passed**.
- Full client suite: **88 passed** across 23 files.
- Shared, server and client TypeScript typechecks: passed.
- Production build: shared and server builds plus client TypeScript compilation passed. The regular Vite config bundler hit a sandbox access error while traversing `../../..`; rerunning Vite with its supported `--configLoader runner` completed successfully and produced the chunk measurements above.
- No PostgreSQL connection, migration, or database operation was performed. Database integration, migration up/down, proxy deployment and multi-instance behavior remain unverified. Server-wide DB integration suites were intentionally not run.

### Remaining hardening work

1. Complete RT2's integrated order-placement-to-browser test; current server and client tests exercise the ends separately using mocked persistence.
2. Perform visual/keyboard checks in real browsers at narrow and desktop viewports and with assistive technology.
3. After the dedicated `tradewise_test` database is provisioned, validate the recent-event query and the current migration chain, then run the pending smoke/matching/Risk Guardian suites. Continue to avoid the development database.
4. Complete the route/admin authorization audit and deployment security work already listed in the roadmap. Multi-instance fanout, cross-process notification replay and API latency baselines remain outside the verification achieved here.

## 19. Security and deployment-readiness audit (2026-12-11)

No database, migration, production credential, or production service was accessed for this review. Confirmed findings below come from the current source/configuration. Items labeled unverified need the eventual deployment topology or provider/operator evidence.

### Confirmed findings and changes in this batch

| Area | Confirmed finding | Change / status |
|---|---|---|
| JWT lifetime and logout | Access JWTs expire after 12 hours. Logout only returns 204; there is no token identifier, denylist or token-version check, so an issued token remains usable until expiry. Password changes also do not revoke tokens. | Remains a deployment/security blocker. Immediate revocation needs shared persistent state or a session design; no database schema or migration was introduced here. |
| Stale role | JWT role claims were trusted by admin routes until expiry. | Admin routes now query the current stored role before serving privileged operations. Demotion blocks the old admin token; promotion requires a new login. Tested with a mocked route. Other authenticated requests still rely on valid user identity/ownership checks and the signed role claim. |
| Example credential | A provider-token-shaped value was present in tracked `.env.example`; its provider validity was not checked. | Removed from the example and replaced with an empty value. Treat it as exposed and revoke/rotate it with the provider; source cleanup does not remove copies from Git history. No credential was used. |
| Development secrets and seed users | Compose and environment examples contain known local database/JWT/object-storage defaults. `seed.ts` contains fixed demo and admin credentials and upserts the admin role/password; the login page exposed a demo-credential autofill button in production builds. | `.env.example` files are labeled development-only. Production `loadEnvironment` now requires explicit database/JWT/object-storage/client-origin settings, rejects known local values, requires a 43-character JWT secret and 32-character object-storage secret, and requires a canonical HTTPS client origin. The seed script now refuses `NODE_ENV=production`; demo autofill is development-only; README documents the seeded accounts without exposing their passwords. Compose lets the API receive `NODE_ENV`/`CLIENT_ORIGIN` from configuration so production settings cannot be silently masked by hardcoded development values. |
| Startup validation and error text | Previous Zod startup errors included the full validation message. | Startup now reports invalid environment key names only, avoiding echoing a malformed credential value. Tests verify the value is not included. |
| Reverse proxy/rate limit | Express rate limits use `req.ip`; proxy trust was unset, so clients behind the bundled Nginx could share a limiter key. Forwarded headers were not set. The rate-limit store is in-memory per process. | Added bounded `TRUST_PROXY_HOPS` configuration (default 0), applied only when explicitly positive, and forwarded IP/protocol headers in the client Nginx API and WebSocket proxy locations. Deployment must set the exact trusted hop count and prevent untrusted direct access to the API; a shared rate-limit store remains unimplemented. |
| WebSocket | First-frame JWT auth and exact configured-Origin checking are implemented and covered by the earlier hardening tests. | No change in this audit. It remains single-process fanout; see `docs/ARCHITECTURE.md`. |
| API authorization | Route factories generally attach bearer authentication; admin routes require admin role and current stored role. User-owned order, portfolio, alert and profile routes include ownership/account scope in reviewed SQL. | Sampled tests and review are not an exhaustive route-by-route security proof. Complete the B5/B6 route matrix before public deployment. |
| Admin audit trail | `GET /api/admin/audit` is a read-only view over `domain_events`. No admin route writes audit events for role changes, settings, CSV imports or runtime-control changes. | Confirmed gap. Add explicit, durable admin-action events with a defined payload/retention policy and verify them on `tradewise_test` before relying on this endpoint as an administrative audit log. |
| File uploads | Avatar uploads are limited to one in-memory file up to 2 MB, MIME allowlisted and checked against JPEG/PNG/WebP signatures before storage. CSV uploads are one in-memory file up to 5 MB, MIME/extension checked and parsed against a strict schema. Object keys are user-scoped and random; download URLs are short-lived. | Added a mocked test for an image MIME/signature mismatch. No MIME type is treated as sufficient proof by itself. Full image decoding/malware scanning is not implemented; add only if the deployment threat model requires it. |
| Sensitive logs | Request completion logs omit headers and bodies; Pino already redacted authorization/password fields. | Expanded redaction for token, access/refresh token and provider-token keys; added a logger test. Error objects can still contain arbitrary third-party metadata, so continue to avoid logging request bodies or provider config objects. |
| TLS/HSTS | `helmet()` is enabled and supplies its default security headers. The delivered Nginx listens on HTTP port 80 only; Compose publishes local loopback ports and has no certificate/TLS termination or HTTPS redirect. | No safe certificate/edge configuration can be selected without a deployment domain and topology. TLS termination, HTTPS redirect and external HSTS verification remain required before public deployment. |

### Local configuration evidence (values withheld)

The ignored root `.env` is configured for development and contains the known development JWT and MinIO defaults; its database credentials are custom. No Groww token is configured there. The tracked example Groww token is now blank. Credential values were not printed or sent to a service. `.env` remains ignored by Git.

### Validation for this audit

- Mocked security/config/upload/app tests: **28 passed across 7 files**. They cover production environment rejection, safe configuration errors, proxy-hop validation/application, seed guard behavior, logger redaction, stale-admin demotion, existing role authorization, and avatar type/signature rejection.
- Sensitive-route authorization suites: **58 passed across 10 files** for authentication, admin, auth/profile/avatar, AI, league, order history, portfolio and watchlists. These route tests use mocked pools; they are not PostgreSQL proof.
- Root lint: passed. Shared/server/client typechecks: passed. Production client build: passed with `vite build --configLoader runner`; the build emits a 455.10 kB main JS chunk. Aggregate `npm run build` completes shared/server builds and client TS compilation, then Vite's default config bundler fails trying to traverse `../../..` outside the sandbox. The runner-loader production build succeeds.
- No PostgreSQL connection, migration, database mutation, production credential, or production service call was made.
- The Compose/Nginx deployment was not launched; forwarded-IP behavior, TLS termination, HSTS at the browser edge, secret provisioning and log retention are not deployment-verified.

### Deployment blockers before public/shared use

1. Configure TLS termination and HTTPS redirects at the chosen ingress; verify HSTS from an HTTPS client.
2. Provision strong unique JWT, database and object-storage credentials; revoke the exposed provider token; keep known demo/admin seed users out of production.
3. Decide and implement shared token revocation/session invalidation; the current 12-hour stateless tokens remain live after logout/password change until expiry.
4. Configure trusted proxy hops for the real topology, pass and validate forwarded addresses, ensure the API is reachable only through trusted proxies, and use a shared limiter if multiple API instances are run.
5. Add and test durable admin-action audit writes. The current `/api/admin/audit` endpoint alone is not a record of admin actions.
6. Finish the exhaustive route authorization review and validate all database-backed behavior against the dedicated test database. No live database evidence was collected here.

## 20. Matching event duplication follow-up (2026-12-15)

The controlled maker/taker lifecycle test found that a resting maker received two `ORDER_FILLED` domain events for one full fill: one emitted when its order state changed and another emitted with the fill ID, price and quantity. The taker received only the detailed form. This conflated state-transition and per-fill detail semantics.

The route now plans matching events centrally. Changed orders receive one state event (`ORDER_FILLED` or `ORDER_PARTIALLY_FILLED`); each fill participant receives one `ORDER_FILL_DETAIL` with the fill ID, counter-order ID, price and quantity. Replay still understands pre-change rows whose detailed payload used the old status event type. Unit regression tests cover maker/taker event counts, repeated partial fills and replay compatibility. A PostgreSQL-backed rerun is pending because this fix was made under an explicit no-database restriction; existing test records were not changed.

Validation on 2026-12-15: targeted matching/order-event/replay/investigation/route-history run **51 passed, 7 skipped** across 7 files (the smoke and matching PostgreSQL suites were skipped with `SMOKE_DATABASE_URL` removed). Root typecheck, server build and targeted ESLint passed. The client production build passed using `vite build --configLoader runner`; the aggregate `npm run build` compiled shared/server, but its default Vite config loader failed when the sandbox denied traversal of `../../..`. Root `npm run lint` still reports 18 existing errors in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs`; no hook or unrelated files were changed.


## 21. Final verification and submission readiness (2026-12-15)

This section is the latest verification record and supersedes earlier statements that migration 018 or current matching-event behavior were not database-verified. No application feature code changed during this final audit. Documentation was updated to separate verified, mocked, pending and blocked work.

### Verification actually performed

- **Database target:** Read-only identity checks confirmed `tradewise_test`, schema `public`, server address `127.0.0.1/32`, port 5432, exclusively through `SMOKE_DATABASE_URL`. Read-only migration-history inspection confirmed migrations 014-018, including `018_google_oauth_handoffs`, are applied. No migration, seed or development database access occurred.
- **Matching regression:** `matching.integration.test.ts` ran against the dedicated database: **6 passed**. It exercised crossing/non-crossing matching, partial fills, idempotency/concurrency, ledger/portfolio consistency and maker/taker event counts, including one state event plus intended fill-detail events. The generated instrument and test traders were removed by scoped suite cleanup. Table counts before and after were identical: users 5; instruments 15; wallets 5; accounts 5; orders 3; fills 1; trades 0; ledger entries 10; positions 16; risk rules 3; risk alerts 0; watchlists 0; watchlist alerts 0; domain events 17; Google handoffs 0; challenges 0; challenge entries 0; challenge snapshots 0; league snapshots 0; league rankings 0; candles 152460; idempotency records 3.
- **OAuth database checks:** An auth-only Express app mounted only the auth router, with no listener and no background workers. Against `tradewise_test`, password registration/login, JWT `/me`, new Google-account registration, persisted handoff, handoff expiry, one-time consumption/replay rejection, repeat-subject deduplication and existing-email/no-link conflict passed. Provider token exchange and verification were mocked. Exact test accounts and dependent rows were verified and cleaned up; counts matched before/after. **Real Google consent/callback was not performed** because no interactive Google account/browser session was available.
- **Workspace tests:** shared **2 passed**; server **202 passed, 11 skipped** (34 files passed; three database suites skipped in the aggregate run); client **95 passed**. The matching PostgreSQL suite was run separately. The smoke suite was intentionally excluded because it updates the existing `ALFA` price and starts the market maker; the Risk Guardian PostgreSQL suite also remains unrun.
- **TypeScript:** shared, server and client typechecks passed. Shared/server builds passed. Client production build passed with `vite build -configLoader runner`; output main bundle is **456.40 kB minified / 138.02 kB gzip**, and chart code is deferred to its own chunk. The default Vite/esbuild loader fails in this sandbox when it tries to read `../../..` outside the workspace.
- **Lint:** targeted OAuth ESLint passed. Root ESLint still fails with 18 errors in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs` (four unused declarations and 14 `process` no-undef reports). No hook changes were made in this audit.
- **Dependency audit:** the latest recorded successful npm audit lists 16 vulnerable package entries: 9 production and 7 development (details in `FINAL_SUBMISSION_CHECKLIST.md`). A new `npm audit` attempt could not reach `registry.npmjs.org`, so current advisory status is not revalidated. No dependency changed.

### Current security and functionality limits

- OAuth uses signed state, PKCE S256, nonce, Google library ID-token signature/audience validation, issuer/expiry/email verification checks, hashed five-minute handoffs and atomic single-use consumption. Account email conflicts are rejected without linking. Expired handoff rows are not automatically purged; add bounded cleanup before long-running production use. The live provider flow is unverified.
- Email/password JWTs last 12 hours. Logout and password changes do not revoke issued JWTs; immediate revocation needs shared session state. Current-role checks protect admin routes from stale admin claims.
- Rate limiting and WebSocket event fanout remain process-local. Reconnect refreshes REST snapshots and persisted notifications but does not provide general cursor replay or multi-instance delivery guarantees.
- `/api/admin/audit` reads domain events, but not every admin action is recorded. TLS/HSTS at a public ingress, trusted proxy-hop configuration, production secret provisioning, database backup/restore and operational monitoring remain deployment requirements.
- C6 still needs representative PostgreSQL plans. Remaining DB integration work: Phase D risk persistence/enforcement; E2/E3 analytics reconciliation; E4 alert trigger/notification lifecycle; E5 recent-fill endpoint; E6 persisted rejection ownership/events; E7 challenge enrollment/scoring; and integrated browser-to-database WebSocket recovery. These are not implied by the matching regression.
- Responsive layouts and loading/error/empty states have source and component-test coverage, but real-browser/device/keyboard walkthrough remains a manual presentation check. The full smoke workflow was not run because it changes pre-existing test data and starts workers.

### Ten-minute presentation sequence

1. **0:00-0:45:** Landing page and trader login; point out the paper-trading disclaimer.
2. **0:45-1:45:** Dashboard metrics, watchlist, orders and account state.
3. **1:45-2:45:** Market search, deferred chart, depth and recent simulated fills.
4. **2:45-4:00:** Place one small order only after checking the displayed book; explain fill or reservation.
5. **4:00-5:00:** Order investigation timeline, fill detail and ledger impact.
6. **5:00-6:00:** Portfolio and replay verification.
7. **6:00-6:45:** Analytics and empty-state behavior if history is sparse.
8. **6:45-7:30:** Risk preview and configured limits.
9. **7:30-8:15:** Rejection explanation and education-only disclaimer.
10. **8:15-10:00:** Prepared challenge leaderboard, admin controls, then close on dashboard. Use pre-created challenge data; do not improvise admin changes during the presentation.

### Safe presentation startup

The guarded PowerShell startup commands are in `DEMO_GUIDE.md` and `FINAL_SUBMISSION_CHECKLIST.md`. They target local `tradewise_test`, then start RustFS and the normal API/client/feed. **Normal API startup enables ticker, market-maker, risk and challenge workers that update the database.** The audit did not run those services; do not start them against records that must remain unchanged without explicit approval for simulator writes. There is no supported full-demo worker-free server mode. Do not run migrations or seeds.