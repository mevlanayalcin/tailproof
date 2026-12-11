export interface VenuePoolPrice {
  poolAddress: string;
  poolName: string;
  dex: string;
  priceUsd: number;
  reserveUsd: number;
  volume24hUsd: number;
}

export interface CrossDexDislocation {
  symbol: string;
  mint: string;
  venueCount: number;
  bestBuyDex: string;
  bestBuyPool: string;
  bestBuyPriceUsd: number;
  bestBuyReserveUsd: number;
  bestSellDex: string;
  bestSellPool: string;
  bestSellPriceUsd: number;
  bestSellReserveUsd: number;
  grossSpreadBps: number;
  estFeeBreakevenBps: number;
  netArbBps: number;
  executableStatus: "INDICATIVE_SPREAD" | "TIGHT_EFFICIENT" | "MONITOR";
}

export interface ImpactFrontierPoint {
  orderUsd: number;
  label: string;
  oneShotBps: number;
  optimalTwapBps: number;
  optimalSlices: number;
}

export function computeCrossDexDislocation(params: {
  symbol: string;
  mint: string;
  pools: VenuePoolPrice[];
  roundTripFeeBps?: number;
}): CrossDexDislocation | null {
  const feeBps = params.roundTripFeeBps ?? 30; // ~15 bps per leg CLMM/DLMM average + priority fee
  // Filter to legitimate active pools (>= $50k liquidity and >= $50k 24h volume)
  const valid = params.pools.filter(
    (p) =>
      Number.isFinite(p.priceUsd) &&
      p.priceUsd > 0 &&
      Number.isFinite(p.reserveUsd) &&
      p.reserveUsd >= 50_000 &&
      p.reserveUsd <= 500_000_000 &&
      p.volume24hUsd >= 50_000
  );
  if (valid.length < 2) return null;

  // Keep highest-liquidity pool per distinct DEX family to avoid comparing identical-venue dust
  const byDex = new Map<string, VenuePoolPrice>();
  for (const pool of valid) {
    const dexKey = pool.dex.toLowerCase();
    const cur = byDex.get(dexKey);
    if (!cur || pool.reserveUsd > cur.reserveUsd) {
      byDex.set(dexKey, pool);
    }
  }
  const distinct = Array.from(byDex.values());
  if (distinct.length < 2) return null;

  // Compute true median price to reject outlier pools > 2.5% away from consensus
  const prices = distinct.map((p) => p.priceUsd).sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const med = prices.length % 2 === 0 ? (prices[mid - 1] + prices[mid]) / 2 : prices[mid];
  const sane = distinct.filter((p) => Math.abs(p.priceUsd - med) / med <= 0.025);
  if (sane.length < 2) return null;

  sane.sort((a, b) => a.priceUsd - b.priceUsd);
  const buy = sane[0];
  const sell = sane[sane.length - 1];
  const grossSpreadBps = Number((((sell.priceUsd - buy.priceUsd) / buy.priceUsd) * 10_000).toFixed(1));
  const netArbBps = Number((grossSpreadBps - feeBps).toFixed(1));

  let executableStatus: CrossDexDislocation["executableStatus"] = "TIGHT_EFFICIENT";
  if (netArbBps >= 5) executableStatus = "INDICATIVE_SPREAD";
  else if (grossSpreadBps >= 15) executableStatus = "MONITOR";

  return {
    symbol: params.symbol,
    mint: params.mint,
    venueCount: sane.length,
    bestBuyDex: buy.dex,
    bestBuyPool: buy.poolAddress,
    bestBuyPriceUsd: buy.priceUsd,
    bestBuyReserveUsd: buy.reserveUsd,
    bestSellDex: sell.dex,
    bestSellPool: sell.poolAddress,
    bestSellPriceUsd: sell.priceUsd,
    bestSellReserveUsd: sell.reserveUsd,
    grossSpreadBps,
    estFeeBreakevenBps: feeBps,
    netArbBps,
    executableStatus,
  };
}

export function computeImpactFrontier(params: {
  reserveUsd: number;
  hourlyVolPct: number;
}): ImpactFrontierPoint[] {
  const sizes: Array<{ usd: number; label: string }> = [
    { usd: 1_000, label: "$1K" },
    { usd: 5_000, label: "$5K" },
    { usd: 10_000, label: "$10K" },
    { usd: 25_000, label: "$25K" },
    { usd: 50_000, label: "$50K" },
    { usd: 100_000, label: "$100K" },
    { usd: 250_000, label: "$250K" },
  ];

  const oneSidedDepth = Math.max(500, params.reserveUsd / 2);
  const hourlyVol = Math.max(0.001, params.hourlyVolPct / 100);
  const sliceCandidates = [1, 2, 4, 8, 12, 16];

  return sizes.map(({ usd, label }) => {
    const oneShotBps = Number(((usd / (oneSidedDepth + usd)) * 10_000).toFixed(1));
    let bestBps = oneShotBps;
    let bestSlices = 1;
    for (const n of sliceCandidates) {
      const child = usd / n;
      const tempBps = (child / (oneSidedDepth + child)) * 10_000;
      const permBps = n === 1 ? 0 : 0.28 * ((n - 1) / n) * oneShotBps;
      const execHrs = ((n - 1) * 10) / 60;
      const volBps = 0.65 * hourlyVol * Math.sqrt(execHrs) * 10_000;
      const feeBps = ((n * 0.02) / usd) * 10_000;
      const total = tempBps + permBps + volBps + feeBps;
      if (total < bestBps) {
        bestBps = total;
        bestSlices = n;
      }
    }
    return {
      orderUsd: usd,
      label,
      oneShotBps,
      optimalTwapBps: Number(bestBps.toFixed(1)),
      optimalSlices: bestSlices,
    };
  });
}
