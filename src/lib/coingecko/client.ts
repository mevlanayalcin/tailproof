import crypto from "node:crypto";
import type { ApiAuditEntry } from "./types";

const PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const DOCS_MAP: Array<[RegExp, string]> = [
  [/^\/onchain\/pools\/megafilter/, "https://docs.coingecko.com/reference/pools-megafilter"],
  [/^\/onchain\/networks\/[^/]+\/pools\/[^/]+\/ohlcv/, "https://docs.coingecko.com/reference/pool-ohlcv-contract-address"],
  [/^\/onchain\/networks\/[^/]+\/pools\/[^/]+\/trades/, "https://docs.coingecko.com/reference/pool-trades-contract-address"],
  [/^\/onchain\/networks\/[^/]+\/tokens\/multi/, "https://docs.coingecko.com/reference/tokens-data-contract-addresses"],
  [/^\/onchain\/networks\/[^/]+\/tokens\/[^/]+\/info/, "https://docs.coingecko.com/reference/token-info-contract-address"],
  [/^\/onchain\/networks\/[^/]+\/tokens\/[^/]+\/top_holders/, "https://docs.coingecko.com/reference/top-token-holders-token-address"],
  [/^\/onchain\/networks\/[^/]+\/tokens\/[^/]+\/top_traders/, "https://docs.coingecko.com/reference/top-token-traders-token-address"],
  [/^\/onchain\/networks\/[^/]+\/tokens\/[^/]+\/pools/, "https://docs.coingecko.com/reference/top-pools-contract-address"],
  [/^\/onchain\/networks\/[^/]+\/wallets\/[^/]+\/trades/, "https://docs.coingecko.com/reference/wallet-trades-network"],
  [/^\/onchain\/wallets\/[^/]+\/pnl/, "https://docs.coingecko.com/reference/wallet-pnl"],
  [/^\/onchain\/wallets\/[^/]+\/balances/, "https://docs.coingecko.com/reference/wallet-token-balances"],
  [/^\/rwas\/issuers/, "https://docs.coingecko.com/reference/rwas-issuers-id"],
  [/^\/rwas\/[^/]+\/tickers/, "https://docs.coingecko.com/reference/rwas-id-tickers"],
  [/^\/rwas\//, "https://docs.coingecko.com/reference/rwas-id"],
  [/^\/coins\/markets/, "https://docs.coingecko.com/reference/coins-markets"],
  [/^\/key/, "https://docs.coingecko.com/reference/api-usage"],
];

function resolveDocsUrl(path: string): string {
  for (const [re, url] of DOCS_MAP) {
    if (re.test(path)) return url;
  }
  return "https://docs.coingecko.com/reference/endpoint-overview";
}

interface CacheSlot {
  expiresAt: number;
  data: unknown;
  status: number;
}

const g = globalThis as unknown as {
  __tailproofCgCache?: Map<string, CacheSlot>;
  __tailproofInFlight?: Map<string, Promise<{ data: unknown; status: number }>>;
  __tailproofAuditRing?: ApiAuditEntry[];
};

const cache = (g.__tailproofCgCache ??= new Map<string, CacheSlot>());
const inFlight = (g.__tailproofInFlight ??= new Map<string, Promise<{ data: unknown; status: number }>>());
const auditRing = (g.__tailproofAuditRing ??= []);

export function pushGlobalAudit(entry: ApiAuditEntry) {
  auditRing.unshift(entry);
  if (auditRing.length > 120) auditRing.length = 120;
}

export function getRecentGlobalAudit(limit = 40): ApiAuditEntry[] {
  return auditRing.slice(0, limit);
}

export function hasCoinGeckoKey(): boolean {
  return Boolean(process.env.COINGECKO_API_KEY && process.env.COINGECKO_API_KEY.trim().length > 8);
}

export async function cgGet<T>(
  path: string,
  params?: Record<string, string | number | boolean | undefined>,
  options?: { ttlMs?: number; auditCollector?: ApiAuditEntry[] }
): Promise<T> {
  const apiKey = process.env.COINGECKO_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("COINGECKO_API_KEY is missing in server environment (.env.local).");
  }

  const sp = new URLSearchParams();
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null && v !== "") {
        sp.set(k, String(v));
      }
    }
  }
  const qs = sp.toString();
  const cacheKey = `${path}?${qs}`;
  const ttlMs = options?.ttlMs ?? 30_000;
  const now = Date.now();

  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > now) {
    const entry: ApiAuditEntry = {
      id: crypto.randomUUID().slice(0, 8),
      provider: "coingecko",
      endpoint: path,
      params: qs,
      status: hit.status,
      latencyMs: 1,
      cacheHit: true,
      timestamp: new Date().toISOString(),
      docsUrl: resolveDocsUrl(path),
    };
    options?.auditCollector?.push(entry);
    pushGlobalAudit(entry);
    return hit.data as T;
  }

  const started = Date.now();
  let promise = inFlight.get(cacheKey);
  if (!promise) {
    const url = `${PRO_BASE}${path}${qs ? `?${qs}` : ""}`;
    promise = (async () => {
      const res = await fetch(url, {
        headers: {
          "x-cg-pro-api-key": apiKey,
          Accept: "application/json",
          "User-Agent": "TailProof/1.0",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        throw new Error(`CoinGecko ${path} HTTP ${res.status}: ${errText.slice(0, 220)}`);
      }
      const data = await res.json();
      return { data, status: res.status };
    })();
    inFlight.set(cacheKey, promise);
  }

  try {
    const { data, status } = await promise;
    if (ttlMs > 0) {
      cache.set(cacheKey, { data, status, expiresAt: Date.now() + ttlMs });
      // Bound cache size cleanly
      if (cache.size > 400) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey) cache.delete(oldestKey);
      }
    }
    const entry: ApiAuditEntry = {
      id: crypto.randomUUID().slice(0, 8),
      provider: "coingecko",
      endpoint: path,
      params: qs,
      status,
      latencyMs: Date.now() - started,
      cacheHit: false,
      timestamp: new Date().toISOString(),
      docsUrl: resolveDocsUrl(path),
    };
    options?.auditCollector?.push(entry);
    pushGlobalAudit(entry);
    return data as T;
  } finally {
    inFlight.delete(cacheKey);
  }
}
