import { NextResponse } from "next/server";
import type { ApiAuditEntry } from "@/lib/coingecko/types";
import {
  fetchMultiTokens,
  fetchSolanaMegafilterPools,
  fetchXStocksCatalog,
} from "@/lib/coingecko/queries";
import { computeAmmImpact, computeLpBreakeven } from "@/lib/quant/amm";
import { computeRwaBasisRow, getNyseSession, type RwaBasisRow } from "@/lib/quant/rwa-basis";

export const dynamic = "force-dynamic";

export async function GET() {
  const audit: ApiAuditEntry[] = [];
  try {
    const [xstocks, megafilter] = await Promise.all([
      fetchXStocksCatalog(audit),
      fetchSolanaMegafilterPools(
        {
          reserve_in_usd_min: 50_000,
          h24_volume_usd_min: 100_000,
          pool_created_hour_min: 24,
          tx_count_min: 300,
          sort: "h6_trending",
        },
        audit
      ),
    ]);

    // Map top xStocks by volume that have a real Solana mint
    const solXStocks = xstocks.topMarkets
      .map((m) => ({ market: m, solanaMint: xstocks.solanaMintsByCoinId.get(m.id) }))
      .filter((x): x is { market: typeof xstocks.topMarkets[number]; solanaMint: string } => Boolean(x.solanaMint))
      .slice(0, 15);

    const multiRes = await fetchMultiTokens(
      solXStocks.map((x) => x.solanaMint),
      audit
    );
    const onchainByMint = new Map(multiRes.tokens.map((t) => [t.address, t]));

    const rwaRows: RwaBasisRow[] = [];
    for (const item of solXStocks) {
      const oc = onchainByMint.get(item.solanaMint);
      if (!oc || oc.priceUsd <= 0 || item.market.current_price <= 0) continue;
      rwaRows.push(
        computeRwaBasisRow({
          rwaId: item.market.id,
          coinId: item.market.id,
          symbol: item.market.symbol.toUpperCase(),
          name: item.market.name,
          solanaMint: item.solanaMint,
          imageUrl: item.market.image,
          solanaDexPriceUsd: oc.priceUsd,
          referencePriceUsd: item.market.current_price,
          referenceSource: "CoinGecko Global Composite (CEX+DEX)",
          solanaReserveUsd: oc.totalReserveUsd,
          volume24hUsd: oc.volume24hUsd || item.market.total_volume,
          priceChange24hPct: item.market.price_change_percentage_24h ?? 0,
        })
      );
    }
    rwaRows.sort((a, b) => b.absBasisBps - a.absBasisBps);

    // Enrich Solana long-tail megafilter pools with executable 100bps size + 30d LP APR vs -25% move IL
    const longTailPools = megafilter.pools.slice(0, 16).map((p) => {
      const a = p.attributes;
      const reserveUsd = Number(a.reserve_in_usd ?? 0) || 0;
      const vol24h = Number(a.volume_usd?.h24 ?? 0) || 0;
      const amm = computeAmmImpact({ orderUsd: 10_000, poolReserveUsd: reserveUsd });
      const lp30d = computeLpBreakeven({
        depositUsd: 10_000,
        poolReserveUsd: reserveUsd,
        volume24hUsd: vol24h,
        feeTierBps: 25,
        priceMovePct: 30,
        horizonDays: 30,
      });
      const baseId = p.relationships?.base_token?.data?.id ?? "";
      const baseMint = baseId.startsWith("solana_") ? baseId.slice("solana_".length) : "";
      const buys24 = a.transactions?.h24?.buys ?? 0;
      const sells24 = a.transactions?.h24?.sells ?? 0;
      return {
        poolAddress: a.address,
        poolName: a.name,
        dex: p.relationships?.dex?.data?.id ?? "solana",
        baseMint,
        priceUsd: Number(a.base_token_price_usd ?? 0) || 0,
        reserveUsd,
        fdvUsd: Number(a.fdv_usd ?? 0) || 0,
        volume24hUsd: vol24h,
        change1hPct: Number(a.price_change_percentage?.h1 ?? 0) || 0,
        change24hPct: Number(a.price_change_percentage?.h24 ?? 0) || 0,
        buySellRatio: sells24 > 0 ? buys24 / sells24 : buys24 > 0 ? 2 : 1,
        tx24h: buys24 + sells24,
        executableAt100BpsUsd: amm.executableAt100BpsUsd,
        impact10kBps: amm.priceImpactBps,
        estimatedFeeAprPct: lp30d.estimatedFeeAprPct,
        lpBreakevenDaysAt30PctMove: lp30d.breakevenDays,
        poolCreatedAt: a.pool_created_at,
      };
    });

    return NextResponse.json({
      nyseSession: getNyseSession(),
      xstocksEcosystem: {
        marketCapUsd: xstocks.issuerMarketCapUsd,
        volume24hUsd: xstocks.issuerVolume24hUsd,
        solanaCount: xstocks.solanaMintsByCoinId.size,
      },
      rwaRows,
      longTailPools,
      defaultWsPools: longTailPools.slice(0, 3).map((p) => p.poolAddress),
      auditTrail: audit,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load desk data", auditTrail: audit },
      { status: 500 }
    );
  }
}
