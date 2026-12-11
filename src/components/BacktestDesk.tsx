"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { Play, AlertTriangle, TrendingDown, Layers } from "lucide-react";
import type { ApiAuditEntry } from "@/lib/coingecko/types";
import type { SurvivorshipComparison } from "@/lib/quant/backtest";
import type { CandlePoint } from "@/lib/quant/execution";
import { EquityChart } from "./EquityChart";
import { CandleChart, type ChartMarker } from "./CandleChart";
import { fmtBps, fmtPct, fmtUsd, shortAddr } from "@/lib/format";

interface BacktestPayload {
  universe: Array<{
    poolAddress: string;
    poolName: string;
    dex: string;
    isDecayed: boolean;
    reserveUsd: number;
    candleCount: number;
    periodReturnPct: number;
  }>;
  poolCandles: Record<string, CandlePoint[]>;
  comparison: SurvivorshipComparison;
  auditTrail: ApiAuditEntry[];
}

export function BacktestDesk({
  onAuditEntries,
}: {
  onAuditEntries: (entries: ApiAuditEntry[]) => void;
}) {
  const [strategy, setStrategy] = useState<"momentum_breakout" | "mean_reversion" | "volume_surge">(
    "momentum_breakout"
  );
  const [capital, setCapital] = useState(25000);
  const [posSize, setPosSize] = useState(18);
  const [tp, setTp] = useState(18);
  const [sl, setSl] = useState(10);
  const [dexFeeBps, setDexFeeBps] = useState(25);
  const [priorityFee, setPriorityFee] = useState(0.35);
  const [timeframe, setTimeframe] = useState<"hour" | "day">("hour");
  const [enforceLiqCap, setEnforceLiqCap] = useState(false);

  const [data, setData] = useState<BacktestPayload | null>(null);
  const [selectedPool, setSelectedPool] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const runTest = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/backtest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          initialCapitalUsd: capital,
          positionSizePct: posSize,
          strategy,
          lookbackBars: 8,
          takeProfitPct: tp,
          stopLossPct: sl,
          dexFeeBps,
          priorityFeeUsd: priorityFee,
          maxHoldBars: 24,
          timeframe,
          survivorCount: 5,
          includeDecayedCount: 4,
          maxPoolParticipationPct: enforceLiqCap ? 5 : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setData(json);
      if (json.universe?.length > 0) {
        const decayed = json.universe.find((u: { isDecayed: boolean }) => u.isDecayed);
        setSelectedPool(decayed?.poolAddress ?? json.universe[0].poolAddress);
      }
      if (json.auditTrail) onAuditEntries(json.auditTrail);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backtest failed");
    } finally {
      setLoading(false);
    }
  }, [capital, posSize, strategy, tp, sl, dexFeeBps, priorityFee, timeframe, enforceLiqCap, onAuditEntries]);

  useEffect(() => {
    runTest();
  }, [runTest]);

  const selectedCandles = useMemo(() => {
    if (!data || !selectedPool) return [];
    return data.poolCandles[selectedPool] ?? [];
  }, [data, selectedPool]);

  const selectedMarkers = useMemo<ChartMarker[]>(() => {
    if (!data || !selectedPool) return [];
    const ms: ChartMarker[] = [];
    for (const tr of data.comparison.fullUniverse.trades) {
      if (tr.poolAddress !== selectedPool) continue;
      ms.push({
        time: tr.entryTime,
        position: "belowBar",
        color: "#10b981",
        shape: "arrowUp",
        text: "IN",
      });
      ms.push({
        time: tr.exitTime,
        position: "aboveBar",
        color: tr.netPnlUsd >= 0 ? "#38bdf8" : "#ef4444",
        shape: "arrowDown",
        text: tr.exitReason === "LIQUIDITY_COLLAPSE" ? "RUG" : tr.exitReason === "MAX_HOLD" ? "TIME" : tr.exitReason === "TAKE_PROFIT" ? "TP" : tr.exitReason === "STOP_LOSS" ? "SL" : "END",
      });
    }
    return ms;
  }, [data, selectedPool]);

  const cmp = data?.comparison;

  return (
    <div className="space-y-4">
      {/* Parameters Bar */}
      <div className="panel p-3.5">
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-9 gap-2.5 items-end">
          <div className="col-span-2">
            <label className="block text-[10px] uppercase text-slate-500 mb-1">Strategy Signal</label>
            <select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as typeof strategy)}
              className="w-full bg-[#090c10] border border-[#233044] rounded px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="momentum_breakout">Momentum Breakout (8-bar high)</option>
              <option value="mean_reversion">Mean Reversion (-6% below SMA)</option>
              <option value="volume_surge">Volume Surge (1.75x + green bar)</option>
            </select>
          </div>
          <div>
            <label className="block text-[10px] uppercase text-slate-500 mb-1">Capital ($)</label>
            <input
              type="number"
              value={capital}
              onChange={(e) => setCapital(Number(e.target.value) || 10000)}
              className="w-full bg-[#090c10] border border-[#233044] rounded px-2 py-1.5 text-xs font-mono-num text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase text-slate-500 mb-1">Size (%)</label>
            <input
              type="number"
              value={posSize}
              onChange={(e) => setPosSize(Number(e.target.value) || 15)}
              className="w-full bg-[#090c10] border border-[#233044] rounded px-2 py-1.5 text-xs font-mono-num text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase text-slate-500 mb-1">TP / SL (%)</label>
            <div className="flex gap-1">
              <input
                type="number"
                value={tp}
                onChange={(e) => setTp(Number(e.target.value) || 15)}
                className="w-1/2 bg-[#090c10] border border-[#233044] rounded px-1.5 py-1.5 text-xs font-mono-num text-emerald-300"
              />
              <input
                type="number"
                value={sl}
                onChange={(e) => setSl(Number(e.target.value) || 10)}
                className="w-1/2 bg-[#090c10] border border-[#233044] rounded px-1.5 py-1.5 text-xs font-mono-num text-red-300"
              />
            </div>
          </div>
          <div>
            <label className="block text-[10px] uppercase text-slate-500 mb-1">DEX Fee (bps)</label>
            <input
              type="number"
              value={dexFeeBps}
              onChange={(e) => setDexFeeBps(Number(e.target.value) || 25)}
              className="w-full bg-[#090c10] border border-[#233044] rounded px-2 py-1.5 text-xs font-mono-num text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase text-slate-500 mb-1">Prio Fee ($)</label>
            <input
              type="number"
              step="0.05"
              value={priorityFee}
              onChange={(e) => setPriorityFee(Number(e.target.value) || 0.25)}
              className="w-full bg-[#090c10] border border-[#233044] rounded px-2 py-1.5 text-xs font-mono-num text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[10px] uppercase text-slate-500 mb-1">Bar Interval</label>
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value as "hour" | "day")}
              className="w-full bg-[#090c10] border border-[#233044] rounded px-2 py-1.5 text-xs text-slate-100"
            >
              <option value="hour">1H (7d)</option>
              <option value="day">1D (168d)</option>
            </select>
          </div>
          <div>
            <button
              onClick={runTest}
              disabled={loading}
              className="w-full py-1.5 px-3 rounded bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Play className="w-3.5 h-3.5" />
              {loading ? "Running…" : "Run Backtest"}
            </button>
          </div>
        </div>
        <div className="mt-2.5 pt-2.5 border-t border-[#161e2b] flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="inline-flex items-center gap-2 text-slate-300 cursor-pointer font-mono-num">
            <input
              type="checkbox"
              checked={enforceLiqCap}
              onChange={(e) => setEnforceLiqCap(e.target.checked)}
              className="accent-sky-400"
            />
            Enforce TailProof Liquidity-Depth Cap (&le;5% of pool reserve per trade)
          </label>
          {cmp && (
            <button
              onClick={() => {
                const hdr = "pool,is_decayed,entry_ts,exit_ts,position_usd,entry_slip_bps,exit_slip_bps,gross_pnl_usd,friction_usd,net_pnl_usd,exit_reason";
                const rows = cmp.fullUniverse.trades.map((t) =>
                  [t.poolName, t.isDecayed, t.entryTime, t.exitTime, t.positionUsd.toFixed(2), t.entrySlippageBps.toFixed(1), t.exitSlippageBps.toFixed(1), t.grossPnlUsd.toFixed(2), t.totalFrictionUsd.toFixed(2), t.netPnlUsd.toFixed(2), t.exitReason].join(",")
                );
                const blob = new Blob([[hdr, ...rows].join("\n")], { type: "text/csv" });
                const a = document.createElement("a");
                a.href = URL.createObjectURL(blob);
                a.download = `tailproof-backtest-${strategy}.csv`;
                a.click();
              }}
              className="px-2.5 py-1 rounded border border-[#233044] bg-[#090c10] hover:border-sky-400 text-[11px] font-mono-num text-sky-300"
            >
              Export Backtest CSV
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-200 text-xs font-mono-num">
          {error}
        </div>
      )}

      {cmp && data && (
        <>
          {/* Survivorship Illusion Callout */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="panel p-3.5 border-amber-500/30">
              <div className="text-[11px] text-amber-300 uppercase tracking-wider flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" /> Survivorship Bias Illusion
              </div>
              <div className="mt-1 text-2xl font-bold font-mono-num text-amber-400">
                {fmtPct(cmp.survivorshipIllusionPct)}
              </div>
              <div className="text-[11px] font-mono-num text-slate-400">
                {fmtUsd(cmp.survivorshipIllusionUsd)} overstated return (survivorship bias spread)
              </div>
            </div>

            <div className="panel p-3.5">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                Observed Cohort Net Return
              </div>
              <div
                className={`mt-1 text-2xl font-bold font-mono-num ${
                  cmp.fullUniverse.netReturnPct >= 0 ? "text-emerald-400" : "text-red-400"
                }`}
              >
                {fmtPct(cmp.fullUniverse.netReturnPct)}
              </div>
              <div className="text-[11px] font-mono-num text-slate-500">
                Final {fmtUsd(cmp.fullUniverse.finalEquityUsd)} ({cmp.fullUniverse.tradeCount} trades)
              </div>
            </div>

            <div className="panel p-3.5">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider flex items-center gap-1">
                <TrendingDown className="w-3.5 h-3.5 text-red-400" /> AMM Slippage + Fee Drag
              </div>
              <div className="mt-1 text-2xl font-bold font-mono-num text-red-400">
                -{Math.abs(cmp.frictionDragPct).toFixed(2)}%
              </div>
              <div className="text-[11px] font-mono-num text-slate-500">
                {fmtUsd(cmp.fullUniverse.totalFrictionUsd)} friction · Avg {fmtBps(cmp.fullUniverse.avgSlippageBps, false)}
              </div>
            </div>

            <div className="panel p-3.5">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                Tail Risk (VaR / CVaR 95%)
              </div>
              <div className="mt-1 text-2xl font-bold font-mono-num text-slate-100">
                -{cmp.fullUniverse.var95Pct.toFixed(2)}%{" "}
                <span className="text-sm text-red-400">/ -{cmp.fullUniverse.cvar95Pct.toFixed(2)}%</span>
              </div>
              <div className="text-[11px] font-mono-num text-slate-500">
                Max DD -{cmp.fullUniverse.maxDrawdownPct.toFixed(2)}% · Sharpe {cmp.fullUniverse.sharpeRatio.toFixed(2)}
              </div>
            </div>
          </div>

          {/* Equity Curve + Side-by-Side Quant Scorecard */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="panel lg:col-span-7 p-3.5">
              <div className="flex items-center justify-between mb-2">
                <div>
                  <h3 className="text-xs font-semibold text-slate-100">
                    Equity Curve: Survivors-Only (Dashed Amber) vs. Observed Cohort incl. Decayed (Blue)
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono-num">
                    Live CoinGecko Solana pool OHLCV + x*y=k AMM impact calibrated from pool reserves
                  </p>
                </div>
              </div>
              <EquityChart
                survivors={cmp.survivorsOnly.equityCurve}
                fullUniverse={cmp.fullUniverse.equityCurve}
                height={290}
              />
            </div>

            <div className="panel lg:col-span-5 p-3.5">
              <h3 className="text-xs font-semibold text-slate-100 mb-2">
                Quantitative Risk & Attribution Comparison
              </h3>
              <table className="w-full text-xs font-mono-num">
                <thead className="text-[10px] uppercase text-slate-500 border-b border-[#1d2634]">
                  <tr>
                    <th className="py-1.5 text-left">Metric</th>
                    <th className="py-1.5 text-right text-amber-300">Survivors Only</th>
                    <th className="py-1.5 text-right text-sky-300">Observed Cohort</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#161e2b]">
                  {[
                    ["Pools (Decayed)", `${cmp.survivorsOnly.poolCount} (0)`, `${cmp.fullUniverse.poolCount} (${cmp.fullUniverse.decayedPoolCount})`],
                    ["Net Return", fmtPct(cmp.survivorsOnly.netReturnPct), fmtPct(cmp.fullUniverse.netReturnPct)],
                    ["Gross Return (0 friction)", fmtPct(cmp.survivorsOnly.grossReturnPct), fmtPct(cmp.fullUniverse.grossReturnPct)],
                    ["Win Rate", `${cmp.survivorsOnly.winRatePct.toFixed(1)}%`, `${cmp.fullUniverse.winRatePct.toFixed(1)}%`],
                    ["Max Drawdown", `-${cmp.survivorsOnly.maxDrawdownPct.toFixed(2)}%`, `-${cmp.fullUniverse.maxDrawdownPct.toFixed(2)}%`],
                    ["Sharpe / Sortino", `${cmp.survivorsOnly.sharpeRatio.toFixed(2)} / ${cmp.survivorsOnly.sortinoRatio.toFixed(2)}`, `${cmp.fullUniverse.sharpeRatio.toFixed(2)} / ${cmp.fullUniverse.sortinoRatio.toFixed(2)}`],
                    ["Profit Factor", cmp.survivorsOnly.profitFactor.toFixed(2), cmp.fullUniverse.profitFactor.toFixed(2)],
                    ["Avg AMM Slippage", fmtBps(cmp.survivorsOnly.avgSlippageBps, false), fmtBps(cmp.fullUniverse.avgSlippageBps, false)],
                    ["CVaR (95% Tail)", `-${cmp.survivorsOnly.cvar95Pct.toFixed(2)}%`, `-${cmp.fullUniverse.cvar95Pct.toFixed(2)}%`],
                  ].map(([label, a, b]) => (
                    <tr key={label}>
                      <td className="py-1.5 text-slate-400">{label}</td>
                      <td className="py-1.5 text-right text-slate-200">{a}</td>
                      <td className="py-1.5 text-right font-semibold text-slate-100">{b}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Pool Universe Selector + Trade Inspection Candlestick Chart */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="panel lg:col-span-5 p-3.5">
              <h3 className="text-xs font-semibold text-slate-100 mb-2 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-sky-400" />
                Live Solana Pool Cohort (Click to Inspect OHLCV & Trades)
              </h3>
              <div className="space-y-1.5 max-h-[300px] overflow-y-auto pr-1">
                {data.universe.map((u) => (
                  <button
                    key={u.poolAddress}
                    onClick={() => setSelectedPool(u.poolAddress)}
                    className={`w-full text-left p-2 rounded border text-xs font-mono-num flex items-center justify-between transition ${
                      selectedPool === u.poolAddress
                        ? "border-sky-400/70 bg-sky-500/10"
                        : "border-[#1d2634] bg-[#090c10] hover:border-[#2b384c]"
                    }`}
                  >
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9px] font-semibold ${
                            u.isDecayed
                              ? "bg-red-500/20 text-red-300 border border-red-500/40"
                              : "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                          }`}
                        >
                          {u.isDecayed ? "DECAYED" : "ACTIVE"}
                        </span>
                        <span className="font-semibold text-slate-100">{u.poolName}</span>
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {u.dex} · {shortAddr(u.poolAddress)} · Reserve {fmtUsd(u.reserveUsd, true)} · {u.candleCount} bars
                      </div>
                    </div>
                    <div
                      className={`font-semibold ${
                        u.periodReturnPct >= 0 ? "text-emerald-400" : "text-red-400"
                      }`}
                    >
                      {fmtPct(u.periodReturnPct)}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="panel lg:col-span-7 p-3.5">
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-xs font-semibold text-slate-100">
                  Simulated Trade Replay:{" "}
                  <span className="text-sky-300 font-mono-num">
                    {data.universe.find((u) => u.poolAddress === selectedPool)?.poolName ?? "Select pool"}
                  </span>
                </h3>
                <span className="text-[11px] font-mono-num text-slate-500">
                  {selectedMarkers.length / 2} simulated round-trips
                </span>
              </div>
              <CandleChart candles={selectedCandles} markers={selectedMarkers} height={290} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
