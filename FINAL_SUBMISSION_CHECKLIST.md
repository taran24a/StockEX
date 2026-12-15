# TradeWise final submission checklist

Updated: 2026-12-15

TradeWise / StockEx is a paper-trading simulator. Orders, balances and market activity are virtual. Use the dedicated local `tradewise_test` database for the presentation; never switch to the development database implicitly. Existing test records are intentionally preserved.

## Submission readiness

- [ ] Confirm Node.js 20.19+ and npm are installed.
- [ ] Confirm Docker is running for RustFS only. The demo uses the already provisioned local PostgreSQL test database; do not start or initialize another PostgreSQL service for it.
- [ ] Confirm the existing `tradewise_test` data is present and the API health endpoint reports that database before presenting.
- [ ] Have trader and administrator accounts ready. Keep passwords, email addresses, tokens and connection strings out of slides and screen captures.
- [ ] For a leaderboard walkthrough, schedule a challenge and enroll before it starts; challenge duration is at least one hour.
- [ ] For a populated equity chart, ensure at least two snapshots already exist.
- [ ] Live Google sign-in remains unverified. The local credentials and migration 018 are configured on `tradewise_test`, but provider consent/callback still needs an interactive Google account test.
- [ ] Do not run migrations, seeds, reset scripts or cleanup commands as part of demo startup.

## Feature completion and verification

| Phase / capability | Delivered scope | Verification status and caveats |
|---|---|---|
| A — Foundation | Landing/auth flows, PostgreSQL-backed application foundation, health checks, registration/login, core order lifecycle and test setup. | Core server/client tests, typechecks and builds were completed in the foundation phase. Later database changes mean old aggregate counts are historical, not a substitute for the specific current checks below. |
| B — Order investigation and replay (also E1) | Order decision timeline, fills, linked ledger entries, portfolio impact, replay and admin investigation. | Unit, mocked route/client and historical smoke coverage. Current schema/API details are represented in the database-backed matching validation below; not every investigation screen has been visually exercised in a real browser. |
| C — Matching engine | Price-time priority, partial fills, cancellation, idempotency, concurrency protections, ledger/portfolio consistency and event semantics. | Unit and mocked tests plus user-reported PostgreSQL persistence, maker/taker lifecycle and final matching regression. The latest regression was reported passed and checked fills, balances, positions, reservations, ledger reconciliation and `ORDER_FILLED` / `ORDER_FILL_DETAIL` event counts. Existing records were preserved. |
| C5 — Legacy wallets/trades | Compatibility investigation; old tables/routes are retained because seed, account and legacy API paths still reference them. | No table deletion or data cleanup performed. Retirement remains a separate compatibility decision. |
| C6 — Index review | Existing query/index inventory documented. | **Pending:** representative PostgreSQL execution plans and evidence-based migration review. Do not claim a new index is justified without plans. |
| D — Risk Guardian | Rules, formulas, thresholds, trading-day behavior, pre-trade enforcement, monitor and deduplicated alerts. | Unit and mocked route coverage exists. Dedicated current-schema PostgreSQL enforcement/persistence validation remains pending; prior skipped DB tests must not be represented as passing. |
| E2 — Advanced risk dashboard | Exposure, concentration, drawdown, daily P&L, recommendations and formula explanations. | Frontend/mock and service coverage. PostgreSQL reconciliation remains pending. |
| E3 — Analytics | Realized/unrealized P&L, win rate and best/worst closed fills with documented definitions. | Unit, mocked route and frontend tests. Reconciliation against the current PostgreSQL fills/ledger/positions remains pending. |
| E4 — Watchlist price alerts | Above/below thresholds, one-shot state, alert management and private notification path. | Unit and mocked route/client tests. Migration 016 and alert trigger/reconnect behavior need current-schema PostgreSQL validation before a database-backed claim. |
| E5 — Trading terminal | Order estimate, market depth and authenticated recent-fill tape. | Mocked route and frontend tests. Current PostgreSQL route verification remains pending. |
| E6 — Explainable assistant | Owner-scoped rejection explanation, validated model output, deterministic fallback and educational disclaimer. | Mocked service/route/frontend tests. PostgreSQL persistence and live Ollama behavior remain pending. |
| E7 — Challenges | Admin scheduling, enrollment window, server equity snapshots, eligibility, risk-adjusted standings and leaderboard UI. | Unit and mocked route/frontend tests. Migration 017 and current-schema enrollment/scoring verification remain pending. Snapshot cadence is about one minute. |
| WebSocket reliability | First-frame JWT authentication, Origin validation, private subscriptions, cleanup, reconnect invalidation and persisted notification recovery. | Local socket and mocked client tests. Fanout is process-local; no multi-instance guarantee or complete browser-to-PostgreSQL event test. |
| Phase F performance/accessibility | Lazy-loaded routes/charts, responsive tables/navigation, loading/error/empty states and accessible chart labels. | Production build measured the main JS chunk around 456 kB minified (138 kB gzip), with chart code deferred. Responsive source review is complete; real-device/browser visual verification remains manual. |
| Google OAuth | Authorization Code + OIDC, signed state cookie, nonce, PKCE, backend ID-token verification and hashed one-time handoff. | Auth-only database flow passed with mocked provider verification. Migration 018 is applied on `tradewise_test`. Real Google consent/provider verification remains untested. See the final verification update below. |

### Latest OAuth-focused validation

Recorded for the OAuth implementation on 2026-12-15:

- Server OAuth/config test selection: **15 passed** across 3 test files.
- Client auth form/callback test selection: **13 passed** across 2 test files.
- Workspace TypeScript typechecks: **passed**.
- Production build for shared, server and client workspaces: **passed**. Vite emitted existing dependency directive/comment warnings.
- Targeted ESLint on OAuth files: **passed**.
- Root lint at that implementation run: **18 existing errors** in `.github/modernize/.runtime/agent-hooks/guardModernizeDelegation.mjs`; those errors are outside the OAuth changes.
- These are focused OAuth checks, not a claim that every project test or all database suites were rerun in this validation.

Historical OAuth-only validation counts above are from the implementation run. The current final verification, including database access, is recorded in the section below and in `PROJECT_AUDIT.md`.

## PostgreSQL and migrations

- The dedicated local `tradewise_test` database was provisioned, migrations 001-018 are applied, and seed data was prepared in prior explicitly approved work. Migration history through 018 was confirmed read-only during final verification.
- Controlled order persistence and maker/taker lifecycle tests were reported passed against that test database. Test orders/fixtures were intentionally not cleaned up. Do not assume it is empty.
- Migration 018, `google_oauth_handoffs`, is applied on the dedicated `tradewise_test` database, confirmed by read-only migration-history inspection. Do not re-run it. Its rollback removes pending handoffs/table only; it does not remove Google identities or JWT sessions.
- Migration 018 has not been applied to production. Do not run it as part of presentation setup without separate authorization.
- Pending current-schema database checks include C6 query plans; Phase D risk persistence/enforcement; E2/E3 financial reconciliation; E4 alert lifecycle; E5 recent-fill route; E6 persisted rejection ownership; E7 enrollment/scoring; and full WebSocket recovery integration.
- Never point smoke/demo configuration at `tradewise` development data. Do not run migrations, seeds, resets or destructive cleanup for this presentation.

## Google OAuth setup

Google sign-in is optional. Local credentials are configured and migration 018 is applied on `tradewise_test`, but the live provider flow is not verified. In Google Cloud Console:

1. Create a **Web application** OAuth client.
2. Configure the consent screen and add test users if the app remains in testing mode.
3. Add the exact backend URL under **Authorized redirect URIs**. Local default: `http://localhost:3000/api/auth/google/callback`. Production must use the public HTTPS API callback.
4. Put `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REDIRECT_URI` in the backend environment only. Never put the client secret in client variables or screenshots.
5. Ensure migration 018 is applied in the database used by the server. It is already applied to local `tradewise_test`; do not rerun it there.

The server verifies signature, issuer, audience, expiration, nonce and boolean `email_verified`. Existing accounts with the same email are not automatically linked; use the original sign-in method. The app uses the existing 12-hour TradeWise JWT session after one-time handoff exchange.

## Final verification update - 2026-12-15

- Live Google consent/callback: BLOCKED. No interactive Google account/browser session was available. Auth-only database checks used mocked provider token verification and are not represented as live provider tests.
- Database-backed auth-only tests passed on `127.0.0.1:5432/tradewise_test` (`public`). Matching regression passed **6/6**. Counts before and after were identical: users 5, instruments 15, wallets 5, accounts 5, orders 3, fills 1, trades 0, ledger entries 10, positions 16, risk rules 3, risk alerts 0, watchlists 0, watchlist alerts 0, domain events 17, Google handoffs 0, challenges 0, challenge entries 0, challenge equity snapshots 0, league snapshots 0, league rankings 0, candles 152460, idempotency records 3.
- Full workspace tests: shared **2 passed**, server **202 passed / 11 skipped**, client **95 passed**. Skips were the database-dependent server suites in the full run; matching was then run separately. The smoke suite was intentionally not run because it changes the existing ALFA instrument price and starts a market-maker worker.
- Typechecks passed. Shared/server production builds passed; client production build passed with `vite build --configLoader runner` (456.40 kB main JS, 138.02 kB gzip). Default Vite config bundling fails in this sandbox because esbuild cannot read a parent directory.
- Targeted OAuth ESLint passed. Root lint still reports 18 errors in the local modernization guard hook. Current `npm audit` could not reach `registry.npmjs.org`; the latest recorded audit lists 16 package entries (9 production and 7 development), so refresh it on a network-enabled machine before deployment.
- Remaining database work: C6 plans; Phase D risk persistence; E2/E3 financial reconciliation; E4 alert lifecycle; E5 recent-fill route; E6 rejection-event ownership; E7 challenge scoring; and complete WebSocket recovery integration. No claim of full Phase A-E database verification is made.

## Safe local startup

Use a VS Code PowerShell terminal that already inherits `SMOKE_DATABASE_URL`. The commands below guard the local test target and start the complete presentation stack. Starting the API also starts ticker, market-maker, risk and challenge workers that update this database; run them only after approving simulator mutations to its existing demo records.

```powershell
if ([string]::IsNullOrWhiteSpace($env:SMOKE_DATABASE_URL)) { throw 'SMOKE_DATABASE_URL is not available in this terminal.' }
$db = [Uri]$env:SMOKE_DATABASE_URL
$databaseName = [Uri]::UnescapeDataString($db.AbsolutePath.TrimStart('/'))
$databasePort = if ($db.IsDefaultPort) { 5432 } else { $db.Port }
if ($db.Host -notin @('localhost', '127.0.0.1') -or $databasePort -ne 5432 -or $databaseName -ne 'tradewise_test') {
  throw 'Refusing to start: SMOKE_DATABASE_URL must target local tradewise_test on port 5432.'
}

docker compose up -d minio
$env:DATABASE_URL = $env:SMOKE_DATABASE_URL
$env:PORT = '3000'
$env:CLIENT_ORIGIN = 'http://localhost:5173'
$env:MOCK_FEED_URL = 'http://localhost:4000'
$env:MARKET_DATA_PROVIDER = 'synthetic'
$env:MINIO_ENDPOINT = 'localhost'
$env:MINIO_PORT = '9000'
npm.cmd run dev
```

Open <http://localhost:5173>. From a second terminal, verify database identity before presenting:

```powershell
$health = Invoke-RestMethod http://localhost:3000/api/health/database
if ($health.status -ne 'ok' -or $health.database -ne 'tradewise_test') {
  throw 'The API is not connected to tradewise_test; stop the demo.'
}
Invoke-RestMethod http://localhost:3000/api/v1/health
Invoke-RestMethod http://localhost:4000/health
```

Do not paste a real connection string into this file or terminal transcript. If dependencies are absent, install them once with `npm.cmd ci` from the repository root. Stop the development processes with `Ctrl+C`; stopping RustFS is optional. Do not remove or reset database volumes.

## Ten-minute demo sequence

| Time | Demo action | What to show |
|---|---|---|
| 0:00-0:45 | Landing page, then sign in as prepared trader. | Paper-trading disclaimer and authenticated workspace. |
| 0:45-1:45 | Dashboard overview. | Virtual cash, equity, positions, orders, watchlist and risk summary. Note the equity chart needs two snapshots. |
| 1:45-2:45 | Open Markets, find an instrument and show chart, depth and recent fills. | Synthetic quote feed and simulated order book. Add a watchlist item or show an existing alert. |
| 2:45-4:00 | Submit a small limit order after checking the opposite-side quote. | Crossing limit order fills at maker price; non-crossing limit order stays open and reserves buying power. A sell needs inventory. |
| 4:00-5:00 | Open order investigation. | Timeline, state transitions, individual fill detail, persisted event history and ledger link. |
| 5:00-6:00 | Portfolio. | Positions, P&L, ledger activity and replay consistency. |
| 6:00-6:45 | Analytics. | Realized/unrealized results, win rate and best/worst closed fills; explain an empty state if there is no closed history. |
| 6:45-7:30 | Risk dashboard and preview. | Risk rules, concentration and hypothetical preview without placing the preview order. |
| 7:30-8:15 | Rejected order explanation. | Stored rejection reason, explanation and educational disclaimer; deterministic fallback works without Ollama. |
| 8:15-9:15 | League/challenges. | Show a pre-scheduled active leaderboard; otherwise demonstrate scheduling and enrollment before start. Explain one-minute snapshot cadence. |
| 9:15-10:00 | Admin workspace, then return to dashboard. | Role-restricted controls, platform overview and audit events. State that admin audit logging is not complete for every action. |

## PPT screenshot checklist

- [ ] Landing page and paper-trading disclaimer.
- [ ] Dashboard with virtual account metrics, holdings and equity history.
- [ ] Market detail with chart, order book and recent trade tape.
- [ ] Order ticket before submit, showing side/type/quantity/estimate.
- [ ] Filled order investigation with timeline, fill detail and ledger impact.
- [ ] Portfolio with positions and replay verification.
- [ ] Analytics showing P&L and closed-fill outcomes.
- [ ] Risk dashboard with hypothetical preview and limit explanation.
- [ ] Rejection explanation with reason and disclaimer.
- [ ] Challenge schedule/enrollment or leaderboard.
- [ ] Admin screen (if slide space permits).
- [ ] Optional responsive/mobile navigation image.

Use a clean demo account display name. Hide email addresses, balances that identify a person, credentials, tokens, connection strings and browser developer tools. Do not capture `.env` files.

## Dependency audit record

Read-only `npm audit` was run on 2026-12-15. It found **16 vulnerable package entries: 9 moderate, 6 high, 1 critical**. `npm audit --omit=dev` found **9 production dependency entries: 3 moderate, 6 high**. The earlier `npm install` summary reported 7 (3 moderate, 4 high) but did not preserve package names; the current advisory data no longer reproduces that total. The current exact findings are:

### Production dependency tree (9 entries)

| Package (installed version) | Audit severity | Finding / advisory and dependency path |
|---|---|---|
| `minio` 7.1.3 | High; direct server dependency | Inherits vulnerable `query-string` and `fast-xml-parser`; npm reports available remediation as major MinIO 8.0.7. |
| `decode-uri-component` 0.2.2 | High | Exponential decoding DoS (GHSA-vcc3-ghjq-m6fr) and quadratic percent-run replacement DoS (GHSA-qr28-fpjm-wq7f); through `query-string`. |
| `fast-xml-parser` 4.5.7 | Moderate | Unterminated stop-node quadratic CPU issue (GHSA-474x-hrwr-fgx4) and XML attribute scanner ReDoS (GHSA-7cfw-w2rf-f3jc); through MinIO. |
| `query-string` 7.1.3 | High | Inherits the `decode-uri-component` denial-of-service issues; through MinIO. |
| `glob` 13.0.6 | Moderate | Timeout traversal issue (GHSA-3g3m-2fjr-6pw4), ignore expansion issue (GHSA-qxr8-q827-836c), and absolute-ignore bypass (GHSA-c6wh-w8c3-cv3g); production tree also includes migration/tooling dependencies. |
| `minimatch` 10.2.6 | Moderate | Glob-parts amplification DoS (GHSA-g3hv-75wg-m249) and `escape()` literal-matching issue (GHSA-c859-jr93-m5j4); in production tree via dependencies. |
| `react-router` 7.18.4 | High | SSR route-manifest expansion DoS (GHSA-2rq8-3rm6-2w8f) and prototype pollution (GHSA-qhgm-jj2j-75wj). |
| `react-router-dom` 7.18.4 | High; direct client dependency | Inherits the React Router advisories. |
| `ws` 8.22.0 | High; direct server dependency | Memory exhaustion DoS from unbounded automatic pong responses (GHSA-37g9-w4hg-h9qr). |

### Development dependency tree (7 entries)

| Package (installed version) | Audit severity | Finding / dependency path |
|---|---|---|
| `cross-spawn` 7.0.6 | Critical package severity (one critical and two high advisories) | Batch-file command injection (GHSA-ghv9-86vm-4v8m) and Windows argument/command injection (GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f); tooling dependency. |
| `typescript-eslint` 8.72.0 | Moderate | Aggregate of the affected parser/plugin/tooling packages below. |
| `@typescript-eslint/eslint-plugin` 8.72.0 | Moderate | Inherits vulnerable `type-utils` and `utils`. |
| `@typescript-eslint/parser` 8.72.0 | Moderate | Inherits vulnerable `typescript-estree`. |
| `@typescript-eslint/type-utils` 8.72.0 | Moderate | Inherits `typescript-estree` / `utils` findings. |
| `@typescript-eslint/typescript-estree` 8.72.0 | Moderate | Inherits `minimatch` findings. |
| `@typescript-eslint/utils` 8.72.0 | Moderate | Inherits the `typescript-estree` dependency finding. |

The counts above are npm audit package-entry counts; transitive advisories can appear under multiple parent packages. The audit reported fixes available, including a major MinIO upgrade, but **no audit fix or dependency upgrade was run**. These vulnerabilities predate or are independent of the new `google-auth-library` finding list; the new Google package itself was not listed as vulnerable in this audit. Re-run `npm audit` before public deployment because advisory data changes.

## Known limitations and final manual checks

- Google OAuth passed an auth-only database flow with mocked Google verification on `tradewise_test`; migration 018 is applied there. A real Google consent/callback was not tested and remains unverified.
- Expired OAuth handoff rows are not currently purged. Add bounded cleanup or remove the unused expiry index before long-running production use.
- PostgreSQL-backed validation remains pending for C6, Phase D and several E2-E7 flows listed above. Migrations 014-018 and existing test data were previously prepared; do not reapply them for the demo.
- JWTs expire after 12 hours but logout/password change do not revoke already-issued tokens. Privileged routes re-read the current role; general revocation is not implemented.
- TLS termination and HSTS must be verified at the actual deployment ingress. The local Nginx/Compose setup is not a production TLS profile.
- WebSocket fanout is process-local, not multi-instance reliable. Reconnect refreshes snapshots but there is no general cursor-based event replay.
- Admin audit events do not capture every administrative action. Upload checks do not perform full malware/image scanning.
- Synthetic prices/candles are demo data, not live exchange data. Groww live pricing and production provider credentials were not verified.
- Challenge ranking uses sampled snapshots; short-lived moves can be missed. A ten-minute demo cannot show completion of the minimum one-hour challenge.
- Responsive source review is not a substitute for a real browser/device check. Manually test keyboard focus, mobile navigation, chart resize and loading/error/empty screens before presenting.
- The latest production build passed with existing Vite dependency directive/comment warnings. The prior root lint run reported 18 errors in the ignored local modernization hook; OAuth-targeted lint passed.
