"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { Transaction, VersionedTransaction } from "@solana/web3.js";
import {
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  Copy,
  Check,
  Send,
  FileCheck2,
  Search,
} from "lucide-react";
import type { ApiAuditEntry } from "@/lib/coingecko/types";
import type { PreTradeRiskVerdict } from "@/lib/quant/risk-gates";
import type { JupiterQuoteSummary } from "@/lib/solana/jupiter";
import { TOKEN_PRESETS } from "@/lib/solana/presets";
import { fmtBps, fmtPrice, fmtTime, fmtUsd, shortAddr } from "@/lib/format";

interface PreTradePayload {
  mint: string;
  assetClass: "SPL" | "RWA_XSTOCK";
  orderUsd: number;
  token: {
    name: string;
    symbol: string;
    decimals: number;
    imageUrl: string | null;
    gtScore: number | null;
    holderCount: number | null;
    mintAuthority: string;
    freezeAuthority: string;
    coingeckoPriceUsd: number;
    topPoolAddress: string | null;
    topPoolName: string | null;
    poolReserveUsd: number;
    poolAgeHours: number | null;
  };
  topHoldersExLp: Array<{ rank: number; address: string; label: string | null; percentage: string; value: string | null }>;
  topTraders: Array<{
    address: string;
    realizedPnlUsd: number;
    unrealizedPnlUsd: number;
    stillHolding: boolean;
    buyCount: number;
    sellCount: number;
  }>;
  jupiterQuote: JupiterQuoteSummary | null;
  verdict: PreTradeRiskVerdict;
  blinkActionUrl: string;
  auditTrail: ApiAuditEntry[];
}

interface PaperTrade {
  id: string;
  timestamp: string;
  symbol: string;
  assetClass: string;
  orderUsd: number;
  coingeckoRefPriceUsd: number;
  jupiterExecPriceUsd: number;
  deviationBps: number;
  verdict: string;
  riskScore: number;
  routeLabels: string[];
}

export function PreTradeDesk({
  initialMint,
  onAuditEntries,
  onAuditWallet,
}: {
  initialMint?: string;
  onAuditEntries: (entries: ApiAuditEntry[]) => void;
  onAuditWallet: (wallet: string) => void;
}) {
  const { publicKey, sendTransaction } = useWallet();
  const { connection } = useConnection();

  const [mintInput, setMintInput] = useState(initialMint || TOKEN_PRESETS[0].mint);
  const [orderUsd, setOrderUsd] = useState(5000);
  const [data, setData] = useState<PreTradePayload | null>(null);
  const [paperTrades, setPaperTrades] = useState<PaperTrade[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedBlink, setCopiedBlink] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [simLoading, setSimLoading] = useState(false);
  const [simResult, setSimResult] = useState<{
    mode: string;
    unitsConsumed: number | null;
    prioritizationFeeLamports: number | null;
    simulationError: string | null;
    logs: string[];
    swapTransactionBase64: string | null;
  } | null>(null);

  const runGuard = useCallback(
    async (m: string, usd: number) => {
      setLoading(true);
      setError(null);
      setActionMsg(null);
      setSimResult(null);
      try {
        const res = await fetch(
          `/api/pretrade?mint=${encodeURIComponent(m.trim())}&orderUsd=${usd}`
        );
        const json = await res.json();
        if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
        setData(json);
        if (json.auditTrail) onAuditEntries(json.auditTrail);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Pre-trade audit failed");
      } finally {
        setLoading(false);
      }
    },
    [onAuditEntries]
  );

  useEffect(() => {
    const m = initialMint || TOKEN_PRESETS[0].mint;
    setMintInput(m);
    runGuard(m, orderUsd);
  }, [initialMint]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    fetch("/api/paper-trades")
      .then((r) => r.json())
      .then((j) => setPaperTrades(j.trades ?? []))
      .catch(() => {});
  }, []);

  const recordPaper = async () => {
    if (!data) return;
    const jupPrice = data.jupiterQuote?.impliedTokenPriceUsd ?? data.token.coingeckoPriceUsd;
    const res = await fetch("/api/paper-trades", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        mint: data.mint,
        symbol: data.token.symbol,
        assetClass: data.assetClass,
        side: "BUY",
        orderUsd: data.orderUsd,
        coingeckoRefPriceUsd: data.token.coingeckoPriceUsd,
        jupiterExecPriceUsd: jupPrice,
        deviationBps: data.verdict.jupiterVsCoingeckoBps ?? 0,
        verdict: data.verdict.verdict,
        riskScore: data.verdict.riskScore,
        walletAddress: publicKey?.toBase58() ?? null,
        routeLabels: data.jupiterQuote?.routeLabels ?? [],
      }),
    });
    const j = await res.json();
    if (res.ok) {
      setPaperTrades(j.trades ?? []);
      setActionMsg(`Logged paper buy of ${fmtUsd(data.orderUsd)} ${data.token.symbol} (${data.verdict.verdict}).`);
    }
  };

  const attestOnchain = async () => {
    if (!data || !publicKey) {
      setActionMsg("Connect a Solana wallet (Phantom/Solflare/Backpack) in the top bar to sign an onchain Memo attestation.");
      return;
    }
    try {
      setActionMsg("Building Solana Memo attestation via /api/actions/risk-check…");
      const res = await fetch(
        `/api/actions/risk-check?mint=${data.mint}&orderUsd=${data.orderUsd}&verdict=${data.verdict.verdict}&risk=${data.verdict.riskScore}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ account: publicKey.toBase58() }),
        }
      );
      const j = await res.json();
      if (!res.ok) throw new Error(j.message || "Failed to build tx");
      const tx = Transaction.from(Buffer.from(j.transaction, "base64"));
      const sig = await sendTransaction(tx, connection);
      setActionMsg(`Onchain Memo attestation sent! Tx: ${sig}`);
    } catch (e) {
      setActionMsg(e instanceof Error ? e.message : "Transaction cancelled or failed.");
    }
  };

  const simulateMainnetSwap = async () => {
    if (!data?.jupiterQuote?.rawQuote) {
      setActionMsg("No Jupiter route available to simulate.");
      return;
    }
    setSimLoading(true);
    setActionMsg(null);
    try {
      const res = await fetch("/api/swap-simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          quoteResponse: data.jupiterQuote.rawQuote,
          userPublicKey: publicKey?.toBase58(),
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Simulation failed");
      setSimResult(j);
      setActionMsg(
        j.simulationError
          ? `Mainnet RPC simulateTransaction returned error (normal if simulated wallet lacks USDC balance): ${j.simulationError}`
          : `Solana Mainnet RPC simulation succeeded: ${j.unitsConsumed?.toLocaleString() ?? "n/a"} compute units consumed.`
      );
    } catch (e) {
      setActionMsg(e instanceof Error ? e.message : "Simulation failed");
    } finally {
      setSimLoading(false);
    }
  };

  const executeLiveSwap = async () => {
    if (!simResult?.swapTransactionBase64 || !publicKey) return;
    try {
      const vtx = VersionedTransaction.deserialize(Buffer.from(simResult.swapTransactionBase64, "base64"));
      const sig = await sendTransaction(vtx, connection);
      setActionMsg(`Live Solana Jupiter swap broadcast! Tx: ${sig}`);
    } catch (e) {
      setActionMsg(e instanceof Error ? e.message : "Swap cancelled");
    }
  };

  const copyBlink = () => {
    if (!data) return;
    navigator.clipboard.writeText(data.blinkActionUrl).catch(() => {});
    setCopiedBlink(true);
    setTimeout(() => setCopiedBlink(false), 2000);
  };

  return (
    <div className="space-y-4">
      {/* Input Bar */}
      <div className="panel p-3.5 flex flex-col lg:flex-row lg:items-center gap-3 justify-between">
        <form
          className="flex flex-1 flex-wrap items-center gap-2 max-w-2xl"
          onSubmit={(e) => {
            e.preventDefault();
            runGuard(mintInput, orderUsd);
          }}
        >
          <div className="relative flex-1 min-w-[220px]">
            <Search className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={mintInput}
              onChange={(e) => setMintInput(e.target.value)}
              placeholder="Solana SPL or xStock mint address…"
              className="w-full bg-[#090c10] border border-[#233044] rounded pl-8 pr-3 py-1.5 text-xs font-mono-num text-slate-100"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-slate-500">Order $</span>
            <input
              type="number"
              value={orderUsd}
              onChange={(e) => setOrderUsd(Math.max(50, Number(e.target.value) || 5000))}
              className="w-24 bg-[#090c10] border border-[#233044] rounded px-2 py-1.5 text-xs font-mono-num text-slate-100"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="px-3.5 py-1.5 rounded bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs disabled:opacity-50"
          >
            {loading ? "Checking…" : "Run Pre-Trade Guard"}
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-1.5">
          {TOKEN_PRESETS.map((p) => (
            <button
              key={p.mint}
              onClick={() => {
                setMintInput(p.mint);
                runGuard(p.mint, orderUsd);
              }}
              className={`px-2.5 py-1 rounded text-[11px] font-mono-num border ${
                data?.mint === p.mint
                  ? "border-sky-400/60 bg-sky-500/15 text-sky-200"
                  : "border-[#1d2634] bg-[#090c10] text-slate-400 hover:text-slate-200"
              }`}
            >
              {p.symbol}
              {p.assetClass === "RWA_XSTOCK" && (
                <span className="ml-1 text-[9px] text-amber-300">RWA</span>
              )}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="p-3 rounded border border-red-500/40 bg-red-500/10 text-red-200 text-xs">
          {error}
        </div>
      )}

      {data && (
        <>
          {/* Verdict Banner + Jupiter vs CoinGecko Side-by-Side */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="panel lg:col-span-5 p-4 flex flex-col justify-between">
              <div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-lg font-bold text-slate-100">{data.token.symbol}</span>
                    <span className="text-xs text-slate-400">{data.token.name}</span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono-num font-semibold border ${
                      data.assetClass === "RWA_XSTOCK"
                        ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                        : "bg-sky-500/15 text-sky-300 border-sky-500/40"
                    }`}
                  >
                    {data.assetClass === "RWA_XSTOCK" ? "RWA ISSUER POLICY" : "STRICT SPL POLICY"}
                  </span>
                </div>

                <div className="mt-3 flex items-center gap-3">
                  <div
                    className={`px-3.5 py-2 rounded font-mono-num font-bold text-lg flex items-center gap-2 border ${
                      data.verdict.verdict === "ALLOW"
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/40"
                        : data.verdict.verdict === "CAUTION"
                          ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                          : "bg-red-500/15 text-red-300 border-red-500/40"
                    }`}
                  >
                    {data.verdict.verdict === "ALLOW" ? (
                      <ShieldCheck className="w-5 h-5" />
                    ) : data.verdict.verdict === "CAUTION" ? (
                      <AlertTriangle className="w-5 h-5" />
                    ) : (
                      <ShieldAlert className="w-5 h-5" />
                    )}
                    {data.verdict.verdict}
                  </div>
                  <div className="font-mono-num">
                    <div className="text-[11px] text-slate-500">Composite Risk Score</div>
                    <div className="text-lg font-bold text-slate-100">
                      {data.verdict.riskScore} <span className="text-xs text-slate-500">/ 100</span>
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-3 p-2.5 rounded bg-[#090c10] border border-[#1d2634] text-[11px] font-mono-num space-y-1">
                {data.verdict.checks.filter((c) => c.severity !== "PASS").length > 0 ? (
                  data.verdict.checks
                    .filter((c) => c.severity !== "PASS")
                    .map((c) => (
                      <div key={c.id} className={c.severity === "BLOCK" ? "text-red-300" : "text-amber-300"}>
                        [{c.severity}] {c.label}: {c.value}
                      </div>
                    ))
                ) : (
                  <div className="text-emerald-300">All {data.verdict.checks.length} pre-trade security & routing gates passed.</div>
                )}
                <div className="text-slate-500 truncate">Blink: {data.blinkActionUrl}</div>
              </div>

              <div className="mt-4 pt-3 border-t border-[#1d2634] flex flex-wrap gap-2">
                <button
                  onClick={recordPaper}
                  className={`px-3 py-1.5 rounded font-semibold text-xs flex items-center gap-1.5 ${
                    data.verdict.verdict === "BLOCK"
                      ? "bg-red-500/20 hover:bg-red-500/30 text-red-200 border border-red-500/50"
                      : data.verdict.verdict === "CAUTION"
                        ? "bg-amber-500 hover:bg-amber-400 text-slate-950"
                        : "bg-emerald-500 hover:bg-emerald-400 text-slate-950"
                  }`}
                >
                  <FileCheck2 className="w-3.5 h-3.5" />{" "}
                  {data.verdict.verdict === "BLOCK" ? "Log Blocked Override (Paper)" : "Record Paper Execution"}
                </button>
                <button
                  onClick={simulateMainnetSwap}
                  disabled={simLoading || !data.jupiterQuote}
                  className="px-3 py-1.5 rounded border border-indigo-400/50 bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-200 font-medium text-xs disabled:opacity-50"
                >
                  {simLoading ? "Simulating RPC…" : "Simulate Swap (Mainnet RPC)"}
                </button>
                {simResult?.swapTransactionBase64 && publicKey && data.verdict.verdict !== "BLOCK" && (
                  <button
                    onClick={executeLiveSwap}
                    className="px-3 py-1.5 rounded bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs"
                  >
                    Sign &amp; Execute Swap
                  </button>
                )}
                <button
                  onClick={attestOnchain}
                  className="px-3 py-1.5 rounded border border-sky-500/50 bg-sky-500/10 hover:bg-sky-500/20 text-sky-200 font-medium text-xs flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" /> Attest Onchain (Solana Memo)
                </button>
                <button
                  onClick={copyBlink}
                  className="px-3 py-1.5 rounded border border-[#2b384c] bg-[#090c10] hover:border-slate-500 text-slate-300 text-xs flex items-center gap-1.5"
                >
                  {copiedBlink ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedBlink ? "Copied Blink URL" : "Copy Solana Blink"}
                </button>
              </div>
              {actionMsg && (
                <div className="mt-2 text-[11px] font-mono-num text-sky-300 break-all">{actionMsg}</div>
              )}
              {simResult && (
                <div className="mt-2 p-2 rounded bg-[#090c10] border border-indigo-500/30 text-[10px] font-mono-num space-y-1">
                  <div className="flex justify-between text-indigo-300">
                    <span>Solana RPC simulateTransaction ({simResult.mode})</span>
                    <span>CU: {simResult.unitsConsumed?.toLocaleString() ?? "—"}</span>
                  </div>
                  {simResult.logs.slice(0, 4).map((l, i) => (
                    <div key={i} className="text-slate-500 truncate">{l}</div>
                  ))}
                </div>
              )}
            </div>

            {/* Jupiter vs CoinGecko Live Execution Comparison */}
            <div className="panel lg:col-span-7 p-4">
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-xs font-semibold text-slate-100">
                  Live Jupiter Swap v1 Route vs. CoinGecko Onchain Reference ({fmtUsd(data.orderUsd)} USDC → {data.token.symbol})
                </h3>
                <span className="text-[10px] font-mono-num text-slate-500">
                  lite-api.jup.ag + CoinGecko /tokens/info
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 font-mono-num">
                <div className="p-2.5 rounded bg-[#090c10] border border-[#1d2634]">
                  <div className="text-[10px] text-slate-500">CoinGecko Ref Price</div>
                  <div className="text-base font-bold text-slate-100">{fmtPrice(data.token.coingeckoPriceUsd)}</div>
                  <div className="text-[10px] text-slate-500">Pool: {data.token.topPoolName || "—"}</div>
                </div>
                <div className="p-2.5 rounded bg-[#090c10] border border-[#1d2634]">
                  <div className="text-[10px] text-slate-500">Jupiter Implied Fill</div>
                  <div className="text-base font-bold text-sky-300">
                    {data.jupiterQuote ? fmtPrice(data.jupiterQuote.impliedTokenPriceUsd) : "No Route"}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    {data.jupiterQuote ? `${data.jupiterQuote.outAmountUi.toFixed(4)} ${data.token.symbol}` : "—"}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#090c10] border border-[#1d2634]">
                  <div className="text-[10px] text-slate-500">Jup vs. CG Deviation</div>
                  <div
                    className={`text-base font-bold ${
                      Math.abs(data.verdict.jupiterVsCoingeckoBps ?? 0) >= 80
                        ? "text-amber-400"
                        : "text-emerald-400"
                    }`}
                  >
                    {fmtBps(data.verdict.jupiterVsCoingeckoBps)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    AMM Model: {fmtBps(data.verdict.ammImpactBps, false)}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#090c10] border border-[#1d2634]">
                  <div className="text-[10px] text-slate-500">Max Size @ 100 bps</div>
                  <div className="text-base font-bold text-slate-100">
                    {fmtUsd(data.verdict.executableAt100BpsUsd, true)}
                  </div>
                  <div className="text-[10px] text-slate-500">
                    Reserve: {fmtUsd(data.token.poolReserveUsd, true)}
                  </div>
                </div>
              </div>

              {data.jupiterQuote && data.jupiterQuote.routeLabels.length > 0 && (
                <div className="mt-3 text-[11px] font-mono-num text-slate-400">
                  <span className="text-slate-500">Active Solana Route: </span>
                  {data.jupiterQuote.routeLabels.join(" → ")}
                </div>
              )}

              {/* Risk Gates Grid */}
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2">
                {data.verdict.checks.map((c, idx) => (
                  <div
                    key={c.id}
                    className={`p-2.5 rounded bg-[#090c10] border border-[#1d2634] flex items-start justify-between gap-2 ${data.verdict.checks.length % 2 === 1 && idx === data.verdict.checks.length - 1 ? "sm:col-span-2" : ""}`}
                  >
                    <div>
                      <div className="text-xs font-medium text-slate-200">{c.label}</div>
                      <div className="text-[11px] font-mono-num text-slate-400 mt-0.5">{c.value}</div>
                      <div className="text-[10px] text-slate-500 mt-0.5">{c.rationale}</div>
                    </div>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono-num font-semibold shrink-0 ${
                        c.severity === "PASS"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : c.severity === "WARN"
                            ? "bg-amber-500/15 text-amber-300"
                            : "bg-red-500/20 text-red-300"
                      }`}
                    >
                      {c.severity}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Smart Money Top Traders + LP-Excluded Top Holders + Paper Blotter */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="panel lg:col-span-6 p-3.5">
              <h3 className="text-xs font-semibold text-slate-100 mb-2">
                Top Realized Traders (Click Any Address to Audit Their Slippage)
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs font-mono-num">
                  <thead className="text-[10px] uppercase text-slate-500 border-b border-[#1d2634]">
                    <tr>
                      <th className="py-1.5 text-left">Wallet</th>
                      <th className="py-1.5 text-right">Realized PnL</th>
                      <th className="py-1.5 text-right">Buys/Sells</th>
                      <th className="py-1.5 text-right">Holding</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#161e2b]">
                    {data.topTraders.map((t) => (
                      <tr key={t.address} className="hover:bg-[#131a25]/60">
                        <td className="py-1.5">
                          <button
                            onClick={() => onAuditWallet(t.address)}
                            className="text-sky-400 hover:underline"
                          >
                            {shortAddr(t.address)}
                          </button>
                        </td>
                        <td className="py-1.5 text-right text-emerald-400">
                          {fmtUsd(t.realizedPnlUsd, true)}
                        </td>
                        <td className="py-1.5 text-right text-slate-400">
                          {t.buyCount.toLocaleString()} / {t.sellCount.toLocaleString()}
                        </td>
                        <td className="py-1.5 text-right">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] ${
                              t.stillHolding
                                ? "bg-emerald-500/15 text-emerald-300"
                                : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            {t.stillHolding ? "HOLDING" : "EXITED"}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="panel lg:col-span-6 p-3.5">
              <h3 className="text-xs font-semibold text-slate-100 mb-2">
                Paper Execution Blotter ({paperTrades.length} recorded {paperTrades.length === 1 ? "check" : "checks"})
              </h3>
              {paperTrades.length === 0 ? (
                <div className="py-8 text-center text-xs font-mono-num text-slate-500">
                  No paper executions recorded yet. Click “Record Paper Execution” above to log a timestamped fill with CoinGecko vs. Jupiter slippage.
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[220px] overflow-y-auto">
                  <table className="w-full text-xs font-mono-num">
                    <thead className="text-[10px] uppercase text-slate-500 border-b border-[#1d2634]">
                      <tr>
                        <th className="py-1.5 text-left">Time</th>
                        <th className="py-1.5 text-left">Asset</th>
                        <th className="py-1.5 text-right">Size</th>
                        <th className="py-1.5 text-right">Jup vs CG</th>
                        <th className="py-1.5 text-right">Gate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#161e2b]">
                      {paperTrades.map((pt) => (
                        <tr key={pt.id}>
                          <td className="py-1.5 text-slate-500">{fmtTime(pt.timestamp)}</td>
                          <td className="py-1.5 font-semibold text-slate-200">{pt.symbol}</td>
                          <td className="py-1.5 text-right text-slate-200">{fmtUsd(pt.orderUsd)}</td>
                          <td className="py-1.5 text-right text-sky-300">{fmtBps(pt.deviationBps)}</td>
                          <td className="py-1.5 text-right">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] ${
                                pt.verdict === "ALLOW"
                                  ? "bg-emerald-500/15 text-emerald-300"
                                  : pt.verdict === "CAUTION"
                                    ? "bg-amber-500/15 text-amber-300"
                                    : "bg-red-500/20 text-red-300"
                              }`}
                            >
                              {pt.verdict}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
