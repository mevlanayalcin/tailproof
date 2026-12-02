import type { CandlePoint } from "./execution";

export interface HistogramBin {
  centerPct: number;
  count: number;
  isTail: boolean;
}

export interface TwapSliceOption {
  slices: number;
  intervalMinutes: number;
  ammImpactBps: number;
  timingRiskBps: number;
  feeBps: number;
  totalShortfallBps: number;
  expectedCostUsd: number;
  usdSavedVsOneShot: number;
  recommended: boolean;
}

export interface QuantRiskReport {
  poolAddress: string;
  orderUsd: number;
  reserveUsd: number;
  candleCount: number;
  isSyntheticFallback: boolean;
  paths: number;
  horizonHours: number;
  hourlyVolPct: number;
  annualizedVolPct: number;
  var95Pct: number;
  var99Pct: number;
  cvar95Pct: number;
  var95Usd: number;
  var99Usd: number;
  cvar95Usd: number;
  median24hReturnPct: number;
  probDropOver10Pct: number;
  histogram: HistogramBin[];
  twapSchedule: TwapSliceOption[];
  optimalSlices: number;
  maxUsdSaved: number;
}

// Fast deterministic Mulberry32 PRNG for reproducible Monte Carlo runs
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function runMonteCarloAndTwap(params: {
  poolAddress: string;
  candles: CandlePoint[];
  orderUsd: number;
  reserveUsd: number;
  paths?: number;
  horizonHours?: number;
  priorityFeeUsd?: number;
}): QuantRiskReport {
  const paths = Math.min(20_000, Math.max(1_000, params.paths ?? 10_000));
  const horizonHours = Math.max(4, Math.min(72, params.horizonHours ?? 24));
  const orderUsd = Math.max(50, params.orderUsd);
  const reserveUsd = Math.max(1_000, params.reserveUsd);
  const priorityFeeUsd = params.priorityFeeUsd ?? 0.02;

  const ordered = [...params.candles]
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .sort((a, b) => a.timestamp - b.timestamp);

  const logReturns: number[] = [];
  for (let i = 1; i < ordered.length; i++) {
    const r = Math.log(ordered[i].close / ordered[i - 1].close);
    if (Number.isFinite(r) && Math.abs(r) < 1.2) {
      logReturns.push(r);
    }
  }

  // Fallback synthetic conservative vol if pool has <6 hourly bars
  const isSyntheticFallback = logReturns.length < 6;
  const returns =
    !isSyntheticFallback
      ? logReturns
      : [-0.018, 0.012, -0.025, 0.021, -0.009, 0.015, -0.031, 0.019, -0.014, 0.008];

  const meanR = returns.reduce((s, x) => s + x, 0) / returns.length;
  const variance =
    returns.reduce((s, x) => s + (x - meanR) ** 2, 0) / Math.max(1, returns.length - 1);
  const hourlyVol = Math.sqrt(Math.max(1e-8, variance));
  const annualizedVolPct = Number((hourlyVol * Math.sqrt(24 * 365) * 100).toFixed(1));
  const hourlyVolPct = Number((hourlyVol * 100).toFixed(2));

  // Block bootstrap (block size = 4h preserves volatility clustering)
  const blockLen = Math.min(4, Math.max(1, Math.floor(returns.length / 3)));
  const rand = mulberry32(20261202 + ordered.length * 31);
  const terminalReturns = new Float64Array(paths);
  let dropOver10Count = 0;

  for (let p = 0; p < paths; p++) {
    let cumLogR = 0;
    let step = 0;
    while (step < horizonHours) {
      const startIdx = Math.floor(rand() * returns.length);
      for (let b = 0; b < blockLen && step < horizonHours; b++, step++) {
        cumLogR += returns[(startIdx + b) % returns.length];
      }
    }
    const pctRet = (Math.exp(cumLogR) - 1) * 100;
    terminalReturns[p] = pctRet;
    if (pctRet <= -10) dropOver10Count++;
  }

  const sorted = Array.from(terminalReturns).sort((a, b) => a - b);
  const idx01 = Math.max(0, Math.floor(paths * 0.01));
  const idx05 = Math.max(0, Math.floor(paths * 0.05));
  const idx50 = Math.floor(paths * 0.5);

  const var95Raw = sorted[idx05]; // negative means loss
  const var99Raw = sorted[idx01];
  const tailSlice = sorted.slice(0, Math.max(1, idx05));
  const cvar95Raw = tailSlice.reduce((s, x) => s + x, 0) / tailSlice.length;

  const var95Pct = Number(Math.max(0, -var95Raw).toFixed(2));
  const var99Pct = Number(Math.max(0, -var99Raw).toFixed(2));
  const cvar95Pct = Number(Math.max(0, -cvar95Raw).toFixed(2));

  // Build 24-bin histogram trimmed to [1st, 99th] percentile for crisp plotting
  const minPlot = sorted[Math.floor(paths * 0.005)];
  const maxPlot = sorted[Math.min(paths - 1, Math.floor(paths * 0.995))];
  const binCount = 24;
  const binSpan = Math.max(0.05, maxPlot - minPlot);
  const stepWidth = binSpan / binCount;
  const counts = new Array<number>(binCount).fill(0);

  for (let i = 0; i < sorted.length; i++) {
    const v = sorted[i];
    if (v < minPlot || v > maxPlot) continue;
    const bIdx = Math.min(binCount - 1, Math.max(0, Math.floor((v - minPlot) / stepWidth)));
    counts[bIdx]++;
  }

  const histogram: HistogramBin[] = counts.map((count, i) => {
    const centerPct = Number((minPlot + (i + 0.5) * stepWidth).toFixed(2));
    return {
      centerPct,
      count,
      isTail: centerPct <= var95Raw,
    };
  });

  // Almgren-Chriss x Constant-Product AMM Optimal Execution TWAP Slicer
  const candidateSlices = [1, 2, 4, 8, 12, 16];
  const intervalMinutes = 10;

  const rawOptions = candidateSlices.map((slices) => {
    const childUsd = orderUsd / slices;
    // 50/50 constant-product one-sided depth D = reserveUsd / 2 (consistent with src/lib/quant/amm.ts)
    // For slices === 1 this equals exact single-shot AMM impact: Q / (D + Q) * 10_000.
    const oneSidedDepth = reserveUsd / 2;
    const oneShotImpactBps = (orderUsd / (oneSidedDepth + orderUsd)) * 10_000;
    const tempImpactBps = (childUsd / (oneSidedDepth + childUsd)) * 10_000;
    const permImpactBps = slices === 1 ? 0 : 0.28 * ((slices - 1) / slices) * oneShotImpactBps;
    const ammImpactBps = Number((tempImpactBps + permImpactBps).toFixed(1));

    // Timing / volatility risk grows with sqrt(execution horizon)
    const execHours = ((slices - 1) * intervalMinutes) / 60;
    const timingRiskBps = Number((0.65 * hourlyVol * Math.sqrt(execHours) * 10_000).toFixed(1));

    // Solana network + priority fees across N slices
    const feeBps = Number((((slices * priorityFeeUsd) / orderUsd) * 10_000).toFixed(2));
    const totalShortfallBps = Number((ammImpactBps + timingRiskBps + feeBps).toFixed(1));
    const expectedCostUsd = Number(((totalShortfallBps / 10_000) * orderUsd).toFixed(2));

    return {
      slices,
      intervalMinutes,
      ammImpactBps,
      timingRiskBps,
      feeBps,
      totalShortfallBps,
      expectedCostUsd,
      usdSavedVsOneShot: 0,
      recommended: false,
    };
  });

  const oneShotCost = rawOptions[0].expectedCostUsd;
  let bestIdx = 0;
  for (let i = 1; i < rawOptions.length; i++) {
    if (rawOptions[i].totalShortfallBps < rawOptions[bestIdx].totalShortfallBps) {
      bestIdx = i;
    }
  }

  const twapSchedule: TwapSliceOption[] = rawOptions.map((opt, idx) => ({
    ...opt,
    usdSavedVsOneShot: Number(Math.max(0, oneShotCost - opt.expectedCostUsd).toFixed(2)),
    recommended: idx === bestIdx,
  }));

  return {
    poolAddress: params.poolAddress,
    orderUsd,
    reserveUsd,
    candleCount: ordered.length,
    isSyntheticFallback,
    paths,
    horizonHours,
    hourlyVolPct,
    annualizedVolPct,
    var95Pct,
    var99Pct,
    cvar95Pct,
    var95Usd: Number(((var95Pct / 100) * orderUsd).toFixed(2)),
    var99Usd: Number(((var99Pct / 100) * orderUsd).toFixed(2)),
    cvar95Usd: Number(((cvar95Pct / 100) * orderUsd).toFixed(2)),
    median24hReturnPct: Number(sorted[idx50].toFixed(2)),
    probDropOver10Pct: Number(((dropOver10Count / paths) * 100).toFixed(1)),
    histogram,
    twapSchedule,
    optimalSlices: twapSchedule[bestIdx].slices,
    maxUsdSaved: twapSchedule[bestIdx].usdSavedVsOneShot,
  };
}
