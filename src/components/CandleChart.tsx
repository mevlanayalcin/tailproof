"use client";

import React, { useEffect, useRef } from "react";
import { createChart, ColorType, CrosshairMode, type AutoscaleInfo, type IChartApi, type Time } from "lightweight-charts";
import type { CandlePoint } from "@/lib/quant/execution";

export interface ChartMarker {
  time: number;
  position: "aboveBar" | "belowBar";
  color: string;
  shape: "arrowUp" | "arrowDown" | "circle";
  text: string;
}

export function CandleChart({
  candles,
  markers = [],
  height = 310,
}: {
  candles: CandlePoint[];
  markers?: ChartMarker[];
  height?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || candles.length === 0) return;

    const chart = createChart(el, {
      width: el.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: "#0f141c" },
        textColor: "#8c9bb0",
        fontFamily: "JetBrains Mono, monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "#17202e" },
        horzLines: { color: "#17202e" },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#1d2634", scaleMargins: { top: 0.14, bottom: 0.22 } },
      timeScale: { borderColor: "#1d2634", timeVisible: true, secondsVisible: false, rightOffset: 4 },
    });
    chartRef.current = chart;

    const minPositive = Math.min(...candles.map((c) => c.low).filter((x) => x > 0));
    const precision = minPositive < 0.001 ? 7 : minPositive < 1 ? 5 : 2;
    const minMove = 10 ** -precision;

    const candleSeries = chart.addCandlestickSeries({
      upColor: "#10b981",
      downColor: "#ef4444",
      borderVisible: false,
      wickUpColor: "#10b981",
      wickDownColor: "#ef4444",
      priceFormat: { type: "price", precision, minMove },
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const res = original();
        if (!res || !res.priceRange) return res;
        return {
          ...res,
          priceRange: {
            minValue: Math.max(0, res.priceRange.minValue),
            maxValue: res.priceRange.maxValue,
          },
        };
      },
    });

    const seen = new Set<number>();
    const cleanCandles = [...candles]
      .sort((a, b) => a.timestamp - b.timestamp)
      .filter((c) => {
        if (seen.has(c.timestamp)) return false;
        seen.add(c.timestamp);
        return true;
      });

    candleSeries.setData(
      cleanCandles.map((c) => ({
        time: c.timestamp as Time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
      }))
    );

    if (markers.length > 0 && cleanCandles.length > 0) {
      // Snap and aggregate markers per (candleTimestamp, position) so markers NEVER collide or overlap
      const buckets = new Map<string, { time: number; position: "aboveBar" | "belowBar"; items: ChartMarker[] }>();
      for (const m of markers) {
        let bestTs = cleanCandles[0].timestamp;
        let bestDist = Infinity;
        for (const c of cleanCandles) {
          const d = Math.abs(c.timestamp - m.time);
          if (d < bestDist) {
            bestDist = d;
            bestTs = c.timestamp;
          }
        }
        const key = `${bestTs}:${m.position}`;
        const bucket = buckets.get(key) ?? { time: bestTs, position: m.position, items: [] };
        bucket.items.push(m);
        buckets.set(key, bucket);
      }

      // Limit label density: keep at most 12 spaced markers so text stays ultra-legible
      const aggregated = Array.from(buckets.values())
        .sort((a, b) => a.time - b.time)
        .map((b) => {
          const first = b.items[0];
          const hasMev = b.items.some((x) => x.color === "#ef4444" && x.text.startsWith("MEV"));
          const label =
            b.items.length === 1
              ? first.text.slice(0, 12)
              : `${b.items.length}x ${first.position === "belowBar" ? "BUY" : "SELL"}`;
          return {
            time: b.time as Time,
            position: b.position,
            color: hasMev ? "#ef4444" : first.color,
            shape: first.shape,
            text: label,
          };
        });

      const step = aggregated.length > 14 ? Math.ceil(aggregated.length / 14) : 1;
      const spaced = aggregated.filter((_, i) => i % step === 0 || i === aggregated.length - 1);
      candleSeries.setMarkers(spaced);
    }

    const volumeSeries = chart.addHistogramSeries({
      color: "#263549",
      priceFormat: { type: "volume" },
      priceScaleId: "",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    volumeSeries.priceScale().applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });
    volumeSeries.setData(
      cleanCandles.map((c) => ({
        time: c.timestamp as Time,
        value: c.volumeUsd,
        color: c.close >= c.open ? "rgba(16,185,129,0.22)" : "rgba(239,68,68,0.22)",
      }))
    );

    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
    };
  }, [candles, markers, height]);

  if (candles.length === 0) {
    return (
      <div
        style={{ height }}
        className="flex items-center justify-center text-xs text-slate-500 font-mono-num"
      >
        No historical OHLCV bars available for this pool.
      </div>
    );
  }

  return <div ref={containerRef} className="w-full" />;
}
