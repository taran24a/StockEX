# Legacy database compatibility

## Findings

The `wallets` and `trades` tables are still part of the supported compatibility surface. They must not be dropped or stop receiving writes as part of C5.

- `wallets` is written by registration and seed code, and by the legacy order and account-reset routes. Those writes are synchronized to `accounts` by the trigger created in migration 002. The legacy `/api/wallet` and `/api/portfolio` handlers still read it.
- `trades` is written by the legacy order route and read by the legacy `/api/trades` route. Migration 002 also copied historical trade rows into `fills`; it does not make the legacy route read from `fills`.
- The legacy routes are mounted by the application. The old Dashboard still calls `/api/trades`, even though it is not part of the current routed workspace. External clients may also use the documented legacy endpoints.
- The current v1 order/portfolio flows use `accounts`, `orders`, `fills`, `positions` and `ledger_entries`. Migration 002 provides compatibility columns/triggers on the shared `orders` and `positions` tables; removing those is also unsafe while legacy routes remain mounted.
- Monetary values in both schemas use exact integer-paise `NUMERIC(20,0)` columns.

## C5 decision

No schema or application write-path change is justified yet. Migration 001 is historical and remains untouched. No tables, triggers, columns or rows were removed. The safe action is to retain the compatibility layer and record the concrete dependencies here.

Reconsider removal only after legacy endpoints and callers are retired, seed and account-reset code no longer write `wallets`, and a verified data reconciliation shows that all legacy `trades` are represented in the canonical fills/ledger history. Any removal must be a new migration with an explicit reversible/retention plan and a dedicated database validation.
