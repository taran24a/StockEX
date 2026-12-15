# TradeWise presentation demo guide

TradeWise is a simulated paper-trading application. All cash, orders, fills and portfolio changes are virtual but are persisted in the local PostgreSQL database used by this demo. No broker or real-money service is involved.

## Before presentation day

- Use the already provisioned local `tradewise_test` database. It has migrations 001-018 and demo market data. Do not run migrations or seed scripts as part of presentation startup.
- Have one ordinary trader login and one administrator login ready. Do not place passwords in this file or screenshots.
- If you want to show an active challenge leaderboard, create a challenge ahead of time with the administrator, enroll a regular trader before the start, and allow it to activate before the presentation. Otherwise, show scheduling/enrollment and explain that standings update after the challenge starts.
- Install Node.js 20.19 or newer, npm dependencies, Docker Desktop, and start Docker before the demo. RustFS is required by API startup for avatar storage.
- Keep the existing root `.env`. If the file is absent, copy `.env.server.example` to `.env`; do not replace an existing file. If `client/.env` is absent, copy `.env.client.example` there. The Vite API proxy defaults to `http://localhost:3000`; Google sign-in is optional.
- If dependencies are not installed, run `npm.cmd ci` once from the repository root in PowerShell (this avoids the `npm.ps1` execution-policy issue).

Safe first-time environment-file setup (does not overwrite existing local files):

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.server.example .env }
if (-not (Test-Path client/.env)) { Copy-Item .env.client.example client/.env }
```

## Start the local demo

Run the following in a VS Code PowerShell terminal that inherits the configured `SMOKE_DATABASE_URL`. The target guard prints no credentials and refuses any target other than local `tradewise_test` on port 5432.

```powershell
if ([string]::IsNullOrWhiteSpace($env:SMOKE_DATABASE_URL)) { throw 'SMOKE_DATABASE_URL is not available in this terminal.' }
$db = [Uri]$env:SMOKE_DATABASE_URL
$databaseName = [Uri]::UnescapeDataString($db.AbsolutePath.TrimStart('/'))
$databasePort = if ($db.IsDefaultPort) { 5432 } else { $db.Port }
if ($db.Host -notin @('localhost', '127.0.0.1') -or $databasePort -ne 5432 -or $databaseName -ne 'tradewise_test') {
  throw 'Refusing to start: SMOKE_DATABASE_URL must target local tradewise_test on port 5432.'
}

# RustFS only; do not start the Compose PostgreSQL service for this host-based demo.
docker compose up -d minio

# Use the verified test URL for API and feed processes in this terminal only.
$env:DATABASE_URL = $env:SMOKE_DATABASE_URL
$env:PORT = '3000'
$env:CLIENT_ORIGIN = 'http://localhost:5173'
$env:MOCK_FEED_URL = 'http://localhost:4000'
$env:MARKET_DATA_PROVIDER = 'synthetic'
$env:MINIO_ENDPOINT = 'localhost'
$env:MINIO_PORT = '9000'
npm.cmd run dev
```

`npm run dev` builds the shared types and starts the API, Vite client and synthetic feed together. Leave this terminal running. Open <http://localhost:5173> in the browser.

In a second PowerShell terminal, confirm the application is using the expected database:

```powershell
$health = Invoke-RestMethod http://localhost:3000/api/health/database
if ($health.status -ne 'ok' -or $health.database -ne 'tradewise_test') {
  throw 'The API is not connected to tradewise_test; stop the demo.'
}
Invoke-RestMethod http://localhost:3000/api/v1/health
Invoke-RestMethod http://localhost:4000/health
```

The database health response should report `status: ok` and `database: tradewise_test`; the API and feed liveness checks should also return `status: ok`. If any check fails, do not switch to the `.env` database implicitly. Stop and correct the selected target first.

The backend starts the simulated price ticker, market maker, risk monitor and challenge snapshot workers. These services update market prices and may create or change bot orders, reservations, snapshots and alerts in `tradewise_test` as soon as the API starts. Orders placed during the demo also persist. Do not run this full presentation startup against data you must preserve without first obtaining approval to mutate that dedicated demo database. No worker-free full-demo startup mode is currently provided.

## Ten-minute presentation walkthrough

| Time | Screen and action | Expected result to explain |
|---|---|---|
| 0:00–0:45 | Landing page, then sign in with the prepared trader account. | The app clearly identifies simulated trading and uses the authenticated workspace. |
| 0:45–1:45 | Dashboard. Point out equity, available cash, positions, recent orders, watchlist and risk summary. | Values come from the account and persisted trading history; the equity chart needs at least two snapshots. |
| 1:45–2:45 | Markets. Search an instrument, add it to a watchlist, open its detail, and show the candlestick chart, best bid/ask depth and recent fills. Optionally save a price alert. | Quotes are synthetic, generated locally and refreshed while the backend is running. An alert notification appears only if the feed crosses its saved threshold. |
| 2:45–4:00 | Place one small limit order through the order ticket. Check the opposite side of the book first; use a price that crosses the displayed best quote if you want an immediate fill. | The order passes validation and risk checks, then matches at the maker price. A non-crossing order remains open and reserves buying power. A sell requires a position. |
| 4:00–5:00 | Orders. Open the order detail/investigation view and show its stages, fills, persisted events and ledger effects. | State-change events and per-fill detail events are distinct; an order can have multiple fill-detail events. |
| 5:00–6:00 | Portfolio. Show positions, market values, realized/unrealized P&L, ledger activity and replay verification. | The replay indicator should report a match. Cash reservations affect buying power but are not double-counted as equity. |
| 6:00–6:45 | Analytics. Show realized and unrealized results, win rate and best/worst closed fills. | Metrics are based on persisted fills; if there are no closed fills, the page explains the empty state. |
| 6:45–7:30 | Risk. Preview a hypothetical order and show account rules, concentration and alerts. | Preview is explanatory and does not place an order. For a rejection demo, use a preconfigured low limit and a small order that exceeds it. |
| 7:30–8:15 | Orders again: open the rejected order and request its explanation. | The explanation uses the persisted rejection event and shows an educational disclaimer; deterministic text is available if Ollama is offline. |
| 8:15–9:15 | League/challenges. Show the pre-scheduled active challenge leaderboard, or use the administrator account to schedule a future challenge and switch to the trader account to enroll. | Challenge standings use server-captured equity. Enrollment closes at start; the snapshot worker updates approximately once a minute. |
| 9:15–10:00 | Admin (administrator account): show platform overview, audit events and simulation controls; finish on the dashboard. | Admin controls are role-restricted. Keep the ticker and market maker running during the walkthrough. |

For the challenge portion, schedule a challenge at least five minutes ahead, then enroll with a regular trader account. The minimum challenge duration is one hour, so a ten-minute presentation demonstrates scheduling and enrollment rather than completion.

## Screenshots for the presentation slides

Capture these from the browser with a clean, non-sensitive account display name and no visible credentials:

1. Landing page with the paper-trading disclaimer.
2. Dashboard showing account metrics, holdings and equity history.
3. Market detail with chart, order book and recent trade tape.
4. Order ticket with the instrument, side, order type and estimate visible before submission.
5. Filled order investigation showing state timeline, fill detail and ledger impact.
6. Portfolio with positions, allocations and replay verification result.
7. Analytics with realized/unrealized P&L and closed-fill outcomes.
8. Risk dashboard with a hypothetical preview and risk-limit explanation.
9. Rejected order explanation with its recorded reason and disclaimer.
10. Challenge schedule/enrollment or leaderboard, plus the administrator screen if space permits.

Do not capture email addresses, tokens, passwords, connection strings or `.env` content. Prefer the desktop layout for full tables; a separate mobile navigation screenshot can illustrate responsive behavior.

## Known limitations

- Prices and candles are synthetic demo data, not live exchange prices. No real orders are sent.
- PostgreSQL data persists across restarts. Trading during the presentation will add real rows to the local demo database; do not use destructive cleanup to reset it.
- The market maker and quote feed run in this local process setup. WebSocket event fanout is process-local and is not a multi-instance deployment guarantee.
- The administrator audit view is based on persisted domain events; it is not a complete durable audit trail for every administrator action.
- Challenge snapshots are sampled roughly once per minute, so short-lived moves can be missed and challenge activation/standings may lag.
- Rejection explanations use a deterministic fallback when the optional local Ollama service is unavailable.
- Google sign-in is optional. Migration 018 is applied on the local `tradewise_test` database, and local OAuth settings are configured. The real Google consent/callback flow has not been verified; use email/password for the presentation unless you complete a live provider test beforehand. Never show the backend-only `GOOGLE_CLIENT_SECRET`. The OAuth lifecycle and limitations are documented in `docs/google-oauth.md`.
- This host-based startup requires Docker for RustFS. The app API will not finish startup if its configured object storage is unavailable.

## Troubleshooting

- **API cannot connect to PostgreSQL:** check the guarded `SMOKE_DATABASE_URL` target and repeat the database health check. Do not use or expose the URL in logs/screenshots.
- **API exits during startup:** confirm RustFS is running with `docker compose ps minio`, and that the local `.env` RustFS credentials agree with the Compose service configuration.
- **No prices or empty markets:** confirm `/health` on port 4000 is healthy and `MARKET_DATA_PROVIDER` is `synthetic`; confirm the database health endpoint reports `tradewise_test` and that seeded instruments/candles exist.
- **Order does not fill:** inspect the opposite-side depth. A limit order that does not cross stays open; market orders cancel any unfilled remainder when liquidity runs out.
- **Charts show an insufficient-history message:** the equity chart requires two snapshots. Challenge snapshots are periodic; wait for the next worker interval or present the other portfolio charts.
- **AI explanation is unavailable:** use the deterministic fallback; Ollama is optional.
- **Stop the demo:** press `Ctrl+C` in the `npm run dev` terminal. Optionally stop only RustFS with `docker compose stop minio`; do not stop, reset or remove PostgreSQL data volumes as a presentation cleanup step.
