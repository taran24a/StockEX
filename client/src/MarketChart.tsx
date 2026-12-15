import type { Candle } from "@tradewise/shared";
import {
  CandlestickSeries,
  ColorType,
  createChart,
  type UTCTimestamp
} from "lightweight-charts";
import { useEffect, useRef } from "react";

export function MarketChart({ candles }: { candles: Candle[] }) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const chart = createChart(container, {
      width: container.clientWidth || 600,
      height: 320,
      layout: { background: { type: ColorType.Solid, color: "#0d141b" }, textColor: "#96a5ae" },
      grid: { vertLines: { color: "#1b2930" }, horzLines: { color: "#1b2930" } },
      rightPriceScale: { borderColor: "#26343d" },
      timeScale: { borderColor: "#26343d", timeVisible: true, secondsVisible: false },
      crosshair: { vertLine: { color: "#648879" }, horzLine: { color: "#648879" } }
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#80d39b",
      downColor: "#e58b8e",
      borderVisible: false,
      wickUpColor: "#80d39b",
      wickDownColor: "#e58b8e",
      priceFormat: { type: "price", precision: 2, minMove: 0.01 }
    });
    series.setData(candles.map((candle) => ({
      time: Math.floor(Date.parse(candle.ts) / 1000) as UTCTimestamp,
      open: candle.openPaise / 100,
      high: candle.highPaise / 100,
      low: candle.lowPaise / 100,
      close: candle.closePaise / 100
    })));
    chart.timeScale().fitContent();
    const resizeObserver = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver((entries) => {
          const width = entries[0]?.contentRect.width;
          if (width !== undefined && width > 0) chart.applyOptions({ width });
        });
    resizeObserver?.observe(container);
    return () => {
      resizeObserver?.disconnect();
      chart.remove();
    };
  }, [candles]);

  return <div aria-label="Candlestick price chart" className="market-chart" ref={containerRef} role="img" />;
}
