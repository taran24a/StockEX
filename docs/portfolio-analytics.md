# Portfolio analytics

`GET /api/v1/portfolio/analytics` returns all-time account analytics from current positions and persisted ledger rows. It is account-scoped and requires authentication.

## Formulas and scope

- **Realized P&L**: sum of `realized_pnl_paise` on the account's fill-linked `trade_credit` ledger rows. The matching sell fee is recorded separately and is not subtracted from this figure.
- **Unrealized P&L**: for each current holding, `quantity × (instruments.last_price − positions.avg_cost)`, summed across holdings.
- **Combined P&L**: realized P&L + unrealized P&L. Amounts are integer paise and checked against JavaScript's safe integer range at the API boundary.
- **Closed fill**: one fill with a corresponding seller `trade_credit` ledger row. Counts are at fill granularity, so partial executions count separately.
- **Win rate**: profitable closed fills ÷ all closed fills × 100. Break-even fills remain in the denominator; no closed fills produces 0%.
- **Best/worst fill**: the closed fill with the greatest/least recorded realized P&L. Ties resolve to earliest execution, then fill ID.

These are all-time figures, including ledger history retained across virtual account resets. Legacy `trades` rows without canonical fill-linked realized-P&L ledger entries are not counted; the endpoint does not invent or reconstruct missing P&L.
