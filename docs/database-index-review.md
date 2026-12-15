# Database index review (C6)

## Query-pattern inventory

The main order and ledger access paths already have indexes in migrations 001, 002, 014 and 015:

| Query pattern | Existing index or constraint |
| --- | --- |
| Order history by user and creation time | `orders(user_id, created_at DESC)` from migration 001 |
| Account order history and account/status history | `orders(account_id, created_at DESC)` and `orders(account_id, status, created_at DESC)` from migration 002 |
| Matching and market depth by instrument | `orders(instrument_id, created_at DESC)` from migration 002 |
| Idempotency lookup by account and key | Unique constraint on `orders(account_id, idempotency_key)` |
| Fills for maker or counter order | `fills(order_id, executed_at DESC)` and `fills(counter_order_id)` from migration 002 |
| Account ledger page and replay | `ledger_entries(account_id, created_at DESC)` from migration 002 |
| Ledger entries by fill/order | `ledger_entries(fill_id)` from migration 002 and partial `ledger_entries(order_id)` from migration 014 |
| Order event timeline | Unique constraint on `domain_events(aggregate_type, aggregate_id, sequence_number)` |
| Account/instrument position lookup | Unique constraint on `positions(account_id, instrument_id)` |

These cover the key predicates and orderings identified in `v1-orders.ts`, `v1-portfolio.ts`, `market.ts`, `market-maker.ts`, `risk-guardian-data.ts` and the legacy routes. PostgreSQL can scan a B-tree backward for the opposite timestamp direction, so the existing descending account/time indexes also support ascending ledger replay.

## Execution-plan status and decision

Local configuration inspection (values redacted):

- No database-related variables are set in the current process. Root `.env` contains `DATABASE_URL` for the development database `tradewise` at `localhost:5433`, with local `tradewise` credentials; it contains no `SMOKE_DATABASE_URL`.
- The native `postgresql-x64-18` Windows service is running. PostgreSQL is listening on port 5432; port 5433 has no listener while Docker is unavailable. The native server's host authentication rules use `scram-sha-256`.
- The CI-only `postgres:postgres` credentials failed against the native service with `28P01`; those credentials are supplied by CI and are not the native server's credentials.
- Using the already configured local role only against the maintenance database `postgres` (read-only), the cluster reported that `tradewise_test` does not exist and that this role lacks `CREATEDB`. A direct connection to `tradewise_test` returned `3D000` after authentication, consistent with the missing database. The development database was not connected to.

Consequently no `EXPLAIN (ANALYZE, BUFFERS)` output or migration/rollback test against `tradewise_test` could be collected.

### Safe restoration path

Do not reset the local role password or alter the development `DATABASE_URL`. Have a PostgreSQL administrator provision a separate `tradewise_test` database on the local server, owned by a dedicated test role with access limited to that database. Put that role's connection string only in the process-level `SMOKE_DATABASE_URL`, using `localhost:5432/tradewise_test`; verify the URL's host and database before running any tests or migrations. The current `tradewise` role cannot create the database, so provisioning needs administrator approval. Never point `SMOKE_DATABASE_URL` at `tradewise`.

No new index is added without plan evidence. Indexes add write and storage cost, and the existing access paths already cover the reviewed predicates. C6 remains pending until a working localhost `tradewise_test` connection is available; then collect plans with representative data for order history, matching/depth, order investigation and ledger replay before adding a new migration.

All monetary columns remain exact PostgreSQL `NUMERIC`; this review proposes no type or schema changes.
