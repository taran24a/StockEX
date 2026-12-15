import { CreateWatchlistPriceAlertRequestSchema, WatchlistPriceAlertSchema, WatchlistPriceAlertsResponseSchema, type WatchlistDetail } from "@tradewise/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiRequest } from "./api";
import { formatPaise } from "./format";

function priceToPaise(value: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const paise = BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0");
  return paise > 0n && paise <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(paise) : null;
}

export function WatchlistAlerts({ watchlists, token }: { watchlists: WatchlistDetail[]; token: string | null }) {
  const client = useQueryClient();
  const [watchlistId, setWatchlistId] = useState(watchlists[0]?.id ?? "");
  const [symbol, setSymbol] = useState("");
  const [condition, setCondition] = useState<"above" | "below">("above");
  const [price, setPrice] = useState("");
  const alerts = useQuery({
    queryKey: ["watchlist-alerts"],
    queryFn: () => apiRequest("/api/watchlists/alerts", WatchlistPriceAlertsResponseSchema, token ?? undefined),
    enabled: token !== null
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["watchlist-alerts"] });
  const create = useMutation({
    mutationFn: () => {
      const targetPricePaise = priceToPaise(price);
      if (!targetPricePaise) throw new Error("Enter a valid positive price with up to two decimal places.");
      const body = CreateWatchlistPriceAlertRequestSchema.parse({ symbol, condition, targetPricePaise });
      return apiRequest(`/api/watchlists/${watchlistId}/alerts`, WatchlistPriceAlertSchema, token ?? undefined, { method: "POST", body: JSON.stringify(body) });
    },
    onSuccess: async () => { setPrice(""); await refresh(); }
  });
  const change = useMutation({
    mutationFn: ({ watchlistId: listId, id, enabled }: { watchlistId: string; id: string; enabled: boolean }) =>
      apiRequest(`/api/watchlists/${listId}/alerts/${id}`, WatchlistPriceAlertSchema, token ?? undefined, { method: "PATCH", body: JSON.stringify({ enabled }) }),
    onSuccess: refresh
  });
  const remove = useMutation({
    mutationFn: async ({ watchlistId: listId, id }: { watchlistId: string; id: string }) => {
      const response = await fetch(`/api/watchlists/${listId}/alerts/${id}`, { method: "DELETE", headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
    },
    onSuccess: refresh
  });
  const selected = watchlists.find((list) => list.id === watchlistId);
  return <section className="workspace-panel watchlist-alerts" aria-labelledby="watchlist-alerts-heading">
    <div className="market-panel-heading"><div><p className="workspace-eyebrow">Simulated market feed</p><h2 id="watchlist-alerts-heading">Watchlist price alerts</h2></div></div>
    <p>One-time alerts trigger when a simulated quote reaches your threshold.</p>
    {watchlists.length === 0 ? <p role="status">Add an instrument to a watchlist before creating an alert.</p> : <form className="watchlist-alert-form" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
      <label>Watchlist<select aria-label="Watchlist" value={watchlistId} onChange={(event) => { setWatchlistId(event.target.value); setSymbol(""); }}>
        {watchlists.map((list) => <option key={list.id} value={list.id}>{list.name}</option>)}
      </select></label>
      <label>Instrument<select aria-label="Instrument" required value={symbol} onChange={(event) => setSymbol(event.target.value)}>
        <option value="">Choose an instrument</option>{selected?.instruments.map((item) => <option key={item.symbol} value={item.symbol}>{item.symbol} · {item.name}</option>)}
      </select></label>
      <label>Condition<select aria-label="Condition" value={condition} onChange={(event) => setCondition(event.target.value as "above" | "below")}><option value="above">At or above</option><option value="below">At or below</option></select></label>
      <label>Target price (₹)<input aria-label="Target price (₹)" inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} placeholder="125.00" required /></label>
      <button type="submit" disabled={create.isPending || !symbol || priceToPaise(price) === null}>{create.isPending ? "Creating…" : "Create alert"}</button>
    </form>}
    {create.error instanceof Error && <p role="alert">{create.error.message}</p>}
    {(change.error instanceof Error || remove.error instanceof Error) && <p role="alert">{(change.error ?? remove.error)?.message ?? "Alert could not be updated."}</p>}
    {alerts.isPending ? <p role="status">Loading alerts…</p> : alerts.error instanceof Error ? <p role="alert">Alerts could not be loaded: {alerts.error.message}</p> : (alerts.data?.alerts ?? []).length === 0 ? <p role="status">No price alerts yet.</p> : <ul className="watchlist-alert-list">{(alerts.data?.alerts ?? []).map((alert) => <li key={alert.id}>
      <div><strong>{alert.symbol}</strong><span>{alert.condition === "above" ? "At or above" : "At or below"} {formatPaise(alert.targetPricePaise)} · {alert.watchlistName}</span>
        {alert.triggeredAt && <span>Triggered at {formatPaise(alert.triggeredPricePaise!)} on {new Date(alert.triggeredAt).toLocaleString()}</span>}
        <span>{alert.triggeredAt ? "Triggered" : alert.enabled ? "Enabled" : "Disabled"}</span></div>
      <div><button type="button" disabled={alert.triggeredAt !== null || change.isPending} onClick={() => change.mutate({ watchlistId: alert.watchlistId, id: alert.id, enabled: !alert.enabled })}>{alert.enabled ? "Disable" : "Enable"}</button>
        <button type="button" disabled={remove.isPending} onClick={() => remove.mutate({ watchlistId: alert.watchlistId, id: alert.id })}>Delete</button></div>
    </li>)}</ul>}
  </section>;
}
