# Interactive trading terminal

The instrument detail terminal combines the existing market chart, simulated order ticket, order book depth and a recent trade tape.

## Order preview

Before submission, the ticket shows the selected side and order type, estimated execution price, share quantity, estimated trade value, estimated fee, total buy debit or net sell proceeds, and current buying power or held shares. Buy orders receive a non-blocking warning when the estimate exceeds available buying power; the order API remains authoritative and rechecks all rules before accepting an order. Monetary values use integer paise in the API. The fee preview uses the existing 0.03% per-fill estimate with a one-paise minimum.

Market-order previews use the latest available quote, while limit previews use the selected limit price. Prices can move before execution, fills can be partial, and fee rounding per fill can differ from the estimate. The preview is informational and does not reserve funds or shares.

## Recent trades

`GET /api/market/:symbol/trades?limit=20` requires an authenticated user and validates the symbol and a limit from 1 through 50. It returns the latest persisted simulated fills for that symbol, newest first, with price, quantity, execution time and the incoming order's side. It does not expose account IDs or order IDs. The client refreshes the tape periodically and after a successful order, with loading, empty and error states.

## Verification limits

The route is covered by mocked request tests and the terminal by frontend fixtures. The implementation queries PostgreSQL's canonical `fills` and `orders` tables, but PostgreSQL-backed validation remains pending provisioning of the dedicated `tradewise_test` database. No migration is needed for E5; no database migration was run.
