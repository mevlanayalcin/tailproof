export interface AmmImpactResult {
  orderUsd: number;
  poolReserveUsd: number;
  effectiveDepthUsd: number;
  priceImpactBps: number;
  dexFeeBps: number;
  totalExecutionCostBps: number;
  estimatedCostUsd: number;
  executableAt50BpsUsd: number;
  executableAt100BpsUsd: number;
  executableAt250BpsUsd: number;
}

export interface LpBreakevenResult {
  priceRatio: number;
  priceMovePct: number;
  impermanentLossPct: number;
  impermanentLossUsd: number;
  estimatedFeeAprPct: number;
  feeIncomeHorizonUsd: number;
  netVsHodlUsd: number;
  netVsHodlPct: number;
  breakevenDays: number | null;
  concentrationMultiplier: number;
  outOfRange: boolean;
  inRangePct: number;
}

/**
 * Constant-product AMM price impact calibrated from total pool USD reserve.
 * A balanced 50/50 pool has one-sided quote depth D = R / 2.
 * For an input trade Δx (after DEX fee f), exact price impact on x*y=k is:
 *   impact = Δx_eff / (D + Δx_eff)
 * Concentrated-liquidity pools (Meteora DLMM / Orca Whirlpool / Raydium CLMM)
 * concentrate liquidity within the active tick range, modeled via activeDepthFactor.
 */
export function computeAmmImpact(params: {
  orderUsd: number;
  poolReserveUsd: number;
  dexFeeBps?: number;
  concentrationFactor?: number;
}): AmmImpactResult {
  const orderUsd = Math.max(0, params.orderUsd);
  const poolReserveUsd = Math.max(0, params.poolReserveUsd);
  const dexFeeBps = params.dexFeeBps ?? 25;
  const concentrationFactor = Math.max(0.15, Math.min(3.0, params.concentrationFactor ?? 1.0));

  // One-sided active depth in USD
  const effectiveDepthUsd = (poolReserveUsd / 2) * concentrationFactor;
  if (effectiveDepthUsd <= 0 || orderUsd <= 0) {
    return {
      orderUsd,
      poolReserveUsd,
      effectiveDepthUsd,
      priceImpactBps: orderUsd > 0 ? 10_000 : 0,
      dexFeeBps,
      totalExecutionCostBps: orderUsd > 0 ? 10_000 : 0,
      estimatedCostUsd: orderUsd,
      executableAt50BpsUsd: 0,
      executableAt100BpsUsd: 0,
      executableAt250BpsUsd: 0,
    };
  }

  const feeFraction = dexFeeBps / 10_000;
  const effectiveOrder = orderUsd * (1 - feeFraction);
  const impactFraction = effectiveOrder / (effectiveDepthUsd + effectiveOrder);
  const priceImpactBps = impactFraction * 10_000;
  // Exact multiplicative loss composition: 1 - (1 - f)(1 - p), strictly <= 10,000 bps
  const totalLossFraction = 1 - (1 - feeFraction) * (1 - impactFraction);
  const totalExecutionCostBps = totalLossFraction * 10_000;
  const estimatedCostUsd = orderUsd * totalLossFraction;

  // Invert price impact = (gross*(1-f)) / (D + gross*(1-f)) for gross order size at target impact bps
  const maxForBps = (bps: number) => {
    const p = bps / 10_000;
    const oneMinusF = Math.max(1e-6, 1 - feeFraction);
    return (effectiveDepthUsd * p) / ((1 - p) * oneMinusF);
  };

  return {
    orderUsd,
    poolReserveUsd,
    effectiveDepthUsd,
    priceImpactBps,
    dexFeeBps,
    totalExecutionCostBps,
    estimatedCostUsd,
    executableAt50BpsUsd: maxForBps(50),
    executableAt100BpsUsd: maxForBps(100),
    executableAt250BpsUsd: maxForBps(250),
  };
}

/**
 * Exact V2 / CLMM impermanent loss vs. pool fee income over a holding horizon.
 * Full-range IL(r) = 2 * sqrt(r) / (1 + r) - 1   (always <= 0)
 * Concentrated range [P/k, P*k] amplifies both fee capture and IL by ~1 / (1 - 1/sqrt(k))
 * while price stays inside the range.
 */
export function computeLpBreakeven(params: {
  depositUsd: number;
  poolReserveUsd: number;
  volume24hUsd: number;
  feeTierBps: number;
  priceMovePct: number;
  horizonDays: number;
  rangeWidthPct?: number; // undefined or >= 100 means full-range V2
}): LpBreakevenResult {
  const { depositUsd, poolReserveUsd, volume24hUsd, feeTierBps, priceMovePct, horizonDays } = params;
  const r = Math.max(0.01, 1 + priceMovePct / 100);

  // Base full-range IL (negative or zero)
  const baseIlFraction = (2 * Math.sqrt(r)) / (1 + r) - 1;

  // Concentrated liquidity amplifier (Raydium CLMM / Orca / Meteora)
  let concentrationMultiplier = 1.0;
  let effectiveIlFraction = baseIlFraction;
  if (params.rangeWidthPct !== undefined && params.rangeWidthPct > 2 && params.rangeWidthPct < 100) {
    const k = 1 + params.rangeWidthPct / 100;
    const denom = 1 - 1 / Math.sqrt(k);
    concentrationMultiplier = Math.min(12, Math.max(1, 1 / denom));
    // Clamp CLMM price ratio to range bounds for out-of-range behavior
    const rLow = 1 / k;
    const rHigh = k;
    if (r <= rLow || r >= rHigh) {
      const clampedR = r <= rLow ? rLow : rHigh;
      const ilAtBound = ((2 * Math.sqrt(clampedR)) / (1 + clampedR) - 1) * concentrationMultiplier;
      // Beyond range, position is 100% in the depreciating asset
      const extraDrift =
        r > rHigh
          ? (2 * Math.sqrt(rHigh) - (1 + r) / (1 + rHigh) * (2 * Math.sqrt(rHigh))) / (1 + r)
          : 0;
      effectiveIlFraction = Math.max(-0.99, Math.min(0, ilAtBound + extraDrift));
    } else {
      effectiveIlFraction = Math.max(-0.99, baseIlFraction * concentrationMultiplier);
    }
  }

  // In CLMM positions, fees accrue ONLY while price remains inside the active tick range
  const absMove = Math.abs(priceMovePct);
  const isConcentrated = params.rangeWidthPct !== undefined && params.rangeWidthPct > 2 && params.rangeWidthPct < 100;
  const outOfRange = isConcentrated && absMove > (params.rangeWidthPct as number);
  const inRangeFraction = outOfRange
    ? Math.max(0.05, Math.min(1, (params.rangeWidthPct as number) / absMove))
    : 1.0;

  const dailyPoolFeesUsd = volume24hUsd * (feeTierBps / 10_000);
  const baseDailyYield = poolReserveUsd > 0 ? dailyPoolFeesUsd / poolReserveUsd : 0;
  const effectiveDailyYield = baseDailyYield * concentrationMultiplier * inRangeFraction;
  const estimatedFeeAprPct = effectiveDailyYield * 365 * 100;

  const feeIncomeHorizonUsd = depositUsd * effectiveDailyYield * horizonDays;
  const impermanentLossPct = effectiveIlFraction * 100;
  const impermanentLossUsd = depositUsd * effectiveIlFraction; // negative
  const netVsHodlUsd = feeIncomeHorizonUsd + impermanentLossUsd;
  const netVsHodlPct = depositUsd > 0 ? (netVsHodlUsd / depositUsd) * 100 : 0;

  const absIlUsd = Math.abs(impermanentLossUsd);
  const dailyFeeUsd = depositUsd * effectiveDailyYield;
  const breakevenDays =
    absIlUsd < 1e-9 ? 0 : dailyFeeUsd > 1e-9 ? absIlUsd / dailyFeeUsd : null;

  return {
    priceRatio: r,
    priceMovePct,
    impermanentLossPct,
    impermanentLossUsd,
    estimatedFeeAprPct,
    feeIncomeHorizonUsd,
    netVsHodlUsd,
    netVsHodlPct,
    breakevenDays,
    concentrationMultiplier,
    outOfRange,
    inRangePct: inRangeFraction * 100,
  };
}
