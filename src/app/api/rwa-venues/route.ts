import { NextRequest, NextResponse } from "next/server";
import { cgGet } from "@/lib/coingecko/client";
import type { ApiAuditEntry } from "@/lib/coingecko/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const coinId = req.nextUrl.searchParams.get("coinId")?.trim() || "nvidia-xstock";
  const audit: ApiAuditEntry[] = [];
  // Derive underlying RWA slug from xStock coin id (e.g. nvidia-xstock -> nvidia, tesla-xstock -> tesla, alphabet-xstock -> alphabet)
  const rwaSlug = coinId.replace(/-xstock$/i, "");

  try {
    // Query CoinGecko /rwas/{slug}/tickers AND fallback to /coins/{coinId}/tickers for full CEX + Solana DEX venue depth
    const [rwaRes, coinRes] = await Promise.allSettled([
      cgGet<{
        name?: string;
        tickers?: Array<{
          base: string;
          target: string;
          market: { name: string; identifier: string };
          converted_last?: { usd?: number };
          converted_volume?: { usd?: number };
          bid_ask_spread_percentage?: number | null;
          trade_url?: string | null;
          is_stale?: boolean;
          is_anomaly?: boolean;
        }>;
      }>(`/rwas/${rwaSlug}/tickers`, undefined, { ttlMs: 45_000, auditCollector: audit }),
      cgGet<{
        name?: string;
        tickers?: Array<{
          base: string;
          target: string;
          market: { name: string; identifier: string };
          converted_last?: { usd?: number };
          converted_volume?: { usd?: number };
          bid_ask_spread_percentage?: number | null;
          trade_url?: string | null;
          is_stale?: boolean;
          is_anomaly?: boolean;
        }>;
      }>(`/coins/${coinId}/tickers`, { include_exchange_logo: false }, { ttlMs: 45_000, auditCollector: audit }),
    ]);

    const rawTickers = [
      ...(rwaRes.status === "fulfilled" ? rwaRes.value.tickers ?? [] : []),
      ...(coinRes.status === "fulfilled" ? coinRes.value.tickers ?? [] : []),
    ];

    const seen = new Set<string>();
    const venues = rawTickers
      .filter((t) => !t.is_stale && !t.is_anomaly && Number(t.converted_last?.usd ?? 0) > 0)
      .filter((t) => {
        const k = `${t.market.identifier}:${t.base}:${t.target}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .map((t) => {
        const id = t.market.identifier.toLowerCase();
        const isSolanaDex = /raydium|orca|meteora|jupiter|phoenix|whirlpool|lifinity|solana/i.test(
          `${id} ${t.market.name}`
        );
        return {
          venue: t.market.name,
          venueId: t.market.identifier,
          venueType: isSolanaDex ? "SOLANA_DEX" : "CEX_OR_OTHER",
          pair: `${t.base.length > 10 ? t.base.slice(0, 6) + "…" : t.base}/${t.target.length > 10 ? t.target.slice(0, 6) + "…" : t.target}`,
          priceUsd: Number(t.converted_last?.usd ?? 0),
          volume24hUsd: Number(t.converted_volume?.usd ?? 0),
          spreadPct: t.bid_ask_spread_percentage ?? null,
          tradeUrl: t.trade_url ?? null,
        };
      })
      .sort((a, b) => b.volume24hUsd - a.volume24hUsd)
      .slice(0, 14);

    const prices = venues.map((v) => v.priceUsd).filter((x) => x > 0);
    const minP = prices.length ? Math.min(...prices) : 0;
    const maxP = prices.length ? Math.max(...prices) : 0;
    const maxCrossVenueSpreadBps = minP > 0 ? ((maxP - minP) / minP) * 10_000 : 0;

    return NextResponse.json({
      coinId,
      rwaSlug,
      venueCount: venues.length,
      minPriceUsd: minP,
      maxPriceUsd: maxP,
      maxCrossVenueSpreadBps,
      venues,
      auditTrail: audit,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load cross-venue tickers", auditTrail: audit },
      { status: 500 }
    );
  }
}
