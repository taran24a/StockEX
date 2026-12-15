import { PortfolioAnalyticsResponseSchema } from "@tradewise/shared";
import type { PortfolioAnalyticsTrade } from "@tradewise/shared";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "./api";
import { useAuth } from "./auth";
import { formatPaise } from "./format";

function Metric({ label, value, tone }: { label: string; value: string; tone?: "gain" | "loss" }) {
  return (
    <div className="analytics-metric">
      <span>{label}</span>
      <strong className={tone === undefined ? "" : `is-${tone}`}>{value}</strong>
    </div>
  );
}

function TradeSummary({ title, trade }: {
  title: string;
  trade: PortfolioAnalyticsTrade | null;
}) {
  return (
    <article className="analytics-trade">
      <h4>{title}</h4>
      {trade === null ? <p>No closed fills to show yet.</p> : (
        <>
          <strong className={trade.realizedPnlPaise >= 0 ? "is-gain" : "is-loss"}>
            {trade.realizedPnlPaise > 0 ? "+" : ""}{formatPaise(trade.realizedPnlPaise)}
          </strong>
          <p>{trade.symbol} · {trade.quantity.toLocaleString("en-IN")} {trade.quantity === 1 ? "share" : "shares"}</p>
          <time dateTime={trade.executedAt}>{new Date(trade.executedAt).toLocaleString()}</time>
        </>
      )}
    </article>
  );
}

function loadAnalytics(token: string) {
  return apiRequest("/api/v1/portfolio/analytics", PortfolioAnalyticsResponseSchema, token);
}

export function AnalyticsPage() {
  const { token } = useAuth();
  const analytics = useQuery({
    queryKey: ["portfolio", "analytics"],
    queryFn: () => loadAnalytics(token!),
    enabled: token !== null
  });

  return (
    <div className="analytics-page">
      <header className="workspace-page-heading">
        <p className="workspace-eyebrow">Results and trade history</p>
        <h2>Analytics</h2>
        <p>Review realized results, current open-position gains and losses, and closed-fill outcomes.</p>
      </header>

      {token === null ? <p className="workspace-error" role="alert">Your session is unavailable. Sign in again to view analytics.</p> :
        analytics.isPending ? <p className="workspace-panel-state" role="status">Loading account analytics…</p> :
          analytics.error instanceof Error ? <p className="workspace-error" role="alert">Analytics could not be loaded: {analytics.error.message}</p> :
            analytics.data === undefined ? <p className="workspace-error" role="alert">Analytics data is unavailable.</p> : (
              <>
                <section aria-label="Portfolio performance" className="workspace-panel analytics-panel">
                  <div className="analytics-metrics">
                    <Metric label="Realized P&L" tone={analytics.data.realizedPnlPaise > 0 ? "gain" : analytics.data.realizedPnlPaise < 0 ? "loss" : undefined} value={`${analytics.data.realizedPnlPaise > 0 ? "+" : ""}${formatPaise(analytics.data.realizedPnlPaise)}`} />
                    <Metric label="Unrealized P&L" tone={analytics.data.unrealizedPnlPaise > 0 ? "gain" : analytics.data.unrealizedPnlPaise < 0 ? "loss" : undefined} value={`${analytics.data.unrealizedPnlPaise > 0 ? "+" : ""}${formatPaise(analytics.data.unrealizedPnlPaise)}`} />
                    <Metric label="Combined P&L" tone={analytics.data.totalPnlPaise > 0 ? "gain" : analytics.data.totalPnlPaise < 0 ? "loss" : undefined} value={`${analytics.data.totalPnlPaise > 0 ? "+" : ""}${formatPaise(analytics.data.totalPnlPaise)}`} />
                    <Metric label="Win rate" value={`${analytics.data.winRatePct.toFixed(2)}%`} />
                  </div>
                  <p className="analytics-trade-counts">
                    {analytics.data.closedTradeCount} closed fills · {analytics.data.winningTradeCount} profitable · {analytics.data.losingTradeCount} loss-making · {analytics.data.breakevenTradeCount} break-even
                  </p>
                </section>

                <section aria-label="Best and worst closed fills" className="workspace-panel analytics-panel">
                  <div className="analytics-trade-pair">
                    <TradeSummary title="Best realized fill" trade={analytics.data.bestTrade} />
                    <TradeSummary title="Worst realized fill" trade={analytics.data.worstTrade} />
                  </div>
                </section>

                <details className="analytics-methodology">
                  <summary>How these figures are calculated</summary>
                  <ul>
                    <li>Realized P&L is summed from persisted `trade_credit` ledger rows linked to fills.</li>
                    <li>Unrealized P&L is the current stored market price minus average cost, multiplied by each open holding.</li>
                    <li>Win rate is profitable closed fills divided by all closed fills. Break-even fills stay in the denominator.</li>
                    <li>Best and worst fills rank each closed fill by its ledger realized P&L. Separately recorded fees are not subtracted here.</li>
                  </ul>
                </details>
              </>
            )}
    </div>
  );
}

export default AnalyticsPage;
