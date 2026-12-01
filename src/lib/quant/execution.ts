export interface CandlePoint {
  timestamp: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
}

export interface RawWalletFill {
  id: string;
  txHash: string;
  blockNumber: number;
  timestampIso: string;
  timestampSec: number;
  poolAddress: string;
  poolDex: string;
  side: "buy" | "sell";
  baseTokenAddress: string;
  quoteTokenAddress: string;
  baseSymbol?: string;
  quoteSymbol?: string;
  fillPriceUsd: number;
  volumeUsd: number;
  baseAmount: number;
  quoteAmount: number;
}

export interface AuditedFill extends RawWalletFill {
  referenceMidUsd: number | null;
  candleHighUsd: number | null;
  candleLowUsd: number | null;
  nextCandleCloseUsd: number | null;
  /** Positive bps = trader got worse execution than mid-price (paid slippage). Negative bps = price improvement. */
  slippageBps: number | null;
  slippageUsd: number | null;
  /** Positive bps = price snapped back against the trader in the very next minute candle (classic sandwich / adverse selection). */
  mevReversionBps: number | null;
  mevRiskFlag: "NONE" | "ELEVATED" | "SANDWICH_LIKELY";
  solanaFeeLamports: number | null;
  solanaFeeUsd: number | null;
  computeUnits: number | null;
  totalHiddenTaxUsd: number;
}

export interface WalletForensicsSummary {
  walletAddress: string;
  auditedTradeCount: number;
  benchmarkedTradeCount: number;
  totalVolumeUsd: number;
  totalSlippageUsd: number;
  volumeWeightedSlippageBps: number;
  medianSlippageBps: number;
  p90SlippageBps: number;
  totalSolanaFeesUsd: number;
  totalHiddenTaxUsd: number;
  hiddenTaxRateBps: number;
  sandwichLikelyCount: number;
  elevatedMevCount: number;
  dexBreakdown: Array<{
    dex: string;
    tradeCount: number;
    volumeUsd: number;
    avgSlippageBps: number;
    totalSlippageUsd: number;
  }>;
  worstFills: AuditedFill[];
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

/**
 * Audit a single fill against its nearest historical 1m (or 5m/1h) pool candle and subsequent candle.
 * Sign convention:
 *   BUY:  slippageBps = ((fillPrice - refMid) / refMid) * 10_000   (paying MORE than mid is positive cost)
 *   SELL: slippageBps = ((refMid - fillPrice) / refMid) * 10_000   (selling BELOW mid is positive cost)
 * MEV sandwich reversion:
 *   BUY:  filled near/above candle high and next candle close drops sharply below fill price.
 *   SELL: filled near/below candle low and next candle close snaps back above fill price.
 */
export function auditSingleFill(params: {
  fill: RawWalletFill;
  candles: CandlePoint[];
  solPriceUsd: number;
  solanaFeeLamports?: number | null;
  computeUnits?: number | null;
}): AuditedFill {
  const { fill, candles, solPriceUsd } = params;
  const solanaFeeLamports = params.solanaFeeLamports ?? null;
  const computeUnits = params.computeUnits ?? null;
  const solanaFeeUsd =
    solanaFeeLamports !== null ? (solanaFeeLamports / 1e9) * solPriceUsd : null;

  // Sort candles ascending by timestamp
  const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);

  // Locate the candle covering fill.timestampSec (within 3600s tolerance for sparser pools)
  let matchIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < sorted.length; i++) {
    const dist = Math.abs(sorted[i].timestamp - fill.timestampSec);
    if (dist < bestDist) {
      bestDist = dist;
      matchIdx = i;
    }
  }

  if (matchIdx === -1 || bestDist > 3600 || fill.fillPriceUsd <= 0) {
    return {
      ...fill,
      referenceMidUsd: null,
      candleHighUsd: null,
      candleLowUsd: null,
      nextCandleCloseUsd: null,
      slippageBps: null,
      slippageUsd: null,
      mevReversionBps: null,
      mevRiskFlag: "NONE",
      solanaFeeLamports,
      solanaFeeUsd,
      computeUnits,
      totalHiddenTaxUsd: solanaFeeUsd ?? 0,
    };
  }

  const c = sorted[matchIdx];
  // Use typical mid-price (O + C) / 2 as unmanipulated candle center; fallback to (H+L)/2
  const referenceMidUsd = c.open > 0 && c.close > 0 ? (c.open + c.close) / 2 : (c.high + c.low) / 2;
  const nextCandle = matchIdx + 1 < sorted.length ? sorted[matchIdx + 1] : null;
  const nextCandleCloseUsd = nextCandle ? nextCandle.close : null;

  const rawSlip =
    fill.side === "buy"
      ? ((fill.fillPriceUsd - referenceMidUsd) / referenceMidUsd) * 10_000
      : ((referenceMidUsd - fill.fillPriceUsd) / referenceMidUsd) * 10_000;

  // Guard against extreme stale-quote outliers (> 5000 bps = 50% likely pool/quote mismatch)
  const slippageBps = Math.max(-2500, Math.min(2500, rawSlip));
  const slippageUsd = fill.volumeUsd * (slippageBps / 10_000);

  let mevReversionBps: number | null = null;
  if (nextCandleCloseUsd !== null && nextCandleCloseUsd > 0) {
    mevReversionBps =
      fill.side === "buy"
        ? ((fill.fillPriceUsd - nextCandleCloseUsd) / fill.fillPriceUsd) * 10_000
        : ((nextCandleCloseUsd - fill.fillPriceUsd) / fill.fillPriceUsd) * 10_000;
  }

  // Classify MEV / sandwich adverse selection
  let mevRiskFlag: "NONE" | "ELEVATED" | "SANDWICH_LIKELY" = "NONE";
  const nearExtreme =
    c.high > c.low
      ? fill.side === "buy"
        ? (fill.fillPriceUsd - c.low) / (c.high - c.low) >= 0.85
        : (c.high - fill.fillPriceUsd) / (c.high - c.low) >= 0.85
      : false;

  if (slippageBps >= 60 && (mevReversionBps ?? 0) >= 45 && nearExtreme) {
    mevRiskFlag = "SANDWICH_LIKELY";
  } else if (slippageBps >= 35 && ((mevReversionBps ?? 0) >= 25 || nearExtreme)) {
    mevRiskFlag = "ELEVATED";
  }

  // Only count positive execution cost (negative slippage is improvement) in total tax, while also reporting net
  const totalHiddenTaxUsd = Math.max(0, slippageUsd) + (solanaFeeUsd ?? 0);

  return {
    ...fill,
    referenceMidUsd,
    candleHighUsd: c.high,
    candleLowUsd: c.low,
    nextCandleCloseUsd,
    slippageBps,
    slippageUsd,
    mevReversionBps,
    mevRiskFlag,
    solanaFeeLamports,
    solanaFeeUsd,
    computeUnits,
    totalHiddenTaxUsd,
  };
}

export function summarizeWalletForensics(
  walletAddress: string,
  fills: AuditedFill[]
): WalletForensicsSummary {
  const benchmarked = fills.filter((f) => f.slippageBps !== null && f.slippageUsd !== null);
  const totalVolumeUsd = fills.reduce((acc, f) => acc + f.volumeUsd, 0);
  const benchmarkedVolumeUsd = benchmarked.reduce((acc, f) => acc + f.volumeUsd, 0);
  const totalSlippageUsd = benchmarked.reduce((acc, f) => acc + (f.slippageUsd ?? 0), 0);
  const totalSolanaFeesUsd = fills.reduce((acc, f) => acc + (f.solanaFeeUsd ?? 0), 0);
  const totalHiddenTaxUsd = totalSlippageUsd + totalSolanaFeesUsd;

  const slipValues = benchmarked.map((f) => f.slippageBps as number);
  const volumeWeightedSlippageBps =
    benchmarkedVolumeUsd > 0 ? (totalSlippageUsd / benchmarkedVolumeUsd) * 10_000 : 0;
  const hiddenTaxRateBps = totalVolumeUsd > 0 ? (totalHiddenTaxUsd / totalVolumeUsd) * 10_000 : 0;

  const dexMap = new Map<
    string,
    { dex: string; tradeCount: number; volumeUsd: number; totalSlippageUsd: number; benchVol: number }
  >();
  for (const f of fills) {
    const key = f.poolDex || "unknown";
    const cur = dexMap.get(key) ?? {
      dex: key,
      tradeCount: 0,
      volumeUsd: 0,
      totalSlippageUsd: 0,
      benchVol: 0,
    };
    cur.tradeCount += 1;
    cur.volumeUsd += f.volumeUsd;
    if (f.slippageUsd !== null) {
      cur.totalSlippageUsd += f.slippageUsd;
      cur.benchVol += f.volumeUsd;
    }
    dexMap.set(key, cur);
  }

  const dexBreakdown = Array.from(dexMap.values())
    .map((d) => ({
      dex: d.dex,
      tradeCount: d.tradeCount,
      volumeUsd: d.volumeUsd,
      avgSlippageBps: d.benchVol > 0 ? (d.totalSlippageUsd / d.benchVol) * 10_000 : 0,
      totalSlippageUsd: d.totalSlippageUsd,
    }))
    .sort((a, b) => b.volumeUsd - a.volumeUsd);

  const worstFills = [...benchmarked]
    .sort((a, b) => (b.slippageUsd ?? 0) - (a.slippageUsd ?? 0))
    .slice(0, 8);

  return {
    walletAddress,
    auditedTradeCount: fills.length,
    benchmarkedTradeCount: benchmarked.length,
    totalVolumeUsd,
    totalSlippageUsd,
    volumeWeightedSlippageBps,
    medianSlippageBps: median(slipValues),
    p90SlippageBps: percentile(slipValues, 90),
    totalSolanaFeesUsd,
    totalHiddenTaxUsd,
    hiddenTaxRateBps,
    sandwichLikelyCount: fills.filter((f) => f.mevRiskFlag === "SANDWICH_LIKELY").length,
    elevatedMevCount: fills.filter((f) => f.mevRiskFlag === "ELEVATED").length,
    dexBreakdown,
    worstFills,
  };
}
