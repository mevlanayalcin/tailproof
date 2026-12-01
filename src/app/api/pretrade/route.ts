import { NextRequest, NextResponse } from "next/server";
import type { ApiAuditEntry } from "@/lib/coingecko/types";
import { fetchTokenSecurityBundle, fetchXStocksCatalog } from "@/lib/coingecko/queries";
import { fetchJupiterBuyQuote } from "@/lib/solana/jupiter";
import { evaluatePreTradeRisk } from "@/lib/quant/risk-gates";
import { TOKEN_PRESETS } from "@/lib/solana/presets";

export const dynamic = "force-dynamic";

const SOLANA_ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function GET(req: NextRequest) {
  const mint = req.nextUrl.searchParams.get("mint")?.trim() || TOKEN_PRESETS[0].mint;
  const orderUsd = Math.max(50, Math.min(1_000_000, Number(req.nextUrl.searchParams.get("orderUsd") ?? 5000) || 5000));

  if (!SOLANA_ADDR_RE.test(mint)) {
    return NextResponse.json({ error: "Invalid Solana token mint address." }, { status: 400 });
  }

  const audit: ApiAuditEntry[] = [];
  try {
    const [bundle, xstocks] = await Promise.all([
      fetchTokenSecurityBundle(mint, audit),
      fetchXStocksCatalog(audit).catch(() => null),
    ]);

    const xstockMintSet = new Set<string>(xstocks ? Array.from(xstocks.solanaMintsByCoinId.values()) : []);
    const isRwa =
      xstockMintSet.has(mint) ||
      Boolean(bundle.info?.symbol?.endsWith("x")) && /xstock/i.test(bundle.info?.name ?? "");
    const assetClass = isRwa ? "RWA_XSTOCK" : "SPL";
    const decimals = bundle.info?.decimals ?? (isRwa ? 8 : 6);

    const topPool = bundle.topPools[0];
    const poolReserveUsd = Number(topPool?.attributes?.reserve_in_usd ?? 0) || 0;
    const cgPriceUsd = Number(topPool?.attributes?.base_token_price_usd ?? 0) || 0;
    const poolCreatedAt = topPool?.attributes?.pool_created_at;
    const poolAgeHours = poolCreatedAt
      ? Math.max(0, (Date.now() - new Date(poolCreatedAt).getTime()) / 3_600_000)
      : null;

    // Strip known liquidity pool vault addresses from top-10 holder concentration
    const poolAddrs = new Set(bundle.topPools.map((p) => p.attributes.address));
    const filteredHolders = bundle.topHolders.filter(
      (h) =>
        !poolAddrs.has(h.address) &&
        !(h.label && /pool|raydium|orca|meteora|vault|lp|authority/i.test(h.label))
    );
    const top10ExLpPct =
      filteredHolders.length > 0
        ? filteredHolders.slice(0, 10).reduce((s, h) => s + (Number(h.percentage) || 0), 0)
        : bundle.info?.holders?.distribution_percentage?.top_10
          ? Number(bundle.info.holders.distribution_percentage.top_10)
          : null;

    const jupiterQuote = await fetchJupiterBuyQuote({
      outputMint: mint,
      outputDecimals: decimals,
      orderUsd,
      audit,
    });

    const effectiveCgPrice =
      cgPriceUsd > 0 ? cgPriceUsd : jupiterQuote?.impliedTokenPriceUsd ?? 0;

    const verdict = evaluatePreTradeRisk({
      assetClass,
      symbol: bundle.info?.symbol ?? mint.slice(0, 6),
      orderUsd,
      poolReserveUsd,
      coingeckoPriceUsd: effectiveCgPrice,
      jupiterImpliedPriceUsd: jupiterQuote?.impliedTokenPriceUsd ?? null,
      jupiterPriceImpactPct: jupiterQuote?.priceImpactPct ?? null,
      gtScore: bundle.info?.gt_score ?? null,
      mintAuthority: bundle.info?.mint_authority ?? "unknown",
      freezeAuthority: bundle.info?.freeze_authority ?? "unknown",
      top10ExLpPct,
      devHoldingPct:
        bundle.info?.developer_holding_percentage !== undefined &&
        bundle.info?.developer_holding_percentage !== null
          ? Number(bundle.info.developer_holding_percentage)
          : null,
      poolAgeHours,
    });

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3100";
    const blinkActionUrl = `${appUrl}/api/actions/risk-check?mint=${mint}&orderUsd=${orderUsd}`;

    return NextResponse.json({
      mint,
      assetClass,
      orderUsd,
      token: {
        name: bundle.info?.name ?? mint.slice(0, 8),
        symbol: bundle.info?.symbol ?? "TOKEN",
        decimals,
        imageUrl: bundle.info?.image_url ?? null,
        coingeckoCoinId: bundle.info?.coingecko_coin_id ?? null,
        gtScore: bundle.info?.gt_score ?? null,
        gtScoreDetails: bundle.info?.gt_score_details ?? null,
        holderCount: bundle.info?.holders?.count ?? null,
        mintAuthority: bundle.info?.mint_authority ?? "unknown",
        freezeAuthority: bundle.info?.freeze_authority ?? "unknown",
        coingeckoPriceUsd: effectiveCgPrice,
        topPoolAddress: topPool?.attributes?.address ?? null,
        topPoolName: topPool?.attributes?.name ?? null,
        poolReserveUsd,
        poolAgeHours,
      },
      topHoldersExLp: filteredHolders.slice(0, 10),
      topTraders: bundle.topTraders.slice(0, 6).map((t) => ({
        address: t.address,
        realizedPnlUsd: Number(t.realized_pnl_usd ?? 0) || 0,
        unrealizedPnlUsd: Number(t.unrealized_pnl_usd ?? 0) || 0,
        stillHolding: Number(t.token_balance ?? 0) > 0,
        buyCount: t.total_buy_count,
        sellCount: t.total_sell_count,
      })),
      jupiterQuote,
      verdict,
      blinkActionUrl,
      presets: TOKEN_PRESETS,
      auditTrail: audit,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Pre-trade audit failed", auditTrail: audit },
      { status: 500 }
    );
  }
}
