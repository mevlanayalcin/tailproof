"use client";

import React, { useEffect, useRef } from "react";
import { createChart, ColorType, LineStyle, type Time } from "lightweight-charts";
import type { EquityPoint } from "@/lib/quant/backtest";

export function EquityChart({
  survivors,
  fullUniverse,
  height = 290,
}: {
  survivors: EquityPoint[];
  fullUniverse: EquityPoint[];
  height?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || (survivors.length === 0 && fullUniverse.length === 0)) return;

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
      rightPriceScale: { borderColor: "#1d2634" },
      timeScale: { borderColor: "#1d2634", timeVisible: true },
    });

    const dedupe = (pts: EquityPoint[]) => {
      const m = new Map<number, EquityPoint>();
      for (const p of pts) m.set(p.time, p);
      return Array.from(m.values()).sort((a, b) => a.time - b.time);
    };

    const survClean = dedupe(survivors);
    const fullClean = dedupe(fullUniverse);

    if (survClean.length > 0) {
      const sLine = chart.addLineSeries({
        color: "#f59e0b",
        lineWidth: 2,
        lineStyle: LineStyle.Dashed,
        title: "Survivors Only (Biased)",
      });
      sLine.setData(survClean.map((p) => ({ time: p.time as Time, value: p.equityUsd })));
    }

    if (fullClean.length > 0) {
      const fLine = chart.addAreaSeries({
        lineColor: "#38bdf8",
        topColor: "rgba(56, 189, 248, 0.22)",
        bottomColor: "rgba(56, 189, 248, 0.01)",
        lineWidth: 2,
        title: "Observed Cohort (Incl. Decayed)",
      });
      fLine.setData(fullClean.map((p) => ({ time: p.time as Time, value: p.equityUsd })));
    }

    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      if (containerRef.current) chart.applyOptions({ width: containerRef.current.clientWidth });
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [survivors, fullUniverse, height]);

  return <div ref={containerRef} className="w-full" />;
}
