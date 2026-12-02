import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import type { ApiAuditEntry } from "@/lib/coingecko/types";
import { fetchPoolOhlcv, fetchSolanaMegafilterPools } from "@/lib/coingecko/queries";
import {
  runSurvivorshipBacktest,
  type BacktestConfig,
  type PoolSeriesInput,
} from "@/lib/quant/backtest";

export const dynamic = "force-dynamic";

const BacktestReqSchema = z.object({
  initialCapitalUsd: z.number().min(500).max(10_000_000).default(25_000),
  positionSizePct: z.number().min(2).max(50).default(15),
  strategy: z.enum(["momentum_breakout", "mean_reversion", "volume_surge"]).default("momentum_breakout"),
  lookbackBars: z.number().int().min(3).max(48).default(8),
  takeProfitPct: z.number().min(2).max(200).default(18),
  stopLossPct: z.number().min(2).max(80).default(10),
  dexFeeBps: z.number().min(0).max(200).default(25),
  priorityFeeUsd: z.number().min(0).max(25).default(0.35),
  maxHoldBars: z.number().int().min(2).max(96).default(24),
  timeframe: z.enum(["hour", "day"]).default("hour"),
  includeDecayedCount: z.number().int().min(1).max(6).default(4),
  survivorCount: z.number().int().min(2).max(8).default(5),
  maxPoolParticipationPct: z.number().min(0).max(100).optional(),
});

async function executeBacktest(input: z.infer<typeof BacktestReqSchema>) {
  const audit: ApiAuditEntry[] = [];

  // 1) Diverse high-quality active Solana long-tail pools (good_gt_score, capped reserve to strip spoofed LPs)
  // 2) Real historically collapsed / heavily decayed Solana pools (-50% to -100% drawdowns)
  const [activeRes, decayedRes] = await Promise.all([
    fetchSolanaMegafilterPools(
      {
        reserve_in_usd_min: 100_000,
        reserve_in_usd_max: 250_000_000,
        h24_volume_usd_min: 200_000,
        pool_created_hour_min: 72,
        checks: "good_gt_score",
        sort: "h6_trending",
      },
      audit
    ),
    fetchSolanaMegafilterPools(
      {
        reserve_in_usd_min: 1_500,
        reserve_in_usd_max: 60_000,
        h24_volume_usd_min: 500,
        pool_created_hour_min: 96,
        sort: "h24_price_change_percentage_asc",
      },
      audit
    ),
  ]);

  const seenPools = new Set<string>();
  const seenBaseTokens = new Set<string>();
  const seenNames = new Set<string>();
  const candidates: Array<{
    poolAddress: string;
    poolName: string;
    dex: string;
    isDecayed: boolean;
    reserveUsd: number;
    change24hPct: number;
  }> = [];

  for (const p of activeRes.pools) {
    if (candidates.filter((c) => !c.isDecayed).length >= input.survivorCount) break;
    const addr = p.attributes.address;
    const baseId = p.relationships?.base_token?.data?.id ?? addr;
    const normName = p.attributes.name.trim().toLowerCase();
    if (seenPools.has(addr) || seenBaseTokens.has(baseId) || seenNames.has(normName)) continue;
    if (/USDC.*USDT|USDT.*USDC|USDS.*USDC|WSOL.*SOL/i.test(p.attributes.name)) continue;
    const reserveUsd = Number(p.attributes.reserve_in_usd ?? 0) || 0;
    if (reserveUsd < 100_000 || reserveUsd > 250_000_000) continue;
    seenPools.add(addr);
    seenBaseTokens.add(baseId);
    seenNames.add(normName);
    candidates.push({
      poolAddress: addr,
      poolName: p.attributes.name,
      dex: p.relationships?.dex?.data?.id ?? "solana-dex",
      isDecayed: false,
      reserveUsd,
      change24hPct: Number(p.attributes.price_change_percentage?.h24 ?? 0) || 0,
    });
  }

  for (const p of decayedRes.pools) {
    if (candidates.filter((c) => c.isDecayed).length >= input.includeDecayedCount) break;
    const addr = p.attributes.address;
    const baseId = p.relationships?.base_token?.data?.id ?? addr;
    const normName = p.attributes.name.trim().toLowerCase();
    if (seenPools.has(addr) || seenBaseTokens.has(baseId) || seenNames.has(normName)) continue;
    seenPools.add(addr);
    seenBaseTokens.add(baseId);
    seenNames.add(normName);
    candidates.push({
      poolAddress: addr,
      poolName: p.attributes.name,
      dex: p.relationships?.dex?.data?.id ?? "solana-dex",
      isDecayed: true,
      reserveUsd: Number(p.attributes.reserve_in_usd ?? 5_000) || 5_000,
      change24hPct: Number(p.attributes.price_change_percentage?.h24 ?? -80) || -80,
    });
  }

  const poolSeries: PoolSeriesInput[] = [];
  await Promise.all(
    candidates.map(async (c) => {
      const candles = await fetchPoolOhlcv({
        poolAddress: c.poolAddress,
        timeframe: input.timeframe,
        aggregate: 1,
        limit: 168,
        audit,
      }).catch(() => []);
      if (candles.length >= input.lookbackBars + 4) {
        poolSeries.push({
          poolAddress: c.poolAddress,
          poolName: c.poolName,
          dex: c.dex,
          isDecayed: c.isDecayed,
          reserveUsd: c.reserveUsd,
          candles,
        });
      }
    })
  );

  const cfg: BacktestConfig = {
    initialCapitalUsd: input.initialCapitalUsd,
    positionSizePct: input.positionSizePct,
    strategy: input.strategy,
    lookbackBars: input.lookbackBars,
    takeProfitPct: input.takeProfitPct,
    stopLossPct: input.stopLossPct,
    dexFeeBps: input.dexFeeBps,
    priorityFeeUsd: input.priorityFeeUsd,
    maxHoldBars: input.maxHoldBars,
    maxPoolParticipationPct: input.maxPoolParticipationPct,
  };

  const comparison = runSurvivorshipBacktest(poolSeries, cfg);

  return {
    config: input,
    universe: poolSeries.map((p) => ({
      poolAddress: p.poolAddress,
      poolName: p.poolName,
      dex: p.dex,
      isDecayed: p.isDecayed,
      reserveUsd: p.reserveUsd,
      candleCount: p.candles.length,
      startPrice: p.candles[0]?.close ?? 0,
      endPrice: p.candles[p.candles.length - 1]?.close ?? 0,
      periodReturnPct:
        p.candles[0]?.close > 0
          ? ((p.candles[p.candles.length - 1].close - p.candles[0].close) / p.candles[0].close) * 100
          : 0,
    })),
    poolCandles: Object.fromEntries(poolSeries.map((p) => [p.poolAddress, p.candles])),
    comparison,
    auditTrail: audit,
  };
}

export async function GET() {
  try {
    const parsed = BacktestReqSchema.parse({});
    const data = await executeBacktest(parsed);
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Backtest failed" },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const parsed = BacktestReqSchema.parse(body);
    const data = await executeBacktest(parsed);
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid backtest config" },
      { status: 400 }
    );
  }
}
