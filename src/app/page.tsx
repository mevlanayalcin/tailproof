"use client";

import React, { useCallback, useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { Activity, BarChart3, Globe2, ShieldCheck, Database } from "lucide-react";
import type { ApiAuditEntry } from "@/lib/coingecko/types";
import { ForensicsDesk } from "@/components/ForensicsDesk";
import { BacktestDesk } from "@/components/BacktestDesk";
import { RwaLongTailDesk } from "@/components/RwaLongTailDesk";
import { PreTradeDesk } from "@/components/PreTradeDesk";
import { ApiAuditDrawer } from "@/components/ApiAuditDrawer";
import { fmtPrice } from "@/lib/format";

const WalletMultiButton = dynamic(
  () => import("@solana/wallet-adapter-react-ui").then((m) => m.WalletMultiButton),
  { ssr: false }
);

type TabId = "forensics" | "backtest" | "desk" | "pretrade";

interface HealthState {
  solanaSlot: number | null;
  solPriceUsd: number | null;
  coingeckoUsage: {
    current_remaining_monthly_calls: number;
    rate_limit_request_per_minute: number;
  } | null;
}

export default function TailProofTerminal() {
  const [activeTab, setActiveTab] = useState<TabId>("forensics");
  const [selectedWallet, setSelectedWallet] = useState<string | undefined>(undefined);
  const [selectedMint, setSelectedMint] = useState<string | undefined>(undefined);
  const [auditOpen, setAuditOpen] = useState(false);
  const [auditEntries, setAuditEntries] = useState<ApiAuditEntry[]>([]);
  const [health, setHealth] = useState<HealthState | null>(null);

  const mergeAudit = useCallback((entries: ApiAuditEntry[]) => {
    setAuditEntries((prev) => {
      const seen = new Set<string>();
      const out: ApiAuditEntry[] = [];
      for (const e of [...entries, ...prev]) {
        if (seen.has(e.id)) continue;
        seen.add(e.id);
        out.push(e);
        if (out.length >= 80) break;
      }
      return out;
    });
  }, []);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((j) => {
        setHealth(j);
        if (j.recentAudit) mergeAudit(j.recentAudit);
      })
      .catch(() => {});
  }, [mergeAudit]);

  const handleInspectMint = useCallback((mint: string) => {
    setSelectedMint(mint);
    setActiveTab("pretrade");
  }, []);

  const handleAuditWallet = useCallback((wallet: string) => {
    setSelectedWallet(wallet);
    setActiveTab("forensics");
  }, []);

  const tabs: Array<{ id: TabId; label: string; sub: string; icon: React.ReactNode }> = [
    {
      id: "forensics",
      label: "Execution Forensics",
      sub: "Wallet slippage & MEV tax",
      icon: <Activity className="w-3.5 h-3.5" />,
    },
    {
      id: "backtest",
      label: "Backtest Lab",
      sub: "Survivorship-bias-free",
      icon: <BarChart3 className="w-3.5 h-3.5" />,
    },
    {
      id: "desk",
      label: "xStocks & Long-Tail",
      sub: "RWA basis · Live WS · LP IL",
      icon: <Globe2 className="w-3.5 h-3.5" />,
    },
    {
      id: "pretrade",
      label: "Pre-Trade Guard",
      sub: "Jupiter vs CG · Blinks",
      icon: <ShieldCheck className="w-3.5 h-3.5" />,
    },
  ];

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Institutional Navigation Bar */}
      <header className="sticky top-0 z-30 bg-[#090c10]/95 backdrop-blur border-b border-[#1d2634]">
        <div className="max-w-[1440px] mx-auto px-4 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-7 h-7 rounded bg-[#141b26] border border-sky-500/40 flex items-center justify-center font-mono-num text-xs font-bold text-sky-300">
              TP
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight text-slate-100">TailProof</span>
                <span className="text-[10px] font-mono-num px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  SOLANA QUANT DESK
                </span>
              </div>
              <div className="text-[10px] text-slate-500 hidden sm:block">
                Execution Forensics · Survivorship-Bias-Free Backtesting · xStocks Basis · Pre-Trade Guard
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {health?.solPriceUsd && (
              <div className="hidden xl:flex items-center gap-3 px-2.5 py-1 rounded bg-[#0f141c] border border-[#1d2634] text-[11px] font-mono-num text-slate-400">
                <span>
                  SOL <strong className="text-slate-100">{fmtPrice(health.solPriceUsd)}</strong>
                </span>
                {health.solanaSlot && (
                  <span>
                    Slot <strong className="text-sky-300">{health.solanaSlot.toLocaleString()}</strong>
                  </span>
                )}
              </div>
            )}

            <button
              onClick={() => setAuditOpen(true)}
              className="h-8 px-2.5 rounded bg-[#0f141c] border border-[#233044] hover:border-emerald-400/60 text-xs font-mono-num text-slate-200 flex items-center gap-1.5"
            >
              <Database className="w-3.5 h-3.5 text-emerald-400" />
              <span>API Audit</span>
              <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300 text-[10px]">
                {auditEntries.length}
              </span>
            </button>

            <WalletMultiButton />
          </div>
        </div>

        {/* Desk Tab Switcher */}
        <div className="max-w-[1440px] mx-auto px-4 border-t border-[#141b26] flex items-center gap-1 overflow-x-auto">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`px-3.5 py-2.5 text-xs flex items-center gap-2 border-b-2 transition whitespace-nowrap ${
                activeTab === t.id
                  ? "border-sky-400 text-slate-100 font-semibold"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              <span className={activeTab === t.id ? "text-sky-400" : "text-slate-500"}>{t.icon}</span>
              <span>{t.label}</span>
              <span className="hidden md:inline text-[10px] font-mono-num text-slate-500">
                · {t.sub}
              </span>
            </button>
          ))}
        </div>
      </header>

      {/* Main Active Desk */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 py-4">
        {activeTab === "forensics" && (
          <ForensicsDesk
            initialWallet={selectedWallet}
            onAuditEntries={mergeAudit}
            onInspectMint={handleInspectMint}
          />
        )}
        {activeTab === "backtest" && <BacktestDesk onAuditEntries={mergeAudit} />}
        {activeTab === "desk" && (
          <RwaLongTailDesk onAuditEntries={mergeAudit} onInspectMint={handleInspectMint} />
        )}
        {activeTab === "pretrade" && (
          <PreTradeDesk
            initialMint={selectedMint}
            onAuditEntries={mergeAudit}
            onAuditWallet={handleAuditWallet}
          />
        )}
      </main>

      {/* Attribution Footer (Per CoinGecko Attribution Guide) */}
      <footer className="border-t border-[#1d2634] bg-[#090c10] py-3 px-4">
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px] font-mono-num text-slate-500">
          <div className="flex items-center gap-3">
            <a
              href="https://www.coingecko.com/en/api"
              target="_blank"
              rel="noreferrer"
              className="text-emerald-400 hover:text-emerald-300 font-semibold"
            >
              Data by CoinGecko API
            </a>
            <span>·</span>
            <span>Solana Mainnet RPC & Jupiter Swap v1</span>
          </div>
          <div>
            Quantitative analytics & execution telemetry — not financial advice. Every figure traceable via API Audit Ledger.
          </div>
        </div>
      </footer>

      <ApiAuditDrawer
        open={auditOpen}
        onClose={() => setAuditOpen(false)}
        entries={auditEntries}
        monthlyRemaining={health?.coingeckoUsage?.current_remaining_monthly_calls ?? null}
        rpmLimit={health?.coingeckoUsage?.rate_limit_request_per_minute ?? null}
      />
    </div>
  );
}
