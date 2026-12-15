# Runtime architecture notes

## Trading WebSocket

The API's `/ws` endpoint accepts a browser connection only when its `Origin` exactly matches the configured `CLIENT_ORIGIN`. JWTs are sent in the first WebSocket frame (`authenticate`) rather than in the URL. An unauthenticated connection has five seconds to authenticate and cannot subscribe to any channel. Invalid authentication, an attempted unauthenticated subscription, or an old query-string token is rejected. Authenticated clients can subscribe and unsubscribe from quote, order, portfolio and watchlist-alert channels. Connections are removed from the process-local client set on close; slow clients are closed when their send buffer exceeds the configured bound.

The event bus sends live frames only to clients connected to this API process. Order and fill events are owner-resolved before private delivery. This is **single-process fanout**: the event bus does not publish across API instances, and no multi-instance delivery guarantee is claimed. A deployment with multiple API instances would need shared pub/sub or another coordinated event transport, plus appropriate worker coordination.

## Disconnect recovery

After authentication and subscription acknowledgement, the browser invalidates existing React Query snapshots for orders, portfolio, portfolio performance, risk, watchlist alerts and challenges. Active views reload their authoritative REST data. The workspace notification panel reads recent order events from `GET /api/v1/orders/events/recent`, which is derived from persisted `domain_events` and scoped through the authenticated user's orders. Watchlist alert notifications are read from the existing persisted alert endpoint. These reads recover current state and recent notifications after reconnect; they are not a general event cursor or complete replay protocol. No schema change or migration is needed for this recovery path.

The WebSocket tests use mocked database queries and local HTTP/WebSocket servers. They verify first-frame authentication, configured-Origin rejection, private-channel authorization, subscription cleanup and reconnect recovery invalidation. They do not verify PostgreSQL query behavior, proxy deployment behavior, cross-process fanout, or a full browser-to-database order lifecycle.

## Matching order events

Matching persists order-state transitions as `ORDER_FILLED` or `ORDER_PARTIALLY_FILLED`. Each fill is separately persisted for both participating orders as `ORDER_FILL_DETAIL`, including the fill ID, counter-order ID, price and quantity. A single fill therefore produces one state event per changed order and one fill-detail event per participant, rather than using the same event type for both meanings. Portfolio replay continues to recognize historical fill-detail payloads that were stored under `ORDER_FILLED` or `ORDER_PARTIALLY_FILLED`; no migration or historical-row rewrite is required.
