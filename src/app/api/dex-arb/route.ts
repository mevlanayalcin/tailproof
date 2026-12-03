import { NextResponse } from "next/server";
import { cgGet } from "@/lib/coingecko/client";
import type { ApiAuditEntry, CgPoolItem } from "@/lib/coingecko/types";
import { computeCrossDexDislocation, type CrossDexDislocation } from "@/lib/quant/dex-arb";

export const dynamic = "force-dynamic";

const ARB_WATCHLIST = [
  { symbol: "SOL", mint: "So11111111111111111111111111111111111111112" },
  { symbol: "JUP", mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN" },
  { symbol: "BONK", mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263" },
  { symbol: "TRUMP", mint: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN" },
  { symbol: "TSLAx", mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB" },
  { symbol: "NVDAx", mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh" },
];

export async function GET() {
  try {
    const audit: ApiAuditEntry[] = [];
    const results = await Promise.all(
      ARB_WATCHLIST.map(async (item) => {
        try {
          const raw = await cgGet<{ data?: CgPoolItem[] }>(
            `/onchain/networks/solana/tokens/${item.mint}/pools`,
            { page: 1 },
            { ttlMs: 30_000, auditCollector: audit }
          );
          const pools = (raw.data ?? []).map((p) => {
            const baseId = p.relationships?.base_token?.data?.id?.replace(/^solana_/, "") || "";
            const isBase = baseId === item.mint;
            const rawPrice = isBase
              ? Number(p.attributes?.base_token_price_usd ?? 0)
              : Number(p.attributes?.quote_token_price_usd ?? 0);
            return {
              poolAddress: p.attributes?.address || "",
              poolName: p.attributes?.name || item.symbol,
              dex: p.relationships?.dex?.data?.id || "solana-dex",
              priceUsd: rawPrice,
              reserveUsd: Number(p.attributes?.reserve_in_usd ?? 0),
              volume24hUsd: Number(p.attributes?.volume_usd?.h24 ?? 0),
            };
          });
          return computeCrossDexDislocation({
            symbol: item.symbol,
            mint: item.mint,
            pools,
          });
        } catch {
          return null;
        }
      })
    );

    const dislocations = results
      .filter((r): r is CrossDexDislocation => r !== null)
      .sort((a, b) => b.grossSpreadBps - a.grossSpreadBps);

    return NextResponse.json({
      scannedAssets: ARB_WATCHLIST.length,
      dislocations,
      fetchedAt: new Date().toISOString(),
      auditTrail: audit,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Cross-DEX scanner failed" },
      { status: 500 }
    );
  }
}
