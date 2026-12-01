import crypto from "node:crypto";
import type { ApiAuditEntry } from "../coingecko/types";
import { pushGlobalAudit } from "../coingecko/client";
import { USDC_MINT } from "./presets";

const DEFAULT_JUP = "https://lite-api.jup.ag/swap/v1";

export interface JupiterQuoteSummary {
  inputMint: string;
  outputMint: string;
  inAmountUsdc: number;
  outAmountRaw: string;
  outAmountUi: number;
  impliedTokenPriceUsd: number;
  priceImpactPct: number;
  routeLabels: string[];
  rawQuote: Record<string, unknown>;
}

export async function fetchJupiterBuyQuote(params: {
  outputMint: string;
  outputDecimals: number;
  orderUsd: number;
  slippageBps?: number;
  audit?: ApiAuditEntry[];
}): Promise<JupiterQuoteSummary | null> {
  const base = process.env.JUPITER_API_BASE?.trim() || DEFAULT_JUP;
  const inAmountAtomic = Math.max(1_000_000, Math.round(params.orderUsd * 1e6)); // USDC has 6 decimals
  const slippageBps = params.slippageBps ?? 100;
  const qs = new URLSearchParams({
    inputMint: USDC_MINT,
    outputMint: params.outputMint,
    amount: String(inAmountAtomic),
    slippageBps: String(slippageBps),
  }).toString();

  const started = Date.now();
  try {
    const res = await fetch(`${base}/quote?${qs}`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    const entry: ApiAuditEntry = {
      id: crypto.randomUUID().slice(0, 8),
      provider: "jupiter",
      endpoint: "/swap/v1/quote",
      params: `USDC->${params.outputMint.slice(0, 8)}… ($${params.orderUsd})`,
      status: res.status,
      latencyMs: Date.now() - started,
      cacheHit: false,
      timestamp: new Date().toISOString(),
      docsUrl: "https://dev.jup.ag/docs/swap-api/get-quote",
    };
    params.audit?.push(entry);
    pushGlobalAudit(entry);

    if (!res.ok) return null;
    const raw = (await res.json()) as {
      inAmount?: string;
      outAmount?: string;
      priceImpactPct?: string;
      routePlan?: Array<{ swapInfo?: { label?: string } }>;
    };
    const outRaw = Number(raw.outAmount ?? 0);
    if (!Number.isFinite(outRaw) || outRaw <= 0) return null;
    const outUi = outRaw / 10 ** params.outputDecimals;
    const inUi = Number(raw.inAmount ?? inAmountAtomic) / 1e6;
    const impliedTokenPriceUsd = outUi > 0 ? inUi / outUi : 0;
    const routeLabels = Array.from(
      new Set((raw.routePlan ?? []).map((r) => r.swapInfo?.label).filter((x): x is string => Boolean(x)))
    );

    return {
      inputMint: USDC_MINT,
      outputMint: params.outputMint,
      inAmountUsdc: inUi,
      outAmountRaw: String(raw.outAmount ?? "0"),
      outAmountUi: outUi,
      impliedTokenPriceUsd,
      priceImpactPct: Number(raw.priceImpactPct ?? 0) * 100,
      routeLabels,
      rawQuote: raw as Record<string, unknown>,
    };
  } catch {
    return null;
  }
}
