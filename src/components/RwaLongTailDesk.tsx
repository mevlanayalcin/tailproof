"use client";

import type { CrossDexDislocation } from "@/lib/quant/dex-arb";

import React, { useEffect, useMemo, useState } from "react";
import { Radio, Clock, ArrowRight, Calculator, ExternalLink } from "lucide-react";
import type { ApiAuditEntry, LiveWsPoolStatsEvent, LiveWsTradeEvent } from "@/lib/coingecko/types";
import type { NyseClockStatus, RwaBasisRow } from "@/lib/quant/rwa-basis";
import { computeLpBreakeven } from "@/lib/quant/amm";
import { fmtBps, fmtPct, fmtPrice, fmtUsd, fmtXStockSymbol, shortAddr } from "@/lib/format";

interface DeskPayload {
  nyseSession: NyseClockStatus;
  xstocksEcosystem: {
    marketCapUsd: number;
    volume24hUsd: number;
    solanaCount: number;
  };
  rwaRows: RwaBasisRow[];
  longTailPools: Array<{
    poolAddress: string;
    poolName: string;
    dex: string;
    baseMint: string;
    priceUsd: number;
    reserveUsd: number;
    fdvUsd: number;
    volume24hUsd: number;
    change1hPct: number;
    change24hPct: number;
    buySellRatio: number;
    tx24h: number;
    executableAt100BpsUsd: number;
    impact10kBps: number;
    estimatedFeeAprPct: number;
    lpBreakevenDaysAt30PctMove: number | null;
  }>;
  defaultWsPools: string[];
  auditTrail: ApiAuditEntry[];
}

export function RwaLongTailDesk({
  onAuditEntries,
  onInspectMint,
}: {
  onAuditEntries: (entries: ApiAuditEntry[]) => void;
  onInspectMint: (mint: string) => void;
}) {
  const [data, setData] = useState<DeskPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [dexArbs, setDexArbs] = useState<CrossDexDislocation[]>([]);
  const [arbLoading, setArbLoading] = useState(false);

  const loadDexArb = async () => {
    setArbLoading(true);
    try {
      const res = await fetch("/api/dex-arb");
      if (res.ok) {
        const j = (await res.json()) as { dislocations?: CrossDexDislocation[]; auditTrail?: ApiAuditEntry[] };
        setDexArbs(j.dislocations || []);
        if (j.auditTrail?.length) onAuditEntries(j.auditTrail);
      }
    } finally {
      setArbLoading(false);
    }
  };

  useEffect(() => {
    void loadDexArb();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [error, setError] = useState<string | null>(null);

  // Live CoinGecko WebSocket state
  const [wsConnected, setWsConnected] = useState(false);
  const [wsTrades, setWsTrades] = useState<LiveWsTradeEvent[]>([]);
  const [wsStats, setWsStats] = useState<Record<string, LiveWsPoolStatsEvent>>({});
  const [watchedPool, setWatchedPool] = useState<string>("");

  // Interactive LP IL vs Fee APR calculator state
  const [lpPoolIdx, setLpPoolIdx] = useState(0);
  const [lpDeposit, setLpDeposit] = useState(10000);
  const [lpPriceMove, setLpPriceMove] = useState(35);
  const [lpDays, setLpDays] = useState(30);
  const [lpRangeWidth, setLpRangeWidth] = useState(100);
  const [venueDrilldown, setVenueDrilldown] = useState<{
    symbol: string;
    loading: boolean;
    maxCrossVenueSpreadBps?: number;
    venues?: Array<{ venue: string; venueType: string; pair: string; priceUsd: number; volume24hUsd: number; spreadPct: number | null; tradeUrl: string | null }>;
  } | null>(null);

  const openVenues = async (coinId: string, symbol: string) => {
    setVenueDrilldown({ symbol, loading: true });
    try {
      const res = await fetch(`/api/rwa-venues?coinId=${encodeURIComponent(coinId)}`);
      const j = await res.json();
      if (j.auditTrail) onAuditEntries(j.auditTrail);
      setVenueDrilldown({ symbol, loading: false, maxCrossVenueSpreadBps: j.maxCrossVenueSpreadBps, venues: j.venues ?? [] });
    } catch {
      setVenueDrilldown(null);
    }
  };

  useEffect(() => {
    let active = true;
    fetch("/api/desk")
      .then((r) => r.json())
      .then((json) => {
        if (!active) return;
        if (json.error) throw new Error(json.error);
        setData(json);
        if (json.defaultWsPools?.[0]) setWatchedPool(json.defaultWsPools[0]);
        if (json.auditTrail) onAuditEntries(json.auditTrail);
      })
      .catch((e) => active && setError(e instanceof Error ? e.message : "Failed to load desk"))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [onAuditEntries]);

  useEffect(() => {
    if (!watchedPool) return;
    const es = new EventSource(`/api/stream?pools=${encodeURIComponent(watchedPool)}`);
    es.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === "status") {
          setWsConnected(Boolean(msg.connected));
        } else if (msg.type === "trade") {
          setWsTrades((prev) => [msg as LiveWsTradeEvent, ...prev].slice(0, 28));
        } else if (msg.type === "pool_stats") {
          const st = msg as LiveWsPoolStatsEvent;
          setWsStats((prev) => ({ ...prev, [st.poolAddress]: st }));
        }
      } catch {
        // Ignore malformed ping
      }
    };
    es.onerror = () => setWsConnected(false);
    return () => es.close();
  }, [watchedPool]);

  const selectedLpPool = data?.longTailPools[lpPoolIdx];
  const lpCalc = useMemo(() => {
    if (!selectedLpPool) return null;
    return computeLpBreakeven({
      depositUsd: lpDeposit,
      poolReserveUsd: selectedLpPool.reserveUsd,
      volume24hUsd: selectedLpPool.volume24hUsd,
      feeTierBps: 25,
      priceMovePct: lpPriceMove,
      horizonDays: lpDays,
      rangeWidthPct: lpRangeWidth >= 100 ? undefined : lpRangeWidth,
    });
  }, [selectedLpPool, lpDeposit, lpPriceMove, lpDays, lpRangeWidth]);

  if (loading) {
    return (
      <div className="panel p-10 text-center text-xs font-mono-num text-slate-400">
        Loading Solana xStocks RWA basis, CoinGecko Megafilter pools, and live Analyst WebSocket stream…
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-200 text-xs">
        {error || "Unavailable"}
      </div>
    );
  }

  const activeStats = wsStats[watchedPool];
  const m5BuyShare =
    activeStats && activeStats.m5.buyVolUsd + activeStats.m5.sellVolUsd > 0
      ? (activeStats.m5.buyVolUsd / (activeStats.m5.buyVolUsd + activeStats.m5.sellVolUsd)) * 100
      : 50;

  return (
    <div className="space-y-4">
      {/* NYSE Session + xStocks Ecosystem Bar */}
      <div className="panel p-3.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-xs font-mono-num font-semibold border ${
              data.nyseSession.isRegularOpen
                ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                : "bg-amber-500/15 text-amber-300 border-amber-500/40"
            }`}
          >
            <Clock className="w-3.5 h-3.5" />
            NYSE {data.nyseSession.session} · {data.nyseSession.nyTimeFormatted}
          </span>
          <span className="text-xs text-slate-400">{data.nyseSession.spreadRiskNote}</span>
        </div>
        <div className="flex items-center gap-4 text-xs font-mono-num shrink-0">
          <div>
            <span className="text-slate-500">xStocks MCap: </span>
            <span className="text-slate-100 font-semibold">
              {fmtUsd(data.xstocksEcosystem.marketCapUsd, true)}
            </span>
          </div>
          <div>
            <span className="text-slate-500">Solana Mints: </span>
            <span className="text-sky-300 font-semibold">{data.xstocksEcosystem.solanaCount}</span>
          </div>
        </div>
      </div>

      {/* Section 1: Solana Tokenized Stocks (xStocks) Basis & Arb Capacity */}
      <div className="panel overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[#1d2634] flex items-center justify-between">
          <div>
            <h3 className="text-xs font-semibold text-slate-100">
              Solana Tokenized Equities & RWA Basis Monitor (xStocks DEX vs. CoinGecko Composite)
            </h3>
            <p className="text-[11px] text-slate-500">
              Quantifies live Solana onchain premium/discount (bps) and exact optimal AMM arb capacity before spread closes
            </p>
          </div>
          <span className="text-[10px] font-mono-num px-2 py-0.5 rounded bg-[#141b26] border border-[#233044] text-slate-400">
            /rwas/issuers/xstocks-ecosystem + /tokens/multi
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono-num">
            <thead className="bg-[#0b0f15] text-[10px] uppercase text-slate-500 border-b border-[#1d2634]">
              <tr>
                <th className="px-3 py-2">Asset</th>
                <th className="px-3 py-2 text-right">Solana DEX</th>
                <th className="px-3 py-2 text-right">CG Composite</th>
                <th className="px-3 py-2 text-right">Basis Spread</th>
                <th className="px-3 py-2">Signal</th>
                <th className="px-3 py-2 text-right">Solana Depth</th>
                <th className="px-3 py-2 text-right">Max @ 100bps</th>
                <th className="px-3 py-2 text-right">Opt. Arb Cap</th>
                <th className="px-3 py-2 text-right">Guard</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#161e2b]">
              {data.rwaRows.map((r) => (
                <tr key={r.solanaMint} className="hover:bg-[#131a25]/60">
                  <td className="px-3 py-2">
                    <div className="font-semibold text-slate-100">{fmtXStockSymbol(r.symbol)}</div>
                    <div className="text-[10px] text-slate-500">{r.name}</div>
                  </td>
                  <td className="px-3 py-2 text-right text-slate-100">{fmtPrice(r.solanaDexPriceUsd)}</td>
                  <td className="px-3 py-2 text-right text-slate-400">{fmtPrice(r.referencePriceUsd)}</td>
                  <td
                    className={`px-3 py-2 text-right font-semibold ${
                      r.absBasisBps >= 50
                        ? "text-amber-300"
                        : r.basisBps >= 0
                          ? "text-emerald-400"
                          : "text-sky-300"
                    }`}
                  >
                    {fmtBps(r.basisBps)}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        r.status === "ARB_WINDOW"
                          ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                          : r.status === "ELEVATED_SPREAD"
                            ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                            : "bg-slate-800 text-slate-400"
                      }`}
                    >
                      {r.status}
                    </span>
                  </td>
                  <td className="px-3 py-2 text-right text-slate-200">{fmtUsd(r.solanaReserveUsd, true)}</td>
                  <td className="px-3 py-2 text-right text-slate-300">{fmtUsd(r.executableAt100BpsUsd, true)}</td>
                  <td className="px-3 py-2 text-right text-emerald-400">
                    {r.maxArbCapacityUsd > 0 ? fmtUsd(r.maxArbCapacityUsd, true) : "—"}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <div className="inline-flex items-center gap-2">
                      <button
                        onClick={() => openVenues(r.coinId, fmtXStockSymbol(r.symbol))}
                        className="text-amber-300 hover:text-amber-200 text-[11px]"
                      >
                        Venues
                      </button>
                      <button
                        onClick={() => onInspectMint(r.solanaMint)}
                        className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 text-[11px]"
                      >
                        Quote <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {venueDrilldown && (
        <div className="panel p-3.5 border-amber-500/40 space-y-2">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold text-slate-100">
              Cross-Venue CEX vs. Solana DEX Arbitrage Matrix —{" "}
              <span className="text-amber-300 font-mono-num">{venueDrilldown.symbol}</span>
              {venueDrilldown.maxCrossVenueSpreadBps !== undefined && (
                <span className="ml-2 font-mono-num text-emerald-400">
                  Max Spread: {venueDrilldown.maxCrossVenueSpreadBps.toFixed(1)} bps
                </span>
              )}
            </div>
            <button onClick={() => setVenueDrilldown(null)} className="text-xs text-slate-400 hover:text-white">
              Close ✕
            </button>
          </div>
          {venueDrilldown.loading ? (
            <div className="text-xs font-mono-num text-slate-400 py-3">Querying CoinGecko /rwas/tickers across CEX &amp; Solana DEX venues…</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs font-mono-num">
                <thead className="text-[10px] uppercase text-slate-500 border-b border-[#1d2634]">
                  <tr>
                    <th className="py-1 text-left">Venue</th>
                    <th className="py-1 text-left">Type</th>
                    <th className="py-1 text-left">Pair</th>
                    <th className="py-1 text-right">Price</th>
                    <th className="py-1 text-right">24h Vol</th>
                    <th className="py-1 text-right">Bid/Ask</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#161e2b]">
                  {(venueDrilldown.venues ?? []).slice(0, 8).map((v, i) => (
                    <tr key={i}>
                      <td className="py-1.5 text-slate-100">{v.venue}</td>
                      <td className="py-1.5">
                        <span className={`px-1.5 py-0.5 rounded text-[10px] ${v.venueType === "SOLANA_DEX" ? "bg-sky-500/15 text-sky-300" : "bg-slate-800 text-slate-300"}`}>
                          {v.venueType === "SOLANA_DEX" ? "SOLANA DEX" : "CEX / GLOBAL"}
                        </span>
                      </td>
                      <td className="py-1.5 text-slate-400">{v.pair}</td>
                      <td className="py-1.5 text-right text-slate-100">{fmtPrice(v.priceUsd)}</td>
                      <td className="py-1.5 text-right text-slate-300">{fmtUsd(v.volume24hUsd, true)}</td>
                      <td className="py-1.5 text-right text-slate-400">{v.spreadPct !== null ? `${(v.spreadPct * 100).toFixed(1)} bps` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Section 2: Live WebSocket Swap Tape + Interactive LP Impermanent Loss Planner */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Live CoinGecko WebSocket Tape */}
        <div className="panel lg:col-span-6 p-3.5 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-2">
              <Radio className={`w-4 h-4 ${wsConnected ? "text-emerald-400 animate-pulse" : "text-slate-500"}`} />
              <div>
                <h3 className="text-xs font-semibold text-slate-100">
                  Live CoinGecko Analyst WebSocket Tape (OnchainTrade G2 + PoolStats G5)
                </h3>
                <p className="text-[10px] font-mono-num text-slate-500">
                  Server-side relay from wss://stream.coingecko.com/v1
                </p>
              </div>
            </div>
            <select
              value={watchedPool}
              onChange={(e) => {
                setWsTrades([]);
                setWatchedPool(e.target.value);
              }}
              className="bg-[#090c10] border border-[#233044] rounded px-2 py-1 text-[11px] font-mono-num text-slate-200 max-w-[180px]"
            >
              {data.longTailPools.slice(0, 8).map((p) => (
                <option key={p.poolAddress} value={p.poolAddress}>
                  {p.poolName}
                </option>
              ))}
            </select>
          </div>

          {activeStats && (
            <div className="mb-2.5 p-2.5 rounded bg-[#090c10] border border-[#1d2634]">
              <div className="flex items-center justify-between text-[11px] font-mono-num mb-1">
                <span className="text-emerald-400">
                  5m Buy {fmtUsd(activeStats.m5.buyVolUsd, true)} ({activeStats.m5.buys} tx)
                </span>
                <span className="text-slate-500">Live Orderflow Imbalance</span>
                <span className="text-red-400">
                  5m Sell {fmtUsd(activeStats.m5.sellVolUsd, true)} ({activeStats.m5.sells} tx)
                </span>
              </div>
              <div className="w-full h-1.5 rounded bg-red-500/40 overflow-hidden">
                <div className="h-full bg-emerald-400" style={{ width: `${m5BuyShare}%` }} />
              </div>
            </div>
          )}

          <div className="flex-1 max-h-[260px] overflow-y-auto divide-y divide-[#161e2b] font-mono-num text-[11px]">
            {wsTrades.length === 0 ? (
              <div className="py-10 text-center text-slate-500">
                Listening for next live Solana swap on selected pool…
              </div>
            ) : (
              wsTrades.map((t, idx) => (
                <div key={`${t.txHash}-${idx}`} className="py-1.5 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        t.side === "buy" ? "bg-emerald-500/15 text-emerald-300" : "bg-red-500/15 text-red-300"
                      }`}
                    >
                      {t.side.toUpperCase()}
                    </span>
                    <span className="text-slate-100">{fmtUsd(t.volumeUsd)}</span>
                    <span className="text-slate-400">@ {fmtPrice(t.priceUsd)}</span>
                  </div>
                  <div className="flex items-center gap-2 text-slate-500">
                    <span>slot {t.blockNumber}</span>
                    <a
                      href={`https://solscan.io/tx/${t.txHash}`}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sky-400 hover:text-sky-300"
                    >
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Interactive LP Impermanent Loss vs Fee APR Planner */}
        <div className="panel lg:col-span-6 p-3.5">
          <div className="flex items-center justify-between mb-2.5">
            <h3 className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
              <Calculator className="w-3.5 h-3.5 text-sky-400" />
              Solana LP Position Planner (Fee APR vs. Impermanent Loss Breakeven)
            </h3>
            <select
              value={lpPoolIdx}
              onChange={(e) => setLpPoolIdx(Number(e.target.value))}
              className="bg-[#090c10] border border-[#233044] rounded px-2 py-1 text-[11px] font-mono-num text-slate-200 max-w-[180px]"
            >
              {data.longTailPools.map((p, idx) => (
                <option key={p.poolAddress} value={idx}>
                  {p.poolName} ({p.dex})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3 text-xs font-mono-num">
            <div>
              <label className="block text-[10px] text-slate-500 mb-1">LP Deposit ($)</label>
              <input
                type="number"
                value={lpDeposit}
                onChange={(e) => setLpDeposit(Number(e.target.value) || 1000)}
                className="w-full bg-[#090c10] border border-[#233044] rounded px-2 py-1 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-500 mb-1">Price Move (%)</label>
              <input
                type="number"
                value={lpPriceMove}
                onChange={(e) => setLpPriceMove(Number(e.target.value))}
                className="w-full bg-[#090c10] border border-[#233044] rounded px-2 py-1 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-500 mb-1">Horizon (Days)</label>
              <input
                type="number"
                value={lpDays}
                onChange={(e) => setLpDays(Math.max(1, Number(e.target.value) || 30))}
                className="w-full bg-[#090c10] border border-[#233044] rounded px-2 py-1 text-slate-100"
              />
            </div>
            <div>
              <label className="block text-[10px] text-slate-500 mb-1">
                Range ({lpRangeWidth >= 100 ? "Full V2" : `±${lpRangeWidth}% CLMM`})
              </label>
              <input
                type="range"
                min={10}
                max={100}
                step={5}
                value={lpRangeWidth}
                onChange={(e) => setLpRangeWidth(Number(e.target.value))}
                className="w-full accent-sky-400 mt-1.5"
              />
            </div>
          </div>

          {lpCalc && selectedLpPool && (
            <>
            {lpCalc.outOfRange && (
              <div className="mb-2.5 px-2.5 py-1.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-200 text-[11px] font-mono-num">
                OUT OF RANGE: ±{lpPriceMove}% move exceeds ±{lpRangeWidth}% CLMM ticks (~{lpCalc.inRangePct.toFixed(0)}% time in-range; 0% fee accrual outside range).
              </div>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 font-mono-num">
              <div className="p-2.5 rounded bg-[#090c10] border border-[#1d2634]">
                <div className="text-[10px] text-slate-500">Est. Fee APR ({lpCalc.concentrationMultiplier.toFixed(1)}x)</div>
                <div className="text-base font-bold text-emerald-400">{lpCalc.estimatedFeeAprPct.toFixed(1)}%</div>
                <div className="text-[10px] text-slate-500">{lpDays}d fees: {fmtUsd(lpCalc.feeIncomeHorizonUsd)}</div>
              </div>
              <div className="p-2.5 rounded bg-[#090c10] border border-[#1d2634]">
                <div className="text-[10px] text-slate-500">Impermanent Loss</div>
                <div className="text-base font-bold text-red-400">{fmtPct(lpCalc.impermanentLossPct)}</div>
                <div className="text-[10px] text-slate-500">{fmtUsd(lpCalc.impermanentLossUsd)} vs HODL</div>
              </div>
              <div className="p-2.5 rounded bg-[#090c10] border border-[#1d2634]">
                <div className="text-[10px] text-slate-500">Net LP vs. HODL</div>
                <div className={`text-base font-bold ${lpCalc.netVsHodlUsd >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                  {fmtUsd(lpCalc.netVsHodlUsd)}
                </div>
                <div className="text-[10px] text-slate-500">
                  Breakeven: {lpCalc.breakevenDays === null ? "∞" : `${lpCalc.breakevenDays.toFixed(1)} days`}
                </div>
              </div>
            </div>
            </>
          )}

          {selectedLpPool && (
            <div className="mt-3 pt-2.5 border-t border-[#1d2634] flex items-center justify-between text-[11px] font-mono-num text-slate-400">
              <span>
                Pool Reserve {fmtUsd(selectedLpPool.reserveUsd, true)} · 24h Vol {fmtUsd(selectedLpPool.volume24hUsd, true)}
              </span>
              <button
                onClick={() => selectedLpPool.baseMint && onInspectMint(selectedLpPool.baseMint)}
                className="text-sky-400 hover:text-sky-300"
              >
                Pre-Trade Guard →
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Section 3: Long-Tail Megafilter Liquidity Depth Table */}
      <div className="panel overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[#1d2634] flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-100">
            Solana Long-Tail Megafilter — Executable Depth & LP Economics
          </h3>
          <span className="text-[10px] font-mono-num text-slate-500">
            /onchain/pools/megafilter · reserve ≥ $50k · 24h vol ≥ $100k
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono-num">
            <thead className="bg-[#0b0f15] text-[10px] uppercase text-slate-500 border-b border-[#1d2634]">
              <tr>
                <th className="px-3 py-2">Pool</th>
                <th className="px-3 py-2">DEX</th>
                <th className="px-3 py-2 text-right">Price</th>
                <th className="px-3 py-2 text-right">24h %</th>
                <th className="px-3 py-2 text-right">Reserve</th>
                <th className="px-3 py-2 text-right">24h Vol</th>
                <th className="px-3 py-2 text-right">Max @ 100bps</th>
                <th className="px-3 py-2 text-right">$10k Impact</th>
                <th className="px-3 py-2 text-right">Est. Fee APR</th>
                <th className="px-3 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#161e2b]">
              {data.longTailPools.map((p) => (
                <tr key={p.poolAddress} className="hover:bg-[#131a25]/60">
                  <td className="px-3 py-2 font-semibold text-slate-100">{p.poolName}</td>
                  <td className="px-3 py-2 uppercase text-slate-400">{p.dex}</td>
                  <td className="px-3 py-2 text-right text-slate-200">{fmtPrice(p.priceUsd)}</td>
                  <td
                    className={`px-3 py-2 text-right ${
                      p.change24hPct >= 0 ? "text-emerald-400" : "text-red-400"
                    }`}
                  >
                    {fmtPct(p.change24hPct)}
                  </td>
                  <td className="px-3 py-2 text-right text-slate-200">{fmtUsd(p.reserveUsd, true)}</td>
                  <td className="px-3 py-2 text-right text-slate-300">{fmtUsd(p.volume24hUsd, true)}</td>
                  <td className="px-3 py-2 text-right text-sky-300">{fmtUsd(p.executableAt100BpsUsd, true)}</td>
                  <td className="px-3 py-2 text-right text-amber-300">{fmtBps(p.impact10kBps, false)}</td>
                  <td className="px-3 py-2 text-right text-emerald-400">{p.estimatedFeeAprPct.toFixed(0)}%</td>
                  <td className="px-3 py-2 text-right">
                    <button
                      onClick={() => p.baseMint && onInspectMint(p.baseMint)}
                      className="text-sky-400 hover:text-sky-300"
                    >
                      Guard →
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Live Cross-DEX Solana Venue Price Dislocation & Arbitrage Scanner */}
      <div className="panel p-4 border border-emerald-500/20">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#1d2634]">
          <div>
            <div className="text-[10px] font-mono-num uppercase tracking-wider text-emerald-400">
              Cross-Venue Best Execution · CoinGecko /tokens/{"{mint}"}/pools
            </div>
            <h3 className="text-sm font-semibold text-slate-100">
              Live Solana Cross-DEX Price Dislocation &amp; Arbitrage Scanner
            </h3>
          </div>
          <button
            onClick={loadDexArb}
            disabled={arbLoading}
            className="px-3 py-1 rounded bg-[#152030] hover:bg-[#1e2d42] border border-[#2a3b52] text-xs font-mono-num text-sky-300"
          >
            {arbLoading ? "Scanning DEXs…" : "Refresh Venues"}
          </button>
        </div>

        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-xs font-mono-num">
            <thead className="text-[10px] uppercase text-slate-500 border-b border-[#1d2634]">
              <tr>
                <th className="py-1.5 text-left">Asset</th>
                <th className="py-1.5 text-left">Best Buy Venue</th>
                <th className="py-1.5 text-left">Best Sell Venue</th>
                <th className="py-1.5 text-right">Gross Spread</th>
                <th className="py-1.5 text-right">Net After 30bps Fee</th>
                <th className="py-1.5 text-right">Signal</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#161e2b]">
              {dexArbs.map((row) => (
                <tr key={row.mint} className="hover:bg-[#131b28]">
                  <td className="py-2 font-bold text-slate-100">
                    {row.symbol}{" "}
                    <span className="text-[10px] font-normal text-slate-500">({row.venueCount} DEXs)</span>
                  </td>
                  <td className="py-2 text-emerald-300">
                    {row.bestBuyDex} @ {fmtPrice(row.bestBuyPriceUsd)}
                  </td>
                  <td className="py-2 text-sky-300">
                    {row.bestSellDex} @ {fmtPrice(row.bestSellPriceUsd)}
                  </td>
                  <td className="py-2 text-right font-semibold text-slate-100">
                    +{row.grossSpreadBps} bps
                  </td>
                  <td className={`py-2 text-right font-semibold ${row.netArbBps > 0 ? "text-emerald-400" : "text-slate-400"}`}>
                    {row.netArbBps >= 0 ? `+${row.netArbBps}` : row.netArbBps} bps
                  </td>
                  <td className="py-2 text-right">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                        row.executableStatus === "INDICATIVE_SPREAD"
                          ? "bg-emerald-500/20 text-emerald-300"
                          : row.executableStatus === "MONITOR"
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-slate-700/60 text-slate-300"
                      }`}
                    >
                      {row.executableStatus}
                    </span>
                  </td>
                </tr>
              ))}
              {dexArbs.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500">
                    {arbLoading ? "Scanning live Orca, Raydium, Meteora, and PumpSwap pools…" : "No multi-venue dislocations loaded yet."}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
