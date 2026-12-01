"use client";

import React from "react";
import { X, ExternalLink, Database, CheckCircle2 } from "lucide-react";
import type { ApiAuditEntry } from "@/lib/coingecko/types";

export function ApiAuditDrawer({
  open,
  onClose,
  entries,
  monthlyRemaining,
  rpmLimit,
}: {
  open: boolean;
  onClose: () => void;
  entries: ApiAuditEntry[];
  monthlyRemaining: number | null;
  rpmLimit: number | null;
}) {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-xs">
      <div className="w-full max-w-xl bg-[#0c1017] border-l border-[#1d2634] h-full flex flex-col">
        <div className="px-4 py-3 border-b border-[#1d2634] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-slate-100">
              Live CoinGecko & Solana API Audit Ledger
            </h2>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded hover:bg-[#182130] text-slate-400 hover:text-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-4 py-2.5 bg-[#101620] border-b border-[#1d2634] flex items-center justify-between text-xs font-mono-num">
          <span className="text-emerald-400 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5" />
            Data by CoinGecko API (Server-Side Proxy · Key Never Exposed)
          </span>
          {monthlyRemaining !== null && (
            <span className="text-slate-400">
              {monthlyRemaining.toLocaleString()} credits · {rpmLimit ?? 500} RPM
            </span>
          )}
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {entries.length === 0 ? (
            <p className="text-xs text-slate-500 p-4 text-center">No API calls recorded yet.</p>
          ) : (
            entries.map((e, idx) => (
              <div
                key={`${e.id}-${idx}`}
                className="p-2.5 rounded border border-[#1d2634] bg-[#0f141c] text-xs font-mono-num"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                        e.provider === "coingecko"
                          ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                          : e.provider === "jupiter"
                            ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                            : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                      }`}
                    >
                      {e.provider}
                    </span>
                    <span className="text-slate-100 truncate">{e.endpoint}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 text-[11px]">
                    <span className="text-emerald-400">{e.status}</span>
                    <span className="text-slate-400">
                      {e.cacheHit ? "CACHE" : `${e.latencyMs}ms`}
                    </span>
                    {e.docsUrl && (
                      <a
                        href={e.docsUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sky-400 hover:text-sky-300"
                        title="Open CoinGecko API Reference"
                      >
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
                {e.params && (
                  <div className="mt-1 text-[11px] text-slate-400 break-all">{e.params}</div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
