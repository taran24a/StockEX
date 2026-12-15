import {
  AiOrderExplainResponseSchema,
  OrderInvestigationResponseSchema,
  OrderReplayResponseSchema,
  OrdersQuerySchema,
  PaginatedOrdersResponseSchema,
  type OrderInvestigationEventCategory,
  type OrderInvestigationResponse,
  type OrderInvestigationStage,
  type OrderResponse,
  type OrderStatus
} from "@tradewise/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { z } from "zod";
import { apiRequest } from "./api";
import { useAuth } from "./auth";
import { formatPaise } from "./format";
import { Badge, DataTable, Modal, type DataTableColumn } from "./components/ui";

const pageSize = 20;
const CancelOrderResponseSchema = z.object({
  id: z.uuid(),
  status: z.literal("cancelled"),
  releasedReservationPaise: z.number().int().nonnegative().safe()
});

const orderStatuses: OrderStatus[] = [
  "pending",
  "open",
  "partially_filled",
  "filled",
  "cancelled",
  "rejected"
];

function getStatusTone(status: OrderStatus): "neutral" | "gain" | "loss" | "accent" {
  if (status === "filled") return "gain";
  if (status === "rejected" || status === "cancelled") return "loss";
  if (status === "open" || status === "partially_filled") return "accent";
  return "neutral";
}

function readPage(params: URLSearchParams): number {
  const page = Number(params.get("page") ?? 0);
  return Number.isSafeInteger(page) && page >= 0 ? page : 0;
}

const stageStatusText: Record<OrderInvestigationStage["status"], string> = {
  passed: "Passed",
  failed: "Failed",
  pending: "In progress",
  skipped: "Skipped",
  system: "System",
  not_recorded: "Not recorded"
};

const categoryLabels: Record<OrderInvestigationEventCategory, string> = {
  validation: "Validation",
  risk: "Risk",
  lifecycle: "Lifecycle",
  matching: "Matching",
  fill: "Fills",
  cancellation: "Cancellation",
  rejection: "Rejection"
};

const ledgerLabels: Record<string, string> = {
  reserve: "Cash reserved",
  release: "Reservation released",
  trade_debit: "Purchase debit",
  trade_credit: "Sale credit",
  fee: "Trading fee"
};

function formatSignedPaise(paise: number): string {
  if (paise === 0) return formatPaise(0);
  return paise > 0 ? `+${formatPaise(paise)}` : `−${formatPaise(-paise)}`;
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

function DecisionStages({ stages }: { stages: OrderInvestigationStage[] }) {
  return (
    <ol aria-label="Order decision stages" className="orders-stages">
      {stages.map((stage) => (
        <li className={`orders-stage is-${stage.status}`} key={stage.key}>
          <span aria-hidden="true" className="orders-stage-marker" />
          <div>
            <div className="orders-stage-heading">
              <h4>{stage.label}</h4>
              <span className="orders-stage-status">{stageStatusText[stage.status]}</span>
            </div>
            <p>{stage.detail}</p>
            {stage.at !== null && <time dateTime={stage.at}>{formatTime(stage.at)}</time>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function EventLog({ events }: { events: OrderInvestigationResponse["events"] }) {
  const [category, setCategory] = useState<OrderInvestigationEventCategory | "all">("all");
  if (events.length === 0) {
    return <p className="orders-panel-message">No events were recorded for this order.</p>;
  }
  const categories = [...new Set(events.map((event) => event.category))];
  const visible = category === "all" ? events : events.filter((event) => event.category === category);
  return (
    <>
      <div aria-label="Filter events by category" className="orders-event-filters" role="group">
        <button aria-pressed={category === "all"} onClick={() => setCategory("all")} type="button">All ({events.length})</button>
        {categories.map((item) => (
          <button aria-pressed={category === item} key={item} onClick={() => setCategory(item)} type="button">
            {categoryLabels[item]} ({events.filter((event) => event.category === item).length})
          </button>
        ))}
      </div>
      <ol aria-label="Order event timeline" className="orders-timeline">
        {visible.map((event) => (
          <li key={event.id}>
            <span aria-hidden="true" className={`orders-timeline-marker is-${event.category}`} />
            <div>
              <h3>#{event.sequenceNumber} · {event.eventType.replaceAll("_", " ")}</h3>
              <p>{event.message}</p>
              <time dateTime={event.createdAt}>{formatTime(event.createdAt)}</time>
              <details className="orders-event-payload">
                <summary>Recorded data</summary>
                <pre>{JSON.stringify(event.payload, null, 2)}</pre>
                {event.requestId !== null && <p>Request {event.requestId}</p>}
              </details>
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}

function FillsTable({ fills }: { fills: OrderInvestigationResponse["fills"] }) {
  if (fills.length === 0) {
    return <p className="orders-panel-message">No fills: no shares changed hands for this order.</p>;
  }
  return (
    <div aria-label="Scrollable fills table" className="orders-mini-table-wrap" role="region" tabIndex={0}>
      <table className="orders-mini-table">
        <thead><tr><th>#</th><th>Role</th><th>Qty</th><th>Price</th><th>Notional</th><th>Fee</th><th>Executed</th></tr></thead>
        <tbody>
          {fills.map((fill) => (
            <tr key={fill.id}>
              <td>{fill.executionSequence}</td>
              <td>{fill.role === "taker" ? "Taker" : "Maker"}</td>
              <td>{fill.quantity.toLocaleString("en-IN")}</td>
              <td>{formatPaise(fill.pricePaise)}</td>
              <td>{formatPaise(fill.notionalPaise)}</td>
              <td>{fill.feePaise === null ? "—" : formatPaise(fill.feePaise)}</td>
              <td><time dateTime={fill.executedAt}>{formatTime(fill.executedAt)}</time></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LedgerTable({ ledger }: { ledger: OrderInvestigationResponse["ledger"] }) {
  if (ledger.length === 0) {
    return <p className="orders-panel-message">No ledger entries are linked to this order.</p>;
  }
  return (
    <div aria-label="Scrollable ledger table" className="orders-mini-table-wrap" role="region" tabIndex={0}>
      <table className="orders-mini-table">
        <thead><tr><th>Entry</th><th>Amount</th><th>Cash after</th><th>Realised P&amp;L</th><th>Recorded</th></tr></thead>
        <tbody>
          {ledger.map((entry) => (
            <tr key={entry.id}>
              <td>{ledgerLabels[entry.entryType] ?? entry.entryType}</td>
              <td className={entry.amountPaise < 0 ? "orders-sell" : "orders-buy"}>{formatSignedPaise(entry.amountPaise)}</td>
              <td>{formatPaise(entry.balanceAfterPaise)}</td>
              <td>{entry.realizedPnlPaise === 0 ? "—" : formatSignedPaise(entry.realizedPnlPaise)}</td>
              <td><time dateTime={entry.createdAt}>{formatTime(entry.createdAt)}</time></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ImpactSummary({ investigation }: { investigation: OrderInvestigationResponse }) {
  const { impact, order } = investigation;
  return (
    <dl aria-label="Portfolio impact figures" className="orders-impact">
      <div><dt>Cash change</dt><dd>{formatSignedPaise(impact.cashChangePaise)}</dd></div>
      <div><dt>Shares</dt><dd>{impact.sharesChange > 0 ? "+" : ""}{impact.sharesChange.toLocaleString("en-IN")} {order.symbol}</dd></div>
      <div><dt>Fees paid</dt><dd>{formatPaise(impact.feesPaise)}</dd></div>
      <div><dt>Reservation still held</dt><dd>{formatPaise(impact.reservedChangePaise)}</dd></div>
      <div><dt>Realised P&amp;L</dt><dd>{formatSignedPaise(impact.realizedPnlPaise)}</dd></div>
      <div><dt>Average fill</dt><dd>{order.averageFillPricePaise === null ? "—" : formatPaise(order.averageFillPricePaise)}</dd></div>
    </dl>
  );
}

export function OrderInvestigation({ orderId }: { orderId: string }) {
  const { token } = useAuth();
  const investigation = useQuery({
    queryKey: ["orders", orderId, "investigation"],
    queryFn: () => apiRequest(
      `/api/v1/orders/${encodeURIComponent(orderId)}/investigation`,
      OrderInvestigationResponseSchema,
      token ?? undefined
    ),
    enabled: token !== null
  });

  if (investigation.isPending) return <p className="orders-panel-message" role="status">Loading order investigation…</p>;
  if (investigation.error instanceof Error) {
    return <p className="orders-panel-message is-error" role="alert">Order investigation could not be loaded: {investigation.error.message}</p>;
  }
  const data = investigation.data;
  if (data === undefined) {
    return <p className="orders-panel-message is-error" role="alert">Order investigation could not be loaded.</p>;
  }
  const reasonText = data.order.cancelReasonText ?? data.order.cancelReason;
  return (
    <>
      {reasonText !== null && (data.order.status === "cancelled" || data.order.status === "rejected") && (
        <p className="orders-reason" role="note">
          <strong>{data.order.status === "rejected" ? "Rejection reason" : "Cancellation reason"}:</strong> {reasonText}
        </p>
      )}
      {data.viewer === "admin" && <p className="orders-reason" role="note">Viewing another account's order as an administrator.</p>}
      <section aria-labelledby="order-stages-heading">
        <h3 className="orders-section-title" id="order-stages-heading">Decision trail</h3>
        <DecisionStages stages={data.stages} />
      </section>
      <section aria-labelledby="order-impact-heading">
        <h3 className="orders-section-title" id="order-impact-heading">Portfolio impact</h3>
        <ImpactSummary investigation={data} />
      </section>
      <section aria-labelledby="order-fills-heading">
        <h3 className="orders-section-title" id="order-fills-heading">Fills</h3>
        <FillsTable fills={data.fills} />
      </section>
      <section aria-labelledby="order-ledger-heading">
        <h3 className="orders-section-title" id="order-ledger-heading">Ledger entries</h3>
        <LedgerTable ledger={data.ledger} />
      </section>
      <section aria-labelledby="order-timeline-heading">
        <h3 className="orders-section-title" id="order-timeline-heading">Recorded events</h3>
        <EventLog events={data.events} />
      </section>
    </>
  );
}

function ReplayPanel({ orderId }: { orderId: string }) {
  const { token } = useAuth();
  const [frameIndex, setFrameIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const replay = useQuery({
    queryKey: ["orders", orderId, "replay"],
    queryFn: () => apiRequest(
      `/api/v1/orders/${encodeURIComponent(orderId)}/replay`,
      OrderReplayResponseSchema,
      token ?? undefined
    ),
    enabled: token !== null
  });
  const frames = replay.data?.frames ?? [];
  const currentFrame = frames[frameIndex];

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setFrameIndex((current) => {
        if (current + 1 >= frames.length - 1) {
          setPlaying(false);
          return Math.max(frames.length - 1, 0);
        }
        return current + 1;
      });
    }, 900);
    return () => window.clearInterval(timer);
  }, [frames.length, playing]);

  useEffect(() => {
    setFrameIndex(-1);
    setPlaying(false);
  }, [orderId]);

  if (replay.isPending) return <p className="orders-panel-message" role="status">Loading portfolio replay…</p>;
  if (replay.error instanceof Error) {
    return <p className="orders-panel-message is-error" role="alert">Portfolio replay could not be loaded: {replay.error.message}</p>;
  }

  const step = (direction: -1 | 1) => {
    setPlaying(false);
    setFrameIndex((current) => Math.min(Math.max(current + direction, -1), frames.length - 1));
  };

  return (
    <section aria-label="Portfolio replay" className="orders-replay">
      <div className="orders-replay-heading">
        <div><p className="workspace-eyebrow">Portfolio replay</p><h3>State after each event</h3></div>
        <span>{frames.length === 0 ? "No frames" : `${Math.max(frameIndex + 1, 0)} / ${frames.length}`}</span>
      </div>
      <div className="orders-replay-controls">
        <button aria-label="Previous replay step" disabled={frameIndex < 0 || playing} onClick={() => step(-1)} type="button">Previous</button>
        <button
          aria-label={playing ? "Pause replay" : "Play replay"}
          disabled={frames.length === 0}
          onClick={() => {
            if (playing) {
              setPlaying(false);
            } else {
              if (frameIndex >= frames.length - 1) setFrameIndex(-1);
              setPlaying(true);
            }
          }}
          type="button"
        >{playing ? "Pause" : "Play"}</button>
        <button aria-label="Next replay step" disabled={frameIndex >= frames.length - 1 || playing || frames.length === 0} onClick={() => step(1)} type="button">Next</button>
      </div>
      {currentFrame === undefined ? (
        <p className="orders-replay-empty">Choose Play or Next to step through the recorded account events.</p>
      ) : (
        <>
          <div aria-live="polite" className="orders-replay-state">
            <p className="workspace-eyebrow">{currentFrame.message}</p>
            <time dateTime={currentFrame.createdAt}>{new Date(currentFrame.createdAt).toLocaleString()}</time>
            <div className="orders-replay-cash"><span>Cash balance</span><strong>{formatPaise(currentFrame.cashBalancePaise)}</strong></div>
            <h4>Holdings after event</h4>
            {currentFrame.holdings.length === 0 ? <p>No holdings</p> : (
              <ul>
                {currentFrame.holdings.map((holding) => (
                  <li key={holding.symbol}><span>{holding.symbol} · {holding.quantity.toLocaleString("en-IN")} shares</span><strong>Avg {formatPaise(holding.averageCostPaise)}</strong></li>
                ))}
              </ul>
            )}
          </div>
          <input
            aria-label="Replay progress"
            className="orders-replay-progress"
            max={Math.max(frames.length - 1, 0)}
            min={-1}
            onChange={(event) => { setPlaying(false); setFrameIndex(Number(event.target.value)); }}
            type="range"
            value={frameIndex}
          />
        </>
      )}
    </section>
  );
}

function OrderDetails({ order }: { order: OrderResponse }) {
  return (
    <div className="orders-detail-content">
      <dl className="orders-detail-summary">
        <div><dt>Symbol</dt><dd>{order.symbol}</dd></div>
        <div><dt>Side</dt><dd>{order.side.toUpperCase()}</dd></div>
        <div><dt>Type</dt><dd>{order.type.toUpperCase()}</dd></div>
        <div><dt>Status</dt><dd><Badge tone={getStatusTone(order.status)}>{order.status.replaceAll("_", " ")}</Badge></dd></div>
        <div><dt>Quantity</dt><dd>{order.quantity.toLocaleString("en-IN")}</dd></div>
        <div><dt>Filled</dt><dd>{order.filledQuantity.toLocaleString("en-IN")}</dd></div>
        {order.limitPricePaise !== null && <div><dt>Limit price</dt><dd>{formatPaise(order.limitPricePaise)}</dd></div>}
        <div><dt>Placed</dt><dd><time dateTime={order.createdAt}>{formatTime(order.createdAt)}</time></dd></div>
        <div><dt>Order ID</dt><dd className="orders-id">{order.id}</dd></div>
      </dl>
      {order.status === "rejected" && <OrderRejectionAssistant orderId={order.id} />}
      <OrderInvestigation orderId={order.id} />
      <ReplayPanel key={order.id} orderId={order.id} />
    </div>
  );
}

function OrderRejectionAssistant({ orderId }: { orderId: string }) {
  const { token } = useAuth();
  const explanation = useMutation({
    mutationFn: () => apiRequest("/api/ai/order-explain", AiOrderExplainResponseSchema, token ?? undefined, {
      method: "POST",
      body: JSON.stringify({ orderId })
    })
  });
  return <section aria-labelledby="order-rejection-assistant-heading" className="orders-rejection-assistant">
    <div><h3 id="order-rejection-assistant-heading">Explain this rejection</h3>
      <p>Explanation uses the recorded risk decision and a current account-metrics snapshot.</p>
    </div>
    <p className="orders-rejection-disclaimer">Educational only. This explanation does not change the decision, recommend a trade, or provide financial advice.</p>
    {explanation.error instanceof Error && <p role="alert">Rejection explanation could not be loaded: {explanation.error.message}</p>}
    {explanation.data !== undefined ? <div aria-live="polite">
      <p>{explanation.data.explanation}</p>
      <ul>{explanation.data.highlights.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
      <dl className="orders-rejection-metrics">
        <div><dt>Current equity</dt><dd>{formatPaise(explanation.data.metrics.totalEquityPaise)}</dd></div>
        <div><dt>Realized P&amp;L</dt><dd>{formatSignedPaise(explanation.data.metrics.realizedPnlPaise)}</dd></div>
        <div><dt>Unrealized P&amp;L</dt><dd>{formatSignedPaise(explanation.data.metrics.unrealizedPnlPaise)}</dd></div>
        <div><dt>Rule at rejection</dt><dd>{explanation.data.rejection.rule.replaceAll("_", " ")}</dd></div>
      </dl>
      <p className="orders-rejection-disclaimer">{explanation.data.disclaimer} {explanation.data.source === "template" ? "Deterministic explanation" : "Local model explanation"}.</p>
    </div> : explanation.isPending ? <p role="status">Preparing explanation from recorded order and account data…</p> :
      explanation.error === null && <p>Request an explanation of the recorded rejection and portfolio figures.</p>}
    <button disabled={token === null || explanation.isPending} onClick={() => explanation.mutate()} type="button">
      {explanation.isPending ? "Explaining…" : explanation.data === undefined ? "Explain rejection" : "Refresh explanation"}
    </button>
  </section>;
}

export function OrdersPage() {
  const { token } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const statusValue = searchParams.get("status") ?? "";
  const sideValue = searchParams.get("side") ?? "";
  const symbolValue = searchParams.get("symbol") ?? "";
  const dateValue = searchParams.get("date") ?? "";
  const page = readPage(searchParams);
  const [selectedOrder, setSelectedOrder] = useState<OrderResponse | null>(null);

  const filterResult = useMemo(() => OrdersQuerySchema.safeParse({
    limit: pageSize,
    offset: page * pageSize,
    ...(statusValue === "" ? {} : { status: statusValue }),
    ...(sideValue === "" ? {} : { side: sideValue }),
    ...(symbolValue.trim() === "" ? {} : { symbol: symbolValue.trim().toUpperCase() }),
    ...(dateValue === "" ? {} : { date: dateValue })
  }), [dateValue, page, sideValue, statusValue, symbolValue]);
  const filters = filterResult.success ? filterResult.data : null;
  const ordersQuery = useQuery({
    queryKey: ["orders", "workspace", filters],
    queryFn: () => {
      if (filters === null) {
        throw new Error("One or more order filters in the URL are invalid.");
      }
      const query = new URLSearchParams({
        limit: String(filters.limit),
        offset: String(filters.offset)
      });
      if (filters.status !== undefined) query.set("status", filters.status);
      if (filters.side !== undefined) query.set("side", filters.side);
      if (filters.symbol !== undefined) query.set("symbol", filters.symbol);
      if (filters.date !== undefined) query.set("date", filters.date);
      return apiRequest(`/api/v1/orders?${query}`, PaginatedOrdersResponseSchema, token ?? undefined);
    },
    enabled: token !== null && filters !== null,
    placeholderData: (previous) => previous
  });
  const cancelOrder = useMutation({
    mutationFn: (id: string) => apiRequest(
      `/api/v1/orders/${encodeURIComponent(id)}/cancel`,
      CancelOrderResponseSchema,
      token ?? undefined,
      { method: "POST" }
    ),
    onSuccess: async (_result, id) => {
      setSelectedOrder((current) => current?.id === id ? { ...current, status: "cancelled" } : current);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["orders"] }),
        queryClient.invalidateQueries({ queryKey: ["portfolio"] })
      ]);
    }
  });

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value === "") next.delete(key);
    else next.set(key, value);
    next.delete("page");
    setSearchParams(next);
  };
  const orders = ordersQuery.data?.orders ?? [];
  const pagination = ordersQuery.data?.pagination;
  const columns: DataTableColumn<OrderResponse>[] = [
    {
      key: "createdAt",
      header: "Placed",
      sortable: true,
      value: (order) => Date.parse(order.createdAt),
      render: (order) => <time dateTime={order.createdAt}>{new Date(order.createdAt).toLocaleString()}</time>
    },
    { key: "symbol", header: "Symbol", sortable: true, value: (order) => order.symbol, render: (order) => <strong className="orders-symbol">{order.symbol}</strong> },
    { key: "side", header: "Side", sortable: true, value: (order) => order.side, render: (order) => <span className={order.side === "buy" ? "orders-buy" : "orders-sell"}>{order.side.toUpperCase()}</span> },
    { key: "type", header: "Type", value: (order) => order.type.toUpperCase() },
    { key: "quantity", header: "Qty", sortable: true, value: (order) => order.quantity, render: (order) => order.quantity.toLocaleString("en-IN") },
    { key: "filled", header: "Filled", value: (order) => order.filledQuantity, render: (order) => order.filledQuantity.toLocaleString("en-IN") },
    { key: "price", header: "Limit", render: (order) => order.limitPricePaise === null ? "Market" : formatPaise(order.limitPricePaise) },
    { key: "status", header: "Status", value: (order) => order.status, render: (order) => <Badge tone={getStatusTone(order.status)}>{order.status.replaceAll("_", " ")}</Badge> },
    {
      key: "actions",
      header: "Actions",
      render: (order) => order.status === "open" || order.status === "partially_filled" ? (
        <button
          aria-label={`Cancel ${order.symbol} order`}
          className="orders-cancel-button"
          disabled={cancelOrder.isPending && cancelOrder.variables === order.id}
          onClick={(event) => { event.stopPropagation(); cancelOrder.mutate(order.id); }}
          type="button"
        >{cancelOrder.isPending && cancelOrder.variables === order.id ? "Cancelling…" : "Cancel"}</button>
      ) : "—"
    }
  ];

  return (
    <div className="orders-workspace">
      <header className="orders-page-heading">
        <div><p className="workspace-eyebrow">Your trading activity</p><h2>Orders</h2><p>Filter orders, inspect the decision trail, and replay portfolio changes.</p></div>
      </header>
      <section aria-label="Filter orders" className="workspace-panel orders-filter-panel">
        <label><span>Status</span>
          <select aria-label="Filter by status" onChange={(event) => setFilter("status", event.target.value)} value={statusValue}>
            <option value="">All statuses</option>
            {orderStatuses.map((status) => <option key={status} value={status}>{status.replaceAll("_", " ")}</option>)}
          </select>
        </label>
        <label><span>Side</span>
          <select aria-label="Filter by side" onChange={(event) => setFilter("side", event.target.value)} value={sideValue}>
            <option value="">Buy and sell</option><option value="buy">Buy</option><option value="sell">Sell</option>
          </select>
        </label>
        <label><span>Symbol</span>
          <input aria-label="Filter by symbol" onChange={(event) => setFilter("symbol", event.target.value)} placeholder="e.g. ALFA" type="search" value={symbolValue} />
        </label>
        <label><span>Date</span>
          <input aria-label="Filter by date" onChange={(event) => setFilter("date", event.target.value)} type="date" value={dateValue} />
        </label>
        <button className="orders-reset-button" disabled={searchParams.size === 0} onClick={() => setSearchParams(new URLSearchParams())} type="button">Clear filters</button>
      </section>

      {!filterResult.success ? <p className="orders-panel-message is-error" role="alert">One or more order filters in the URL are invalid.</p> :
        ordersQuery.isPending ? <p className="orders-panel-message" role="status">Loading orders…</p> :
        ordersQuery.error instanceof Error ? <p className="orders-panel-message is-error" role="alert">Orders could not be loaded: {ordersQuery.error.message}</p> : null}
      {cancelOrder.error instanceof Error && <p className="orders-panel-message is-error" role="alert">Order could not be cancelled: {cancelOrder.error.message}</p>}
      {ordersQuery.data !== undefined && pagination !== undefined && (
        <section aria-label="Order history" className="workspace-panel orders-table-panel">
          {orders.length === 0 ? (
            <p className="orders-panel-message">No orders match these filters.</p>
          ) : (
            <DataTable
              columns={columns}
              data={orders}
              emptyDescription="Try changing the order filters."
              emptyTitle="No matching orders"
              getRowKey={(order) => order.id}
              onPageChange={(nextPage) => {
                const next = new URLSearchParams(searchParams);
                if (nextPage === 0) next.delete("page");
                else next.set("page", String(nextPage));
                setSearchParams(next);
              }}
              onRowClick={setSelectedOrder}
              pageIndex={page}
              pageSize={pageSize}
              totalCount={pagination.total}
            />
          )}
          <p className="orders-table-hint">Select an order row to investigate its decision trail, fills, ledger effects and replay.</p>
        </section>
      )}

      <Modal open={selectedOrder !== null} onClose={() => setSelectedOrder(null)} title={selectedOrder === null ? "Order details" : `${selectedOrder.symbol} order`}>
        {selectedOrder !== null && <OrderDetails order={selectedOrder} />}
      </Modal>
    </div>
  );
}
