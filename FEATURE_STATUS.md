# TradeWise Feature Status

Status as of 2026-12-11, from source inspection and the test runs recorded in `PROJECT_AUDIT.md`. Labels:

- **Working (tested)**: code present and covered by a test that passes.
- **Working (code-reviewed)**: code present and read, but not exercised by a passing test in this audit.
- **Incomplete**: partly implemented or a known gap.
- **Broken**: a verified failure.
- **Unverified**: not checked in this audit.

This table separates implementation status from current database proof. PostgreSQL checks recorded as historically passing predate some of migrations 014–017; see the consolidated audit in `PROJECT_AUDIT.md` before treating those checks as current-schema verification. No database was accessed for this consolidated review.

| Feature | Status | Evidence |
|---|---|---|
| Registration with 100,000,000 paise starting balance | Working (code-reviewed) | `server/src/routes/auth.ts` lines 89–92, 172; migration 002 default |
| Login and JWT issue | Working (code-reviewed) | `auth.ts` `createToken`, `authenticate.ts` |
| Google sign-in | Implemented; auth-only database flow tested with mocked provider verification; live Google consent blocked | Migration 018 is applied on `tradewise_test`. New-user registration, persisted handoff lifecycle, email conflict, JWT `/me`, and password login passed. No live provider flow was performed. |
| Logout | Working, but stateless | Token not revoked server-side |
| Protected routes (client) | Working (tested) | `RoleRoute.test.tsx`, `App.auth.test.tsx` pass |
| Role-based admin access | Working (tested) | `admin.test.ts` 403 cases pass |
| Admin instrument CSV import | Working (tested) | `admin.test.ts`; test corrected this session |
| Admin audit log endpoint | Working (code-reviewed) | `server/src/routes/admin.ts` line 318 |
| Market instruments and quotes | Working (tested in part) | `market.test.ts`, `quotes.test.ts` |
| Live quote ticker on landing page | Working (tested) | `App.landing.test.tsx` passes |
| Landing page static illustration | Working (tested) | `App.landing.test.tsx` passes |
| Candlestick charts in workspace | Working (tested in part) | `DashboardOverview.test.tsx` passes after mock fix |
| Order book / market depth view | Unverified | `GET /api/market/:symbol/depth` exists; client view not exercised |
| Place market or limit order | Working (tested) | `Markets.test.tsx` passes; smoke test places a real partially filled limit order |
| Idempotent order submission | Working (tested) | Concurrent identical requests produce one order; a different body with the same key gets 409 |
| Order cancellation | Working (tested, smoke) | `POST /api/v1/orders/:id/cancel` in a transaction |
| Order history and filters | Working (code-reviewed) | `GET /api/v1/orders`; `Orders.test.tsx` present |
| Order timeline and replay | Working (tested) | `GET /:id/timeline`, `/:id/replay`; replay panel kept in the order view |
| Order investigation (Phase B) | Implemented (unit, mocked route/client, historical smoke; current DB validation pending) | `GET /api/v1/orders/:id/investigation`: decision trail, fills, linked ledger entries, portfolio impact and event log. Owner or admin only. Migration 014 adds the order link; verify against the current migration chain before a final DB claim. |
| Admin order lookup | Working (tested) | Admin workspace "Investigate an order" panel; route and component tests. Not yet checked in the running app (needs an admin login) |
| Matching engine (price-time) | Implemented (unit and current-schema PostgreSQL integration tested) | `matching.integration.test.ts`: 6 tests passed on `tradewise_test`, including concurrency, persisted fills, portfolio verification and maker/taker event counts. |
| Partial fills and remaining quantity | Working (tested) | Unit tests plus DB test checking `filled_quantity` equals the sum of fills for every order |
| Order state transitions | Working (tested) | Engine uses shared `OrderStatusTransitions`; exhaustive transition test |
| Concurrent order placement | Implemented (current-schema PostgreSQL matching integration tested) | The six-test matching suite covers idempotency, reservation, oversell and crossing-order consistency. |
| Market-maker quote refresh | Working (tested, smoke) | Stale quotes (>5% from reference) cancelled with `QUOTE_REFRESH` event and ledger release |
| Pre-trade risk rules | Working (tested) | `pre-trade-risk.test.ts`; defaults 10,000,000 paise, 45% |
| Risk summary, alerts and preview | Working (tested) | `server/src/routes/risk.ts`; route and pre-trade unit tests pass |
| Risk Guardian report, rules and recommendations | Working (unit and route tested; DB integration pending) | `risk-guardian.ts`, `risk-guardian-data.ts`, `GET /api/v1/risk/guardian`; 11 skipped server tests include DB integration coverage |
| Advanced risk dashboard (Phase E2) | Working (frontend mock tested; DB integration pending) | `Risk.tsx` shows concentration, sector exposure, diversification, daily P&L, drawdown, recommendations and formulas; `Risk.test.tsx` covers explanations |
| Risk Guardian pre-trade enforcement | Working (unit tested; DB integration pending) | Position, daily-loss and drawdown limits are checked for buys in the order transaction; sells remain allowed |
| Risk Guardian alert deduplication and monitor | Working (code-reviewed; DB integration pending) | Partial unique index in migration 015; 60-second monitor in `risk-guardian-data.ts` |
| Portfolio holdings and P&L | Working (code-reviewed) | `v1-portfolio.ts`, `portfolio-calculations.test.ts` |
| Portfolio analytics (Phase E3) | Implemented (unit, mocked route and mocked frontend tested; database integration pending) | `GET /api/v1/portfolio/analytics`, `Analytics.tsx`; realized P&L uses fill-linked seller ledger entries. Definitions and legacy-history scope in `docs/portfolio-analytics.md` |
| Ledger view and CSV statement | Working (code-reviewed) | `v1-portfolio.ts` `/ledger`, `/portfolio/statement.csv` |
| Ledger replay verification | Working (tested) | `/portfolio/verify` returns a match for every trader after concurrent trading |
| Legacy wallets/trades compatibility | Active compatibility dependency; retirement not safe | Mounted legacy routes, seed and account code still use `wallets`/`trades`; see `docs/database-compatibility.md` |
| Order/ledger index coverage | Existing indexes mapped; execution-plan review pending | `docs/database-index-review.md`; no speculative indexes added. |
| Dashboard overview metrics | Working (tested) | `DashboardOverview.test.tsx` 5/5 after mock fix |
| Watchlists CRUD | Working (tested) | `watchlists.test.ts` |
| Watchlist price alerts (simulated, Phase E4) | Implemented (unit and mocked route/client tests; PostgreSQL lifecycle pending) | Migration 016 is applied on `tradewise_test`; trigger and notification lifecycle remain unverified there. |
| Daily performance | Not implemented | No dedicated daily-performance feature beyond analytics and risk summaries |
| Profile update and password change | Working (tested) | `profile.test.ts` |
| Avatar upload | Working (tested) | `avatar.test.ts`; file type and size limits in code |
| Virtual account reset with cooldown | Working (tested) | `profile.test.ts` mocks cooldown setting |
| League standings and score | Working (code-reviewed) | `league-snapshot.ts`; bot excluded; `league.test.ts` |
| Portfolio and rejection explanations (Phase E6) | Implemented (mocked route/service/frontend tests; PostgreSQL pending) | Existing portfolio metrics explainer retained; owner-scoped `POST /api/ai/order-explain` explains persisted risk rejection facts plus current metrics, with rate limiting, validated Ollama output, deterministic fallback and education-only disclaimer. See `docs/explainable-assistant.md` |
| Real-time quote WebSocket | Working (tested) | Browser Origin must match configured `CLIENT_ORIGIN`; JWT arrives in first frame; invalid/query-string tokens and unauthenticated subscriptions are rejected. Heartbeat, backpressure and unsubscribe cleanup are implemented. `trading-websocket.test.ts` covers auth, Origin, private fanout and cleanup. |
| Order and fill WebSocket events | Working (mocked server/client tested; PostgreSQL pending) | Owner-only fanout remains process-local. Client updates active account data from live messages; this is not an integrated order-placement-to-browser test. |
| Missed-event recovery on reconnect | Implemented (mocked recovery tests; PostgreSQL pending) | On subscription acknowledgement, React Query refreshes order, portfolio, risk and related snapshots. Recent order notifications reload from owner-scoped persisted `domain_events`; watchlist alerts reload from their persisted API. Not a general cursor/replay protocol. See `docs/ARCHITECTURE.md`. |
| Groww live prices | Unverified | Requires a real token; code requests Groww API with bearer token |
| Interactive trading terminal (Phase E5) | Implemented (mocked route and frontend tests; PostgreSQL validation pending) | Instrument detail shows an order estimate, depth, and recent persisted fill tape; authenticated `GET /api/market/:symbol/trades`; see `docs/trading-terminal.md` |
| Scheduled paper-trading challenges and challenge leaderboards (Phase E7) | Implemented (unit and mocked route/frontend tests; PostgreSQL lifecycle pending) | Migration 017 is applied on `tradewise_test`; enrollment, scoring and leaderboard accuracy remain unverified there. |
| Badges, prizes and external competitions | Not implemented | Outside the E7 challenge and leaderboard scope; no badge or prize model exists |
| Admin landing-page editor | Working (code-reviewed) | `admin.ts` site-content routes |
| Admin pause/resume market maker and ticker | Working (code-reviewed) | `admin.ts` controls |
| Smoke end-to-end flow | Historical DB test only; not rerun in final verification | Excluded because the suite changes existing ALFA price and starts a market-maker worker. |
| Responsive layouts and loading states | Source reviewed; visual verification pending | Workspace has a skip link, keyboard/Escape navigation cleanup, responsive breakpoints and reduced-motion rules; market tables scroll on narrow screens and charts resize with their container and expose an accessible label. No real-browser/device visual test was run. |
| Root ESLint | Failing on 18 existing hook errors | Current root lint reports four unused declarations and 14 `process` no-undef errors in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs`; targeted OAuth ESLint passes. |
| Phase F bundle split | Production build passes with Vite runner loader | Main JS is 456.40 kB minified (138.02 kB gzip); the chart code is deferred to separate chunks. |
| Security: JWT lifecycle | Incomplete | Access tokens expire after 12 hours; logout and password change do not revoke issued tokens. Admin routes recheck the current stored role, so a demoted admin's old claim loses admin access. Shared revocation/session invalidation remains a deployment blocker. |
| Security: production environment | Improved (unit tested; deployment unverified) | Startup requires explicit production database/JWT/object-storage/client-origin configuration, rejects known local values and HTTP origins, and avoids printing invalid environment values. Development seed script refuses production and demo credential autofill is development-only. Compose/Nginx have no TLS deployment profile. |
| Security: proxy-aware limiting | Partially implemented | `TRUST_PROXY_HOPS` is bounded and defaults to 0; Nginx forwards address/protocol headers. Production must set the real hop count, restrict direct API access and configure a shared limiter if multi-instance. |
| Security: admin audit logging | Incomplete | `/api/admin/audit` reads `domain_events`; admin role, settings, CSV and simulation changes are not written there. Add durable action events before treating the endpoint as a complete audit trail. |
| Security: uploads and logs | Working with limitations (unit tested) | Avatar and CSV uploads have size/count/type checks; avatars also require matching file signatures. Pino redacts authorization/password/token/provider-token fields. Full image decoding/scanning is not present. |
| Deployment: TLS/HSTS | Not deployment-verified | Helmet defaults are enabled, but bundled Nginx listens on HTTP port 80 only and no certificate/redirect/edge config exists. Verify HSTS from the selected HTTPS ingress before public use. |

### Matching event follow-up (2026-12-15)

Matching now records order-state transitions (`ORDER_FILLED` / `ORDER_PARTIALLY_FILLED`) separately from per-fill detail (`ORDER_FILL_DETAIL`). Pure event-planning, order-investigation and portfolio-replay tests cover the distinction and legacy replay compatibility. PostgreSQL-backed matching verification of this change remains pending; the earlier controlled test's data was preserved.

### Final verification (2026-12-15)

This section supersedes earlier statements above that migrations 014-018 were unverified or that current-schema matching verification was pending.

- Workspace tests: shared **2 passed**; server **202 passed, 11 skipped**; client **95 passed**. The all-tests run skipped smoke, matching and Risk Guardian database suites; matching ran separately below. No browser/device visual session was performed.
- PostgreSQL matching integration: **6 passed** on `127.0.0.1:5432/tradewise_test`, schema `public`. Migration history confirms migrations 014-018, including `018_google_oauth_handoffs`. Before/after table counts matched; no existing fixtures changed. The smoke and Risk Guardian integration suites remain unrun.
- OAuth auth-only PostgreSQL flow passed with mocked provider token verification, covering password login, new Google registration, JWT `/me`, existing-email conflict, persisted handoff expiry, single-use consumption and replay rejection. Real Google consent/provider verification remains blocked because this run had no interactive Google account/browser session.
- Typechecks passed for shared, server and client. Shared/server production builds passed; the client production build passed with `vite build -configLoader runner`, producing a 456.40 kB main JS chunk (138.02 kB gzip). The default Vite config loader is blocked by sandbox access to a parent directory.
- Targeted OAuth ESLint passed. Root ESLint reports 18 errors in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs`. A fresh `npm audit` request could not reach the npm registry; the latest recorded audit lists 16 vulnerable package entries (9 production, 7 development) and should be refreshed before deployment.
- Remaining DB work: C6 execution plans; Phase D persisted risk enforcement/alerts; E2/E3 reconciliation; E4 alert trigger/notification lifecycle; E5 recent-fill route; E6 persisted rejection ownership/events; E7 enrollment/scoring; and integrated browser-to-database WebSocket recovery. Responsive behavior was reviewed in source and component tests, not on a real device.
