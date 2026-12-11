import { describe, expect, it } from "vitest";
import { computeAmmImpact, computeLpBreakeven } from "../src/lib/quant/amm";
import { auditSingleFill, summarizeWalletForensics, type CandlePoint, type RawWalletFill } from "../src/lib/quant/execution";
import { runSurvivorshipBacktest, type PoolSeriesInput, type BacktestConfig } from "../src/lib/quant/backtest";
import { computeRwaBasisRow, getNyseSession } from "../src/lib/quant/rwa-basis";
import { evaluatePreTradeRisk } from "../src/lib/quant/risk-gates";

describe("AMM impact & LP impermanent loss exactness", () => {
  it("computes exact constant-product price impact and inverse executable depth", () => {
    // Pool reserve $200,000 => one-sided depth D = $100,000
    // With 0 fee, $10,000 order => impact = 10k / 110k = 909.0909 bps
    const res = computeAmmImpact({ orderUsd: 10_000, poolReserveUsd: 200_000, dexFeeBps: 0 });
    expect(res.effectiveDepthUsd).toBeCloseTo(100_000, 6);
    expect(res.priceImpactBps).toBeCloseTo((10_000 / 110_000) * 10_000, 6);

    // Plug executableAt100BpsUsd back into computeAmmImpact (with 0 fee) => exact 100 bps!
    const check = computeAmmImpact({
      orderUsd: res.executableAt100BpsUsd,
      poolReserveUsd: 200_000,
      dexFeeBps: 0,
    });
    expect(check.priceImpactBps).toBeCloseTo(100, 5);

    // Non-zero DEX fee: exact multiplicative loss <= 10,000 bps even for huge orders, and gross round-trip matches target impact
    const withFee = computeAmmImpact({ orderUsd: 10_000_000, poolReserveUsd: 200_000, dexFeeBps: 300 });
    expect(withFee.totalExecutionCostBps).toBeLessThan(10_000);
    expect(withFee.estimatedCostUsd).toBeLessThan(10_000_000);
    const grossRoundTrip = computeAmmImpact({
      orderUsd: withFee.executableAt100BpsUsd,
      poolReserveUsd: 200_000,
      dexFeeBps: 300,
    });
    expect(grossRoundTrip.priceImpactBps).toBeCloseTo(100, 5);
  });

  it("matches exact analytical V2 impermanent loss at 2x price move (-5.719%)", () => {
    // At r = 2 (+100% move), IL = 2*sqrt(2)/3 - 1 = -0.0571909584...
    const lp = computeLpBreakeven({
      depositUsd: 10_000,
      poolReserveUsd: 1_000_000,
      volume24hUsd: 2_000_000,
      feeTierBps: 25,
      priceMovePct: 100,
      horizonDays: 30,
    });
    expect(lp.impermanentLossPct).toBeCloseTo(-5.7190958, 4);
    expect(lp.impermanentLossUsd).toBeCloseTo(-571.9096, 2);
    // Daily fee = $2M * 0.0025 = $5,000; pool share = 1% => $50/day => 30d = $1,500
    expect(lp.feeIncomeHorizonUsd).toBeCloseTo(1500, 4);
    expect(lp.netVsHodlUsd).toBeCloseTo(1500 - 571.9096, 2);
    expect(lp.breakevenDays).toBeCloseTo(571.9096 / 50, 3);
  });

  it("returns zero IL when price is unchanged", () => {
    const lp = computeLpBreakeven({
      depositUsd: 5_000,
      poolReserveUsd: 500_000,
      volume24hUsd: 250_000,
      feeTierBps: 30,
      priceMovePct: 0,
      horizonDays: 14,
    });
    expect(lp.impermanentLossPct).toBeCloseTo(0, 8);
    expect(lp.breakevenDays).toBe(0);
  });
});

describe("Execution forensics: slippage sign convention & MEV sandwich detection", () => {
  const candles: CandlePoint[] = [
    { timestamp: 1700000000, open: 100, high: 103, low: 99, close: 100, volumeUsd: 50_000 },
    { timestamp: 1700000060, open: 100, high: 100.5, low: 98.8, close: 99.2, volumeUsd: 40_000 },
  ];

  it("flags a sandwiched buy fill at candle high that reverts in next minute", () => {
    const fill: RawWalletFill = {
      id: "f1",
      txHash: "sig1",
      blockNumber: 1,
      timestampIso: "2026-12-01T12:00:05Z",
      timestampSec: 1700000005,
      poolAddress: "pool1",
      poolDex: "raydium",
      side: "buy",
      baseTokenAddress: "mintA",
      quoteTokenAddress: "usdc",
      fillPriceUsd: 102.8, // +280 bps above mid=100, at top 95% of candle range [99, 103]
      volumeUsd: 10_000,
      baseAmount: 97.27,
      quoteAmount: 10_000,
    };
    const audited = auditSingleFill({
      fill,
      candles,
      solPriceUsd: 100,
      solanaFeeLamports: 1_000_000, // 0.001 SOL = $0.10
      computeUnits: 120_000,
    });
    expect(audited.slippageBps).toBeCloseTo(280, 3);
    expect(audited.slippageUsd).toBeCloseTo(280, 2);
    expect(audited.mevReversionBps).toBeGreaterThan(300);
    expect(audited.mevRiskFlag).toBe("SANDWICH_LIKELY");
    expect(audited.solanaFeeUsd).toBeCloseTo(0.1, 6);
  });

  it("uses opposite sign for sells (selling above mid = price improvement, negative slippage)", () => {
    const fill: RawWalletFill = {
      id: "f2",
      txHash: "sig2",
      blockNumber: 2,
      timestampIso: "2026-12-01T12:00:10Z",
      timestampSec: 1700000010,
      poolAddress: "pool1",
      poolDex: "orca",
      side: "sell",
      baseTokenAddress: "mintA",
      quoteTokenAddress: "usdc",
      fillPriceUsd: 101.0, // sold 100 bps ABOVE mid=100 => -100 bps slippage (improvement!)
      volumeUsd: 5_000,
      baseAmount: 49.5,
      quoteAmount: 5_000,
    };
    const audited = auditSingleFill({ fill, candles, solPriceUsd: 100 });
    expect(audited.slippageBps).toBeCloseTo(-100, 3);
    expect(audited.slippageUsd).toBeCloseTo(-50, 2);
    expect(audited.mevRiskFlag).toBe("NONE");

    const summary = summarizeWalletForensics("wallet1", [audited]);
    expect(summary.volumeWeightedSlippageBps).toBeCloseTo(-100, 3);
    expect(summary.dexBreakdown[0].dex).toBe("orca");
  });
});

describe("Survivorship-bias-free backtester invariants", () => {
  function makeSeries(prices: number[], startTs = 1700000000): CandlePoint[] {
    return prices.map((p, idx) => ({
      timestamp: startTs + idx * 3600,
      open: p * 0.99,
      high: p * 1.02,
      low: p * 0.98,
      close: p,
      volumeUsd: 100_000,
    }));
  }

  it("quantifies exact positive survivorship illusion when dead/rugged pools are included", () => {
    const winnerPool: PoolSeriesInput = {
      poolAddress: "win1",
      poolName: "WINNER / SOL",
      dex: "raydium",
      isDecayed: false,
      reserveUsd: 1_500_000,
      candles: makeSeries([1, 1.01, 1.0, 1.02, 1.06, 1.12, 1.2, 1.28, 1.35, 1.4, 1.45, 1.5]),
    };
    const ruggedPool: PoolSeriesInput = {
      poolAddress: "rug1",
      poolName: "RUGGED / SOL",
      dex: "pump",
      isDecayed: true,
      reserveUsd: 15_000,
      candles: makeSeries([1, 1.0, 1.01, 1.02, 1.08, 0.4, 0.12, 0.05, 0.02, 0.01, 0.01, 0.01]),
    };

    const cfg: BacktestConfig = {
      initialCapitalUsd: 10_000,
      positionSizePct: 25,
      strategy: "momentum_breakout",
      lookbackBars: 4,
      takeProfitPct: 25,
      stopLossPct: 15,
      dexFeeBps: 25,
      priorityFeeUsd: 0.25,
      maxHoldBars: 6,
    };

    const cmp = runSurvivorshipBacktest([winnerPool, ruggedPool], cfg);
    expect(cmp.survivorsOnly.poolCount).toBe(1);
    expect(cmp.fullUniverse.poolCount).toBe(2);
    expect(cmp.fullUniverse.decayedPoolCount).toBe(1);
    expect(cmp.survivorsOnly.finalEquityUsd).toBeGreaterThan(cmp.fullUniverse.finalEquityUsd);
    expect(cmp.survivorshipIllusionPct).toBeGreaterThan(0);
    expect(cmp.frictionDragPct).toBeGreaterThan(0);
  });
});

describe("RWA / xStocks basis & NYSE session clock", () => {
  it("detects NYSE regular open, after-hours, and weekend accurately", () => {
    // 2026-12-01 (Tuesday) 15:00 UTC = 10:00 EST -> REGULAR
    expect(getNyseSession(new Date("2026-12-01T15:00:00Z")).session).toBe("REGULAR");
    // 2026-12-01 (Tuesday) 22:30 UTC = 17:30 EST -> AFTER_HOURS
    expect(getNyseSession(new Date("2026-12-01T22:30:00Z")).session).toBe("AFTER_HOURS");
    // 2026-12-05 (Saturday) 15:00 UTC -> WEEKEND
    expect(getNyseSession(new Date("2026-12-05T15:00:00Z")).session).toBe("WEEKEND");
  });

  it("computes positive basis bps and positive arb capacity on Solana xStock premium", () => {
    const row = computeRwaBasisRow({
      rwaId: "nvidia",
      coinId: "nvidia-xstock",
      symbol: "NVDAx",
      name: "NVIDIA xStock",
      solanaMint: "Xs_NVDA",
      solanaDexPriceUsd: 158.82,
      referencePriceUsd: 157.25, // ~ +99.84 bps premium
      referenceSource: "Binance NVDAB/USDT",
      solanaReserveUsd: 1_500_000,
      volume24hUsd: 8_000_000,
      priceChange24hPct: 3.9,
      now: new Date("2026-12-01T22:30:00Z"),
    });
    expect(row.basisBps).toBeCloseTo(((158.82 - 157.25) / 157.25) * 10_000, 3);
    expect(row.status).toBe("ARB_WINDOW");
    expect(row.maxArbCapacityUsd).toBeGreaterThan(1_000);
    expect(row.estimatedArbProfitUsd).toBeGreaterThan(0);
  });
});

describe("Asset-class-aware Pre-Trade Risk Gates", () => {
  it("blocks standard SPL token with active mint authority, but allows regulated xStock", () => {
    const splVerdict = evaluatePreTradeRisk({
      assetClass: "SPL",
      symbol: "RISKY",
      orderUsd: 1_000,
      poolReserveUsd: 500_000,
      coingeckoPriceUsd: 1.0,
      jupiterImpliedPriceUsd: 1.002,
      jupiterPriceImpactPct: 0.2,
      gtScore: 80,
      mintAuthority: "yes",
      freezeAuthority: "no",
      top10ExLpPct: 18,
      devHoldingPct: 2,
      poolAgeHours: 120,
    });
    expect(splVerdict.verdict).toBe("BLOCK");

    const rwaVerdict = evaluatePreTradeRisk({
      assetClass: "RWA_XSTOCK",
      symbol: "NVDAx",
      orderUsd: 1_000,
      poolReserveUsd: 1_500_000,
      coingeckoPriceUsd: 157.25,
      jupiterImpliedPriceUsd: 157.40,
      jupiterPriceImpactPct: 0.05,
      gtScore: 85,
      mintAuthority: "yes",
      freezeAuthority: "yes",
      top10ExLpPct: 45,
      devHoldingPct: 0,
      poolAgeHours: 2000,
      now: new Date("2026-12-01T15:00:00Z"),
    });
    expect(rwaVerdict.verdict).toBe("ALLOW");
    expect(rwaVerdict.riskScore).toBe(0);
  });

  it("blocks execution when Jupiter quote deviates >= 250 bps from CoinGecko market", () => {
    const res = evaluatePreTradeRisk({
      assetClass: "SPL",
      symbol: "DEVIANT",
      orderUsd: 2_000,
      poolReserveUsd: 800_000,
      coingeckoPriceUsd: 10.0,
      jupiterImpliedPriceUsd: 10.35, // +350 bps!
      jupiterPriceImpactPct: 0.1,
      gtScore: 85,
      mintAuthority: "no",
      freezeAuthority: "no",
      top10ExLpPct: 15,
      devHoldingPct: 0,
      poolAgeHours: 500,
    });
    expect(res.verdict).toBe("BLOCK");
    expect(res.jupiterVsCoingeckoBps).toBeCloseTo(350, 3);
  });
});

describe("CLMM out-of-range fee accrual guard", () => {
  it("flags out-of-range CLMM positions and scales fee APR down proportionally", () => {
    const inRange = computeLpBreakeven({
      depositUsd: 10_000,
      poolReserveUsd: 1_000_000,
      volume24hUsd: 2_000_000,
      feeTierBps: 25,
      priceMovePct: 10,
      horizonDays: 30,
      rangeWidthPct: 25,
    });
    const outRange = computeLpBreakeven({
      depositUsd: 10_000,
      poolReserveUsd: 1_000_000,
      volume24hUsd: 2_000_000,
      feeTierBps: 25,
      priceMovePct: 75,
      horizonDays: 30,
      rangeWidthPct: 25,
    });
    expect(inRange.outOfRange).toBe(false);
    expect(inRange.inRangePct).toBeCloseTo(100, 4);
    expect(outRange.outOfRange).toBe(true);
    expect(outRange.inRangePct).toBeCloseTo(33.3333, 2);
    expect(outRange.estimatedFeeAprPct).toBeCloseTo(inRange.estimatedFeeAprPct / 3, 2);
  });
});

describe("Backtest Liquidity-Depth Cap Guard", () => {
  it("caps position size to <=5% of pool reserve and lowers friction drag on thin pools", () => {
    const thinPool: PoolSeriesInput = {
      poolAddress: "thin1",
      poolName: "THIN / SOL",
      dex: "pumpswap",
      isDecayed: true,
      reserveUsd: 10_000,
      candles: [1, 1.01, 1.0, 1.02, 1.07, 1.12, 0.9, 0.7, 0.5, 0.3].map((p, idx) => ({
        timestamp: 1700000000 + idx * 3600,
        open: p * 0.99,
        high: p * 1.02,
        low: p * 0.98,
        close: p,
        volumeUsd: 50_000,
      })),
    };
    const baseCfg: BacktestConfig = {
      initialCapitalUsd: 25_000,
      positionSizePct: 20, // $5,000 raw order into $10,000 pool = 50% of pool!
      strategy: "momentum_breakout",
      lookbackBars: 4,
      takeProfitPct: 20,
      stopLossPct: 12,
      dexFeeBps: 25,
      priorityFeeUsd: 0.25,
      maxHoldBars: 6,
    };
    const uncapped = runSurvivorshipBacktest([thinPool], baseCfg);
    const capped = runSurvivorshipBacktest([thinPool], { ...baseCfg, maxPoolParticipationPct: 5 });
    expect(capped.fullUniverse.avgSlippageBps).toBeLessThan(uncapped.fullUniverse.avgSlippageBps);
    expect(capped.fullUniverse.finalEquityUsd).toBeGreaterThan(uncapped.fullUniverse.finalEquityUsd);
  });
});

import { runMonteCarloAndTwap } from "../src/lib/quant/monte-carlo";

describe("10,000-Path Bootstrap Monte Carlo VaR/CVaR & TWAP Slicer", () => {
  it("computes CVaR >= VaR95 and recommends multi-slice TWAP for large orders in moderate pools", () => {
    const candles = Array.from({ length: 72 }, (_, i) => {
      const price = 100 * Math.exp(Math.sin(i / 4) * 0.04 + (i % 5 === 0 ? -0.015 : 0.004));
      return {
        timestamp: 1764000000 + i * 3600,
        open: price * 0.995,
        high: price * 1.01,
        low: price * 0.99,
        close: price,
        volumeUsd: 120_000,
      };
    });
    const report = runMonteCarloAndTwap({
      poolAddress: "TestPool11111111111111111111111111111111111",
      candles,
      orderUsd: 50_000,
      reserveUsd: 200_000,
      paths: 4_000,
      horizonHours: 24,
    });
    expect(report.cvar95Pct).toBeGreaterThanOrEqual(report.var95Pct);
    expect(report.var99Pct).toBeGreaterThanOrEqual(report.var95Pct);
    expect(report.histogram).toHaveLength(24);
    expect(report.optimalSlices).toBeGreaterThan(1);
    expect(report.maxUsdSaved).toBeGreaterThan(0);
  });
});

describe("TWAP 1x AMM Impact Consistency with amm.ts", () => {
  it("matches exact 50/50 one-sided depth Q/(R/2 + Q) on 1x Market slice", () => {
    const candles = Array.from({ length: 24 }, (_, i) => ({
      timestamp: 1764000000 + i * 3600,
      open: 10,
      high: 10.2,
      low: 9.8,
      close: 10 * (1 + (i % 2 === 0 ? 0.01 : -0.01)),
      volumeUsd: 100_000,
    }));
    const rep = runMonteCarloAndTwap({
      poolAddress: "PoolConsistency1111111111111111111111111111",
      candles,
      orderUsd: 25_000,
      reserveUsd: 500_000, // one-sided depth = 250,000 => 25k / 275k = 909.1 bps
    });
    expect(rep.twapSchedule[0].ammImpactBps).toBeCloseTo(909.1, 0);
    expect(rep.isSyntheticFallback).toBe(false);
  });
});

import { computeCrossDexDislocation, computeImpactFrontier } from "../src/lib/quant/dex-arb";

describe("Cross-DEX Dislocation Scanner & Slippage Frontier", () => {
  it("detects net executable spread across distinct Solana DEXs and filters bad >8% outlier pools", () => {
    const res = computeCrossDexDislocation({
      symbol: "JUP",
      mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
      pools: [
        { poolAddress: "P1", poolName: "JUP/SOL", dex: "orca", priceUsd: 1.0, reserveUsd: 400_000, volume24hUsd: 800_000 },
        { poolAddress: "P2", poolName: "JUP/USDC", dex: "raydium-clmm", priceUsd: 1.005, reserveUsd: 500_000, volume24hUsd: 900_000 },
        { poolAddress: "P3", poolName: "JUP/SOL", dex: "meteora", priceUsd: 1.002, reserveUsd: 350_000, volume24hUsd: 600_000 },
        { poolAddress: "P_BAD", poolName: "JUP/SOL", dex: "spoof-dex", priceUsd: 1.45, reserveUsd: 60_000, volume24hUsd: 100 },
      ],
      roundTripFeeBps: 30,
    });
    expect(res).not.toBeNull();
    expect(res!.venueCount).toBe(3);
    expect(res!.grossSpreadBps).toBeCloseTo(50, 0);
    expect(res!.netArbBps).toBeCloseTo(20, 0);
    expect(res!.executableStatus).toBe("INDICATIVE_SPREAD");
  });

  it("computes monotonically rising 1x market impact across $1K -> $250K with TWAP savings", () => {
    const frontier = computeImpactFrontier({ reserveUsd: 500_000, hourlyVolPct: 1.2 });
    expect(frontier).toHaveLength(7);
    expect(frontier[6].oneShotBps).toBeGreaterThan(frontier[0].oneShotBps);
    expect(frontier[5].optimalTwapBps).toBeLessThan(frontier[5].oneShotBps);
  });
});
