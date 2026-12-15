# Trading challenges

E7 adds scheduled paper trading challenges to the existing league page and API. The feature ranks server-owned account snapshots; clients cannot submit equity, returns, drawdown, or scores.

## Lifecycle

1. An administrator creates a challenge with a name, optional description, future start and end times. Starts must be 5 minutes to 90 days in the future; duration must be 1 hour to 30 days.
2. A regular trader can enter one time before the challenge starts and may leave while it is still scheduled. Creators, administrators, and the liquidity bot cannot enter. Enrollment is closed atomically when the scheduled start is reached.
3. The server's challenge snapshot worker activates due challenges and records each entry's starting equity. Equity is the account cash balance plus the value of persisted positions at the instruments' current simulated prices. Reserved cash is already included in the cash balance, so adding it separately would double-count funds held for open orders. It records a baseline and then updates equity snapshots approximately once per minute.
4. Return is `(current equity - starting equity) / starting equity × 100`. Maximum drawdown is the largest observed peak-to-trough percentage. The risk-adjusted score is `return percentage / max(maximum drawdown percentage, 1)`. The 1% floor keeps flat histories finite; negative returns remain negative. Ties use return, lower drawdown, then stable account ID ordering.
5. Resetting a virtual account during an active challenge disqualifies that entry. Zero or negative starting equity is also disqualified. Disqualified entries do not appear in standings. The worker marks ended challenges complete and freezes the last recorded equity as ending equity.

## Operations and limitations

- Migration `017_trading_challenges` creates the challenge, entry, and exact paise equity-snapshot tables. It has **not been applied**. PostgreSQL integration, migration up/down, and query behavior must be validated against the dedicated `tradewise_test` database after it is provisioned. No development database was accessed for E7.
- The worker runs inside the API process and samples about once a minute. The start baseline can therefore be captured up to one interval after the scheduled start, and the final value is the most recent sample at or before completion. Short-lived price moves between samples can be missed. This is a simulated competition, not a tamper-proof financial ranking.
- The event bus and worker are process-local, matching the existing service architecture. Multiple API instances may take redundant snapshots; persisted challenge/entry locks serialize each refresh transaction, but deployment-level single-worker coordination is not configured.
- Current prices and positions are read from persisted PostgreSQL state. If the worker is unavailable or the migration is missing, challenge pages/API calls will report errors and standings will not advance.
- This feature provides challenges and standings only. It does not include badges, prizes, or external competitions.
