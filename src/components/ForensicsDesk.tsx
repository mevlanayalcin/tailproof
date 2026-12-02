"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { Search, ShieldAlert, ExternalLink, RefreshCw, Activity } from "lucide-react";
import type { ApiAuditEntry } from "@/lib/coingecko/types";
import type { AuditedFill, CandlePoint, WalletForensicsSummary } from "@/lib/quant/execution";
import { WALLET_PRESETS } from "@/lib/solana/presets";
import { CandleChart, type ChartMarker } from "./CandleChart";
import { fmtBps, fmtPrice, fmtTime, fmtUsd, shortAddr } from "@/lib/format";

interface ForensicsPayload {
  wallet: string;
  solPriceUsd: number;
  pnl: {
    totalRealizedPnlUsd: number;
    totalUnrealizedPnlUsd: number;
    totalTokens: number;
    tokenStats: Array<{
      address: string;
      name: string;
      symbol: string;
      realizedPnlUsd: number;
      unrealizedPnlUsd: number;
    }>;
  } | null;
  summary: WalletForensicsSummary;
  fills: AuditedFill[];
  chartPool: string | null;
  chartCandles: CandlePoint[];
  auditTrail: ApiAuditEntry[];
}

export function ForensicsDesk({
  initialWallet,
  onAuditEntries,
  onInspectMint,
}: {
  initialWallet?: string;
  onAuditEntries: (entries: ApiAuditEntry[]) => void;
  onInspectMint: (mint: string) => void;
}) {
  const { publicKey } = useWallet();
  const [inputWallet, setInputWallet] = useState(initialWallet || WALLET_PRESETS[0].address);
  const [data, setData] = useState<ForensicsPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadWallet = useCallback(
    async (addr: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(`/api/forensics?wallet=${encodeURIComponent(addr.trim())}`);
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
        setData(json);
        if (json.auditTrail) onAuditEntries(json.auditTrail);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to audit wallet");
      } finally {
        setLoading(false);
      }
    },
    [onAuditEntries]
  );

  useEffect(() => {
    const target = initialWallet || WALLET_PRESETS[0].address;
    setInputWallet(target);
    loadWallet(target);
  }, [initialWallet, loadWallet]);

  const chartMarkers = useMemo<ChartMarker[]>(() => {
    if (!data?.chartPool) return [];
    return data.fills
      .filter((f) => f.poolAddress === data.chartPool)
      .map((f) => ({
        time: f.timestampSec,
        position: f.side === "buy" ? "belowBar" : "aboveBar",
        color:
          f.mevRiskFlag === "SANDWICH_LIKELY"
            ? "#ef4444"
            : f.side === "buy"
              ? "#10b981"
              : "#38bdf8",
        shape: f.side === "buy" ? "arrowUp" : "arrowDown",
        text:
          f.mevRiskFlag === "SANDWICH_LIKELY"
            ? "MEV"
            : f.side === "buy" ? "BUY" : "SELL",
      }));
  }, [data]);

  return (
    <div className="space-y-4">
      {/* Control Bar */}
      <div className="panel p-3.5 flex flex-col lg:flex-row lg:items-center gap-3 justify-between">
        <form
          className="flex flex-1 items-center gap-2 max-w-2xl"
          onSubmit={(e) => {
            e.preventDefault();
            loadWallet(inputWallet);
          }}
        >
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={inputWallet}
              onChange={(e) => setInputWallet(e.target.value)}
              placeholder="Paste any Solana mainnet wallet address (base58)…"
              className="w-full bg-[#090c10] border border-[#233044] rounded pl-8 pr-3 py-1.5 text-xs font-mono-num text-slate-100 placeholder:text-slate-600 focus:outline-none focus:border-sky-400"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="px-3.5 py-1.5 rounded bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            Audit Fills
          </button>
          {publicKey && (
            <button
              type="button"
              onClick={() => {
                const pk = publicKey.toBase58();
                setInputWallet(pk);
                loadWallet(pk);
              }}
              className="px-2.5 py-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 text-xs font-medium hover:bg-emerald-500/20"
            >
              My Wallet
            </button>
          )}
        </form>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-500 mr-1">Live presets:</span>
          {WALLET_PRESETS.map((p) => (
            <button
              key={p.address}
              onClick={() => {
                setInputWallet(p.address);
                loadWallet(p.address);
              }}
              className={`px-2.5 py-1 rounded text-[11px] border transition ${
                data?.wallet === p.address
                  ? "border-sky-400/60 bg-sky-500/15 text-sky-200"
                  : "border-[#1d2634] bg-[#090c10] text-slate-400 hover:text-slate-200 hover:border-[#2b384c]"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-200 text-xs font-mono-num">
          {error}
        </div>
      )}

      {loading && !data && (
        <div className="panel p-10 text-center text-xs font-mono-num text-slate-400">
          Pulling live Solana swap fills, 1-minute historical pool OHLCV benchmarks, and Solana RPC tx fees…
        </div>
      )}

      {data && (
        <>
          {/* KPI Row */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="panel p-3.5">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                {data.summary.totalHiddenTaxUsd >= 0 ? "Net Execution Tax" : "Net Price Improvement"}
              </div>
              <div
                className={`mt-1 text-xl font-bold font-mono-num ${
                  data.summary.totalHiddenTaxUsd > 0 ? "text-red-400" : "text-emerald-400"
                }`}
              >
                {fmtUsd(data.summary.totalHiddenTaxUsd)}
              </div>
              <div className="mt-0.5 text-[11px] font-mono-num text-slate-500">
                {fmtBps(data.summary.hiddenTaxRateBps)} on {fmtUsd(data.summary.totalVolumeUsd, true)} vol
              </div>
            </div>

            <div className="panel p-3.5">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                VWAP Slippage vs 1m Mid
              </div>
              <div
                className={`mt-1 text-xl font-bold font-mono-num ${
                  data.summary.volumeWeightedSlippageBps > 20
                    ? "text-amber-400"
                    : data.summary.volumeWeightedSlippageBps < 0
                      ? "text-emerald-400"
                      : "text-slate-100"
                }`}
              >
                {fmtBps(data.summary.volumeWeightedSlippageBps)}
              </div>
              <div className="mt-0.5 text-[11px] font-mono-num text-slate-500">
                Median {fmtBps(data.summary.medianSlippageBps)} · P90 {fmtBps(data.summary.p90SlippageBps)}
              </div>
            </div>

            <div className="panel p-3.5">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                MEV / Adverse Reversion
              </div>
              <div className="mt-1 text-xl font-bold font-mono-num text-slate-100 flex items-baseline gap-2">
                <span className={data.summary.sandwichLikelyCount > 0 ? "text-red-400" : "text-emerald-400"}>
                  {data.summary.sandwichLikelyCount}
                </span>
                <span className="text-xs font-normal text-slate-500">
                  likely · {data.summary.elevatedMevCount} elevated
                </span>
              </div>
              <div className="mt-0.5 text-[11px] font-mono-num text-slate-500">
                {data.summary.benchmarkedTradeCount}/{data.summary.auditedTradeCount} fills OHLCV-matched
              </div>
            </div>

            <div className="panel p-3.5">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                RPC Priority Fees (Top Fills)
              </div>
              <div className="mt-1 text-xl font-bold font-mono-num text-slate-100">
                {fmtUsd(data.summary.totalSolanaFeesUsd)}
              </div>
              <div className="mt-0.5 text-[11px] font-mono-num text-slate-500">
                SOL @ {fmtPrice(data.solPriceUsd)} · Mainnet RPC verified
              </div>
            </div>

            <div className="panel p-3.5">
              <div className="text-[11px] text-slate-400 uppercase tracking-wider">
                Lifetime Solana Realized PnL
              </div>
              <div
                className={`mt-1 text-xl font-bold font-mono-num ${
                  (data.pnl?.totalRealizedPnlUsd ?? 0) >= 0 ? "text-emerald-400" : "text-red-400"
                }`}
              >
                {data.pnl ? fmtUsd(data.pnl.totalRealizedPnlUsd, true) : "—"}
              </div>
              <div className="mt-0.5 text-[11px] font-mono-num text-slate-500">
                {data.pnl ? `${data.pnl.totalTokens.toLocaleString()} tokens · CoinGecko /pnl` : "No PnL history"}
              </div>
            </div>
          </div>

          {/* Chart + DEX Venue Breakdown */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="panel lg:col-span-8 p-3.5">
              <div className="flex items-center justify-between mb-2">
                <div>
                  <h3 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                    <Activity className="w-3.5 h-3.5 text-sky-400" />
                    1-Minute Historical Pool Replay & Fill Execution Markers
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono-num">
                    {data.fills.find((f) => f.poolAddress === data.chartPool)?.baseSymbol || "Token"} · Pool {shortAddr(data.chartPool)} · Benchmark mid = (O+C)/2 · Next-minute close checks MEV snap-back
                  </p>
                </div>
                <span className="text-[10px] font-mono-num px-2 py-0.5 rounded bg-[#141b26] border border-[#233044] text-slate-400">
                  CoinGecko /ohlcv/minute
                </span>
              </div>
              <CandleChart candles={data.chartCandles} markers={chartMarkers} height={300} />
            </div>

            <div className="panel lg:col-span-4 p-3.5 flex flex-col">
              <h3 className="text-xs font-semibold text-slate-100 mb-2">
                Execution Quality by Solana DEX Venue
              </h3>
              <div className="space-y-2 flex-1">
                {data.summary.dexBreakdown.map((d) => (
                  <div
                    key={d.dex}
                    className="p-2.5 rounded bg-[#090c10] border border-[#1d2634] flex items-center justify-between text-xs font-mono-num"
                  >
                    <div>
                      <div className="font-semibold text-slate-100 uppercase">{d.dex}</div>
                      <div className="text-[11px] text-slate-500">
                        {d.tradeCount} fills · {fmtUsd(d.volumeUsd, true)}
                      </div>
                    </div>
                    <div className="text-right">
                      <div
                        className={`font-semibold ${
                          d.avgSlippageBps > 25
                            ? "text-red-400"
                            : d.avgSlippageBps < 0
                              ? "text-emerald-400"
                              : "text-slate-200"
                        }`}
                      >
                        {fmtBps(d.avgSlippageBps)}
                      </div>
                      <div className="text-[11px] text-slate-500">{fmtUsd(d.totalSlippageUsd)}</div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="mt-3 pt-2.5 border-t border-[#1d2634] text-[11px] text-slate-400 leading-relaxed">
                <span className="text-slate-200 font-medium">Sign convention:</span> Positive bps means paying above 1m mid on buys or selling below 1m mid on sells. Negative bps = price improvement.
              </div>
            </div>
          </div>

          {/* Fill-by-Fill Table */}
          <div className="panel overflow-hidden">
            <div className="px-4 py-2.5 border-b border-[#1d2634] flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-100">
                Audited Solana Swaps ({data.fills.length} most recent fills)
              </h3>
              <div className="flex items-center gap-3">
                <span className="text-[11px] font-mono-num text-slate-500 hidden sm:inline">
                  Click any token symbol to open Pre-Trade Risk Guard
                </span>
                <button
                  onClick={() => {
                    const header = "timestamp_utc,dex,side,asset,volume_usd,fill_price_usd,ref_mid_usd,slippage_bps,slippage_usd,mev_reversion_bps,mev_flag,tx_hash";
                    const rows = data.fills.map((f) =>
                      [f.timestampIso, f.poolDex, f.side, f.baseSymbol || f.baseTokenAddress, f.volumeUsd.toFixed(2), f.fillPriceUsd, f.referenceMidUsd ?? "", f.slippageBps?.toFixed(2) ?? "", f.slippageUsd?.toFixed(4) ?? "", f.mevReversionBps?.toFixed(2) ?? "", f.mevRiskFlag, f.txHash].join(",")
                    );
                    const blob = new Blob([[header, ...rows].join("\n")], { type: "text/csv" });
                    const a = document.createElement("a");
                    a.href = URL.createObjectURL(blob);
                    a.download = `tailproof-forensics-${data.wallet.slice(0, 8)}.csv`;
                    a.click();
                  }}
                  className="px-2 py-1 rounded border border-[#233044] bg-[#090c10] hover:border-sky-400 text-[11px] font-mono-num text-sky-300"
                >
                  Export CSV
                </button>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono-num">
                <thead className="bg-[#0b0f15] text-[10px] uppercase text-slate-500 border-b border-[#1d2634]">
                  <tr>
                    <th className="px-3 py-2">Time (UTC)</th>
                    <th className="px-3 py-2">DEX</th>
                    <th className="px-3 py-2">Side / Asset</th>
                    <th className="px-3 py-2 text-right">Volume</th>
                    <th className="px-3 py-2 text-right">Fill Price</th>
                    <th className="px-3 py-2 text-right">1m Ref Mid</th>
                    <th className="px-3 py-2 text-right">Slippage</th>
                    <th className="px-3 py-2 text-right">Next-1m Rev</th>
                    <th className="px-3 py-2">MEV Risk</th>
                    <th className="px-3 py-2 text-right">Tx</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#161e2b]">
                  {data.fills.map((f) => (
                    <tr key={f.id} className="hover:bg-[#131a25]/60">
                      <td className="px-3 py-2 text-slate-400 whitespace-nowrap">
                        {fmtTime(f.timestampIso)}
                      </td>
                      <td className="px-3 py-2 uppercase text-slate-300">{f.poolDex}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span
                          className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold mr-1.5 ${
                            f.side === "buy"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-red-500/15 text-red-300"
                          }`}
                        >
                          {f.side.toUpperCase()}
                        </span>
                        <button
                          onClick={() => onInspectMint(f.baseTokenAddress)}
                          className="text-sky-300 hover:underline font-medium"
                        >
                          {f.baseSymbol || shortAddr(f.baseTokenAddress)}
                        </button>
                      </td>
                      <td className="px-3 py-2 text-right text-slate-200">{fmtUsd(f.volumeUsd)}</td>
                      <td className="px-3 py-2 text-right text-slate-200">{fmtPrice(f.fillPriceUsd)}</td>
                      <td className="px-3 py-2 text-right text-slate-400">
                        {f.referenceMidUsd ? fmtPrice(f.referenceMidUsd) : "—"}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-semibold ${
                          f.slippageBps === null
                            ? "text-slate-600"
                            : f.slippageBps > 25
                              ? "text-red-400"
                              : f.slippageBps < 0
                                ? "text-emerald-400"
                                : "text-slate-200"
                        }`}
                      >
                        {fmtBps(f.slippageBps)}
                        {f.slippageUsd !== null && (
                          <span className="block text-[10px] font-normal text-slate-500">
                            {fmtUsd(f.slippageUsd)}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right text-slate-400">
                        {fmtBps(f.mevReversionBps)}
                      </td>
                      <td className="px-3 py-2">
                        {f.mevRiskFlag === "SANDWICH_LIKELY" ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/20 text-red-300 border border-red-500/40 text-[10px]">
                            <ShieldAlert className="w-3 h-3" /> SANDWICH
                          </span>
                        ) : f.mevRiskFlag === "ELEVATED" ? (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[10px]">
                            ELEVATED
                          </span>
                        ) : (
                          <span className="text-slate-600 text-[10px]">CLEAN</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <a
                          href={`https://solscan.io/tx/${f.txHash}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
                        >
                          {shortAddr(f.txHash)}
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
