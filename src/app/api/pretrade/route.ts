import { NextRequest, NextResponse } from "next/server";
import type { ApiAuditEntry } from "@/lib/coingecko/types";
import { fetchTokenSecurityBundle, fetchXStocksCatalog } from "@/lib/coingecko/queries";
import { fetchJupiterBuyQuote } from "@/lib/solana/jupiter";
import { evaluatePreTradeRisk } from "@/lib/quant/risk-gates";
import { TOKEN_PRESETS } from "@/lib/solana/presets";

export const dynamic = "force-dynamic";

const SOLANA_ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const pretradeRateHits = new Map<string, number[]>();
function checkPretradeRateLimit(req: NextRequest, maxPerMin = 30): boolean {
  const ip =
    req.headers.get("x-real-ip")?.trim() ||
    req.headers.get("x-forwarded-for")?.split(",").pop()?.trim() ||
    "local";
  const now = Date.now();
  if (pretradeRateHits.size > 500) {
    for (const [k, v] of pretradeRateHits) {
      if (!v.some((ts) => now - ts < 60_000)) pretradeRateHits.delete(k);
    }
  }
  const recent = (pretradeRateHits.get(ip) ?? []).filter((ts) => now - ts < 60_000);
  if (recent.length >= maxPerMin) return false;
  recent.push(now);
  pretradeRateHits.set(ip, recent);
  return true;
}

export async function GET(req: NextRequest) {
  if (!checkPretradeRateLimit(req, 30)) {
    return NextResponse.json({ error: "Rate limit exceeded (30 pre-trade checks/min per IP)." }, { status: 429 });
  }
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

    const xstockMintSet = new Set<string>([
      ...TOKEN_PRESETS.filter((t) => t.assetClass === "RWA_XSTOCK").map((t) => t.mint),
      ...(xstocks ? Array.from(xstocks.solanaMintsByCoinId.values()) : []),
    ]);
    const isRwa = xstockMintSet.has(mint);
    const assetClass = isRwa ? "RWA_XSTOCK" : "SPL";
    const decimals = bundle.info?.decimals ?? (isRwa ? 8 : 6);

    const topPool =
      bundle.topPools.find((p) => (p.relationships?.base_token?.data?.id ?? "").endsWith(`_${mint}`)) ??
      bundle.topPools[0];
    // Require a positive base_token relationship match before using base_token_price_usd
    const topPoolBaseId = topPool?.relationships?.base_token?.data?.id ?? "";
    const isBaseMatch = Boolean(topPool && topPoolBaseId && topPoolBaseId.endsWith(`_${mint}`));
    const poolReserveUsd = Number(topPool?.attributes?.reserve_in_usd ?? 0) || 0;
    const cgPriceUsd = isBaseMatch ? Number(topPool?.attributes?.base_token_price_usd ?? 0) || 0 : 0;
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
        : null;
    const top10UnfilteredPct = bundle.info?.holders?.distribution_percentage?.top_10
      ? Number(bundle.info.holders.distribution_percentage.top_10)
      : null;

    const jupiterQuote = await fetchJupiterBuyQuote({
      outputMint: mint,
      outputDecimals: decimals,
      orderUsd,
      audit,
    });

    // Never substitute Jupiter quote as CoinGecko reference price (prevents circular 0 bps check)
    const effectiveCgPrice = cgPriceUsd;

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
        top10ExLpPct,
        top10UnfilteredPct,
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
