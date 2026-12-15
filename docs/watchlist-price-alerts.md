# Watchlist price alerts (simulated)

Alerts are one-shot rules attached to an instrument that is already in one of the authenticated user's watchlists. The user chooses an inclusive **at or above** or **at or below** threshold in paise. Prices are evaluated only when the existing simulated market feed provides a quote; no exchange feed, email, push notification or guarantee of continuous monitoring is provided.

## Lifecycle

1. The API verifies watchlist ownership and inserts only when the symbol is a member of that watchlist. Target prices use integer paise in `NUMERIC(20,0)` storage.
2. Each ticker batch persists instrument prices, updates the quote cache and evaluates enabled alerts against that same batch.
3. A single conditional update marks a matching alert triggered, records feed timestamp and price, and disables it. The update returns only rows it changed, so repeated ticks and concurrent ticker processes cannot notify twice.
4. The event bus sends a private `watchlist.alert.triggered` WebSocket message to that user when subscribed to `alerts`. REST remains the source of truth; clients reload persisted alert state on reconnect and after events.
5. Triggered alerts are terminal. Users can delete them or create a fresh alert. Untriggered alerts can be disabled, re-enabled, or deleted. Removing the watchlist item cascades its alerts.

An active duplicate with the same watchlist item, condition and target is rejected. The database partial unique index enforces this under concurrent requests. A triggered alert is not counted as active and does not prevent creating a new one.

## Database and validation status

Migration `016_watchlist_price_alerts.ts` adds the alert table, exact numeric price columns, watchlist-item foreign key, trigger-state check, active-alert uniqueness and query indexes. The migration has been authored but **not executed**. PostgreSQL integration, migration application and rollback behavior therefore remain unverified until the dedicated `tradewise_test` database is provisioned. Its down migration refuses to drop a table containing alert data.

Unit and mocked route/client tests cover threshold evaluation, idempotent trigger selection, authorization, validation and UI behavior. They do not establish PostgreSQL behavior.
