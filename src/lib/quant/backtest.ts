import { computeAmmImpact } from "./amm";
import type { CandlePoint } from "./execution";

export interface PoolSeriesInput {
  poolAddress: string;
  poolName: string;
  dex: string;
  isDecayed: boolean;
  reserveUsd: number;
  candles: CandlePoint[]; // chronological ascending
}

export interface BacktestConfig {
  initialCapitalUsd: number;
  positionSizePct: number; // % of equity per trade (e.g. 15)
  strategy: "momentum_breakout" | "mean_reversion" | "volume_surge";
  lookbackBars: number;
  takeProfitPct: number;
  stopLossPct: number;
  dexFeeBps: number;
  priorityFeeUsd: number; // per swap tx (Solana priority + Jito tip)
  maxHoldBars: number;
  maxPoolParticipationPct?: number; // optional TailProof liquidity-cap guard (e.g. 5 = cap order at 5% of pool reserve)
}

export interface SimulatedTrade {
  poolAddress: string;
  poolName: string;
  isDecayed: boolean;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  positionUsd: number;
  entrySlippageBps: number;
  exitSlippageBps: number;
  totalFrictionUsd: number;
  grossPnlUsd: number;
  netPnlUsd: number;
  netReturnPct: number;
  exitReason: "TAKE_PROFIT" | "STOP_LOSS" | "MAX_HOLD" | "END_OF_SERIES" | "LIQUIDITY_COLLAPSE";
}

export interface EquityPoint {
  time: number;
  equityUsd: number;
  drawdownPct: number;
}

export interface BacktestMetrics {
  label: string;
  poolCount: number;
  decayedPoolCount: number;
  tradeCount: number;
  winRatePct: number;
  initialCapitalUsd: number;
  finalEquityUsd: number;
  grossReturnPct: number;
  netReturnPct: number;
  totalFrictionUsd: number;
  avgSlippageBps: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  sortinoRatio: number;
  calmarRatio: number;
  profitFactor: number;
  var95Pct: number;
  cvar95Pct: number;
  equityCurve: EquityPoint[];
  trades: SimulatedTrade[];
}

export interface SurvivorshipComparison {
  survivorsOnly: BacktestMetrics;
  fullUniverse: BacktestMetrics;
  survivorshipIllusionPct: number; // survivorsOnly.netReturnPct - fullUniverse.netReturnPct
  survivorshipIllusionUsd: number; // survivorsOnly.finalEquityUsd - fullUniverse.finalEquityUsd
  sharpeIllusion: number;
  frictionDragPct: number;
}

function runPoolSignals(
  pool: PoolSeriesInput,
  cfg: BacktestConfig
): Array<{
  entryIdx: number;
  exitIdx: number;
  exitReason: SimulatedTrade["exitReason"];
}> {
  const c = [...pool.candles].sort((a, b) => a.timestamp - b.timestamp);
  const L = Math.max(3, Math.min(cfg.lookbackBars, c.length - 2));
  const trades: Array<{ entryIdx: number; exitIdx: number; exitReason: SimulatedTrade["exitReason"] }> = [];

  let i = L;
  while (i < c.length - 1) {
    const window = c.slice(i - L, i);
    const bar = c[i];
    if (bar.close <= 0) {
      i++;
      continue;
    }

    const avgClose = window.reduce((s, x) => s + x.close, 0) / window.length;
    const maxHigh = Math.max(...window.map((x) => x.high));
    const avgVol = window.reduce((s, x) => s + x.volumeUsd, 0) / window.length;

    let trigger = false;
    if (cfg.strategy === "momentum_breakout") {
      trigger = bar.close > maxHigh * 0.995 && bar.close > avgClose * 1.015;
    } else if (cfg.strategy === "mean_reversion") {
      trigger = bar.close < avgClose * 0.94 && bar.close > bar.low * 1.005;
    } else {
      // volume_surge
      trigger = avgVol > 0 && bar.volumeUsd > avgVol * 1.75 && bar.close > bar.open;
    }

    if (!trigger) {
      i++;
      continue;
    }

    const entryIdx = i;
    const entryRef = bar.close;
    let exitIdx = Math.min(c.length - 1, entryIdx + cfg.maxHoldBars);
    let exitReason: SimulatedTrade["exitReason"] =
      exitIdx === c.length - 1 ? "END_OF_SERIES" : "MAX_HOLD";

    for (let j = entryIdx + 1; j <= Math.min(c.length - 1, entryIdx + cfg.maxHoldBars); j++) {
      const cur = c[j];
      const hiRet = ((cur.high - entryRef) / entryRef) * 100;
      const loRet = ((cur.low - entryRef) / entryRef) * 100;

      // Conservative execution order: check catastrophic collapse / stop-loss before take-profit on same bar
      if (loRet <= -80) {
        exitIdx = j;
        exitReason = "LIQUIDITY_COLLAPSE";
        break;
      }
      if (loRet <= -cfg.stopLossPct) {
        exitIdx = j;
        exitReason = "STOP_LOSS";
        break;
      }
      if (hiRet >= cfg.takeProfitPct) {
        exitIdx = j;
        exitReason = "TAKE_PROFIT";
        break;
      }
    }

    trades.push({ entryIdx, exitIdx, exitReason });
    i = exitIdx + 2; // cooldown 1 bar after exit
  }

  return trades;
}

export function evaluateUniverseBacktest(
  label: string,
  pools: PoolSeriesInput[],
  cfg: BacktestConfig
): BacktestMetrics {
  // Collect all candidate signals across pools, then replay chronologically with shared portfolio equity
  const scheduled: Array<{
    pool: PoolSeriesInput;
    candles: CandlePoint[];
    entryIdx: number;
    exitIdx: number;
    entryTime: number;
    exitTime: number;
    exitReason: SimulatedTrade["exitReason"];
  }> = [];

  for (const pool of pools) {
    if (pool.candles.length < cfg.lookbackBars + 3) continue;
    const sorted = [...pool.candles].sort((a, b) => a.timestamp - b.timestamp);
    const sigs = runPoolSignals({ ...pool, candles: sorted }, cfg);
    for (const s of sigs) {
      scheduled.push({
        pool,
        candles: sorted,
        entryIdx: s.entryIdx,
        exitIdx: s.exitIdx,
        entryTime: sorted[s.entryIdx].timestamp,
        exitTime: sorted[s.exitIdx].timestamp,
        exitReason: s.exitReason,
      });
    }
  }

  scheduled.sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);

  let equity = cfg.initialCapitalUsd;
  let grossEquity = cfg.initialCapitalUsd;
  let peakEquity = equity;
  let maxDrawdownPct = 0;

  const trades: SimulatedTrade[] = [];
  const equityCurve: EquityPoint[] = [];
  const tradeReturns: number[] = [];

  if (scheduled.length > 0) {
    const startTs = Math.min(...scheduled.map((s) => s.entryTime));
    equityCurve.push({ time: startTs, equityUsd: equity, drawdownPct: 0 });
  }

  for (const item of scheduled) {
    if (equity <= 1) break;
    const rawPositionUsd = Math.max(25, equity * (cfg.positionSizePct / 100));
    const baseReserveCheck = Math.max(2_000, item.pool.reserveUsd);
    const positionUsd =
      cfg.maxPoolParticipationPct && cfg.maxPoolParticipationPct > 0
        ? Math.min(rawPositionUsd, baseReserveCheck * (cfg.maxPoolParticipationPct / 100))
        : rawPositionUsd;
    const entryBar = item.candles[item.entryIdx];
    const exitBar = item.candles[item.exitIdx];

    const entryPrice = entryBar.close;
    let exitPrice = exitBar.close;
    if (item.exitReason === "STOP_LOSS") {
      exitPrice = Math.min(exitBar.close, entryPrice * (1 - cfg.stopLossPct / 100));
    } else if (item.exitReason === "TAKE_PROFIT") {
      exitPrice = Math.max(exitBar.close, entryPrice * (1 + cfg.takeProfitPct / 100));
    }

    // Estimate pool depth at execution; decayed pools lose reserve proportionally as price collapses
    const peakPrice = Math.max(...item.candles.map((x) => x.high), entryPrice);
    const entryDepthScale = peakPrice > 0 ? Math.max(0.15, Math.sqrt(entryPrice / peakPrice)) : 1;
    const exitDepthScale = peakPrice > 0 ? Math.max(0.05, Math.sqrt(exitPrice / peakPrice)) : 1;
    const baseReserve = Math.max(2_000, item.pool.reserveUsd);

    const entryImpact = computeAmmImpact({
      orderUsd: positionUsd,
      poolReserveUsd: baseReserve * entryDepthScale,
      dexFeeBps: cfg.dexFeeBps,
    });

    const feeFrac = cfg.dexFeeBps / 10_000;
    const entryImpactFrac = Math.min(0.95, entryImpact.priceImpactBps / 10_000);
    const netEntryNotional = positionUsd * (1 - feeFrac) * (1 - entryImpactFrac);
    const markAtExitUsd = netEntryNotional * (exitPrice / entryPrice);

    const exitImpact = computeAmmImpact({
      orderUsd: Math.max(0, markAtExitUsd),
      poolReserveUsd: baseReserve * exitDepthScale,
      dexFeeBps: cfg.dexFeeBps,
    });
    const exitImpactFrac = Math.min(0.95, exitImpact.priceImpactBps / 10_000);
    const priorityFeesUsd = cfg.priorityFeeUsd * 2;
    const finalProceedsUsd = Math.max(0, markAtExitUsd * (1 - feeFrac) * (1 - exitImpactFrac) - priorityFeesUsd);

    const grossNotionalAtExit = positionUsd * (exitPrice / entryPrice);
    const grossPnlUsd = grossNotionalAtExit - positionUsd;
    const netPnlUsd = finalProceedsUsd - positionUsd;
    const totalFrictionUsd = Math.max(0, grossPnlUsd - netPnlUsd);
    const netReturnPct = positionUsd > 0 ? (netPnlUsd / positionUsd) * 100 : 0;

    const prevEquity = equity;
    equity = Math.max(0, equity + netPnlUsd);
    grossEquity = Math.max(0, grossEquity + grossPnlUsd);

    if (equity > peakEquity) peakEquity = equity;
    const ddPct = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    tradeReturns.push(prevEquity > 0 ? netPnlUsd / prevEquity : 0);

    trades.push({
      poolAddress: item.pool.poolAddress,
      poolName: item.pool.poolName,
      isDecayed: item.pool.isDecayed,
      entryTime: item.entryTime,
      exitTime: item.exitTime,
      entryPrice,
      exitPrice,
      positionUsd,
      entrySlippageBps: entryImpact.priceImpactBps,
      exitSlippageBps: exitImpact.priceImpactBps,
      totalFrictionUsd,
      grossPnlUsd,
      netPnlUsd,
      netReturnPct,
      exitReason: item.exitReason,
    });

    // Ensure strictly non-decreasing timestamps for lightweight-charts
    const lastTime = equityCurve.length > 0 ? equityCurve[equityCurve.length - 1].time : 0;
    const pointTime = item.exitTime <= lastTime ? lastTime + 60 : item.exitTime;
    equityCurve.push({ time: pointTime, equityUsd: equity, drawdownPct: -ddPct });
  }

  const wins = trades.filter((t) => t.netPnlUsd > 0);
  const losses = trades.filter((t) => t.netPnlUsd < 0);
  const grossWins = wins.reduce((s, t) => s + t.netPnlUsd, 0);
  const grossLosses = Math.abs(losses.reduce((s, t) => s + t.netPnlUsd, 0));
  const profitFactor = grossLosses > 0 ? grossWins / grossLosses : grossWins > 0 ? 99 : 0;

  // Risk-adjusted metrics on per-trade portfolio returns
  const n = tradeReturns.length;
  const meanRet = n > 0 ? tradeReturns.reduce((s, r) => s + r, 0) / n : 0;
  const variance =
    n > 1 ? tradeReturns.reduce((s, r) => s + (r - meanRet) ** 2, 0) / (n - 1) : 0;
  const stdRet = Math.sqrt(variance);
  const downsideSq =
    n > 1
      ? tradeReturns.reduce((s, r) => s + (r < 0 ? r * r : 0), 0) / (n - 1)
      : 0;
  const downsideDev = Math.sqrt(downsideSq);

  const annFactor = Math.sqrt(Math.min(252, Math.max(12, n)));
  const sharpeRatio = stdRet > 1e-9 ? (meanRet / stdRet) * annFactor : 0;
  const sortinoRatio = downsideDev > 1e-9 ? (meanRet / downsideDev) * annFactor : sharpeRatio;

  const netReturnPct = ((equity - cfg.initialCapitalUsd) / cfg.initialCapitalUsd) * 100;
  const grossReturnPct = ((grossEquity - cfg.initialCapitalUsd) / cfg.initialCapitalUsd) * 100;
  const calmarRatio = maxDrawdownPct > 0.01 ? netReturnPct / maxDrawdownPct : netReturnPct > 0 ? 10 : 0;

  // Historical VaR(95%) & CVaR(95%) on trade returns (expressed as positive loss %)
  const sortedRets = [...tradeReturns].sort((a, b) => a - b);
  const tailCount = Math.max(1, Math.floor(sortedRets.length * 0.05));
  const var95Pct = sortedRets.length > 0 ? Math.max(0, -sortedRets[tailCount - 1] * 100) : 0;
  const cvar95Pct =
    sortedRets.length > 0
      ? Math.max(
          0,
          -(sortedRets.slice(0, tailCount).reduce((s, x) => s + x, 0) / tailCount) * 100
        )
      : 0;

  const totalFrictionUsd = trades.reduce((s, t) => s + t.totalFrictionUsd, 0);
  const avgSlippageBps =
    trades.length > 0
      ? trades.reduce((s, t) => s + (t.entrySlippageBps + t.exitSlippageBps) / 2, 0) / trades.length
      : 0;

  return {
    label,
    poolCount: pools.length,
    decayedPoolCount: pools.filter((p) => p.isDecayed).length,
    tradeCount: trades.length,
    winRatePct: trades.length > 0 ? (wins.length / trades.length) * 100 : 0,
    initialCapitalUsd: cfg.initialCapitalUsd,
    finalEquityUsd: equity,
    grossReturnPct,
    netReturnPct,
    totalFrictionUsd,
    avgSlippageBps,
    maxDrawdownPct,
    sharpeRatio,
    sortinoRatio,
    calmarRatio,
    profitFactor,
    var95Pct,
    cvar95Pct,
    equityCurve,
    trades,
  };
}

export function runSurvivorshipBacktest(
  pools: PoolSeriesInput[],
  cfg: BacktestConfig
): SurvivorshipComparison {
  const survivors = pools.filter((p) => !p.isDecayed);
  const survivorsOnly = evaluateUniverseBacktest("Survivors Only (Biased)", survivors, cfg);
  const fullUniverse = evaluateUniverseBacktest("Observed Cohort incl. Decayed Pools", pools, cfg);

  return {
    survivorsOnly,
    fullUniverse,
    survivorshipIllusionPct: survivorsOnly.netReturnPct - fullUniverse.netReturnPct,
    survivorshipIllusionUsd: survivorsOnly.finalEquityUsd - fullUniverse.finalEquityUsd,
    sharpeIllusion: survivorsOnly.sharpeRatio - fullUniverse.sharpeRatio,
    frictionDragPct: fullUniverse.grossReturnPct - fullUniverse.netReturnPct,
  };
}
