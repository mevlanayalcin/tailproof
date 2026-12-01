import crypto from "node:crypto";
import type { ApiAuditEntry } from "../coingecko/types";
import { pushGlobalAudit } from "../coingecko/client";

const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";

export function getSolanaRpcUrl(): string {
  return process.env.SOLANA_RPC_URL?.trim() || DEFAULT_RPC;
}

async function rpcCall<T>(method: string, params: unknown[], audit?: ApiAuditEntry[]): Promise<T> {
  const started = Date.now();
  const res = await fetch(getSolanaRpcUrl(), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    cache: "no-store",
    signal: AbortSignal.timeout(8_000),
  });
  const json = (await res.json()) as { result?: T; error?: { message: string } };
  const entry: ApiAuditEntry = {
    id: crypto.randomUUID().slice(0, 8),
    provider: "solana-rpc",
    endpoint: `rpc:${method}`,
    params: typeof params[0] === "string" ? params[0].slice(0, 20) + "…" : "",
    status: res.status,
    latencyMs: Date.now() - started,
    cacheHit: false,
    timestamp: new Date().toISOString(),
    docsUrl: "https://solana.com/docs/rpc",
  };
  audit?.push(entry);
  pushGlobalAudit(entry);
  if (json.error) throw new Error(json.error.message);
  return json.result as T;
}

export async function fetchSolanaSlot(audit?: ApiAuditEntry[]): Promise<number> {
  return rpcCall<number>("getSlot", [], audit);
}

export async function fetchTxExecutionMeta(
  txHash: string,
  audit?: ApiAuditEntry[]
): Promise<{ feeLamports: number; computeUnits: number | null; slot: number } | null> {
  try {
    const tx = await rpcCall<{
      slot?: number;
      meta?: { fee?: number; computeUnitsConsumed?: number };
    } | null>(
      "getTransaction",
      [txHash, { encoding: "json", maxSupportedTransactionVersion: 0 }],
      audit
    );
    if (!tx?.meta) return null;
    return {
      feeLamports: Number(tx.meta.fee ?? 5000),
      computeUnits: tx.meta.computeUnitsConsumed ?? null,
      slot: Number(tx.slot ?? 0),
    };
  } catch {
    return null;
  }
}

export async function fetchMedianPriorityFeeMicroLamports(): Promise<number> {
  try {
    const res = await rpcCall<Array<{ prioritizationFee: number }>>("getRecentPrioritizationFees", [[]]);
    const fees = (res ?? []).map((x) => x.prioritizationFee).filter((x) => x > 0).sort((a, b) => a - b);
    if (fees.length === 0) return 25_000;
    return fees[Math.floor(fees.length / 2)];
  } catch {
    return 25_000;
  }
}
