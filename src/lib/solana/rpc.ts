import crypto from "node:crypto";
import { Connection } from "@solana/web3.js";
import type { ApiAuditEntry } from "../coingecko/types";
import { pushGlobalAudit } from "../coingecko/client";

const FALLBACK_RPCS = [
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
];

export function getSolanaRpcUrl(): string {
  return process.env.SOLANA_RPC_URL?.trim() || FALLBACK_RPCS[0];
}

export function getSolanaRpcPool(): string[] {
  const custom = process.env.SOLANA_RPC_URL?.trim();
  return Array.from(
    new Set([custom && custom !== "https://api.mainnet-beta.solana.com" ? custom : null, ...FALLBACK_RPCS].filter((x): x is string => Boolean(x)))
  );
}

export async function withSolanaMainnetConnection<T>(
  fn: (conn: Connection) => Promise<T>,
  timeoutMs = 6_000
): Promise<T> {
  let lastErr: unknown = null;
  for (const rpcUrl of getSolanaRpcPool()) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const conn = new Connection(rpcUrl, {
        commitment: "confirmed",
        disableRetryOnRateLimit: true,
      });
      return await Promise.race([
        fn(conn),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`Solana RPC timeout after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
    } catch (err) {
      lastErr = err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("All Solana RPC endpoints failed");
}

async function rpcCall<T>(method: string, params: unknown[], audit?: ApiAuditEntry[]): Promise<T> {
  let lastErr: unknown = null;
  for (const rpcUrl of getSolanaRpcPool()) {
    const started = Date.now();
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        cache: "no-store",
        signal: AbortSignal.timeout(5_000),
      });
      if (!res.ok) throw new Error(`Solana RPC HTTP ${res.status}`);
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
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("All Solana RPC endpoints failed");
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
