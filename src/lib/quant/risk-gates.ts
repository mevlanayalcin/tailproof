import { computeAmmImpact } from "./amm";
import { getNyseSession } from "./rwa-basis";

export type GateSeverity = "PASS" | "WARN" | "BLOCK";

export interface RiskGateCheck {
  id: string;
  label: string;
  severity: GateSeverity;
  value: string;
  threshold: string;
  rationale: string;
}

export interface PreTradeRiskInput {
  assetClass: "SPL" | "RWA_XSTOCK";
  symbol: string;
  orderUsd: number;
  poolReserveUsd: number;
  coingeckoPriceUsd: number;
  jupiterImpliedPriceUsd: number | null;
  jupiterPriceImpactPct: number | null;
  gtScore: number | null;
  mintAuthority: "yes" | "no" | "unknown";
  freezeAuthority: "yes" | "no" | "unknown";
  top10ExLpPct: number | null;
  devHoldingPct: number | null;
  poolAgeHours: number | null;
  now?: Date;
}

export interface PreTradeRiskVerdict {
  verdict: "ALLOW" | "CAUTION" | "BLOCK";
  riskScore: number; // 0 (safest) to 100 (highest risk)
  jupiterVsCoingeckoBps: number | null;
  ammImpactBps: number;
  executableAt100BpsUsd: number;
  checks: RiskGateCheck[];
}

export function evaluatePreTradeRisk(input: PreTradeRiskInput): PreTradeRiskVerdict {
  const checks: RiskGateCheck[] = [];
  let riskPoints = 0;

  const amm = computeAmmImpact({
    orderUsd: input.orderUsd,
    poolReserveUsd: input.poolReserveUsd,
  });

  // 1. Liquidity & Order-to-Depth Ratio
  const orderToReservePct = input.poolReserveUsd > 0 ? (input.orderUsd / input.poolReserveUsd) * 100 : 100;
  if (input.poolReserveUsd < 25_000 || orderToReservePct > 10) {
    riskPoints += 30;
    checks.push({
      id: "liquidity_depth",
      label: "Pool Depth vs. Order Size",
      severity: "BLOCK",
      value: `$${Math.round(input.poolReserveUsd).toLocaleString()} (${orderToReservePct.toFixed(1)}% of pool)`,
      threshold: ">= $25k reserve & <= 10% order/pool",
      rationale: "Order would cause severe AMM slippage or exit liquidity trap.",
    });
  } else if (input.poolReserveUsd < 100_000 || orderToReservePct > 3) {
    riskPoints += 14;
    checks.push({
      id: "liquidity_depth",
      label: "Pool Depth vs. Order Size",
      severity: "WARN",
      value: `$${Math.round(input.poolReserveUsd).toLocaleString()} (${orderToReservePct.toFixed(2)}% of pool)`,
      threshold: ">= $100k reserve & <= 3% order/pool",
      rationale: "Consider splitting order via TWAP or lowering notional.",
    });
  } else {
    checks.push({
      id: "liquidity_depth",
      label: "Pool Depth vs. Order Size",
      severity: "PASS",
      value: `$${Math.round(input.poolReserveUsd).toLocaleString()} (${orderToReservePct.toFixed(2)}% of pool)`,
      threshold: ">= $100k reserve & <= 3% order/pool",
      rationale: "Healthy Solana DEX liquidity relative to requested size.",
    });
  }

  // 2. Jupiter Quote vs CoinGecko Reference Deviation
  let jupiterVsCoingeckoBps: number | null = null;
  if (input.jupiterImpliedPriceUsd !== null && input.coingeckoPriceUsd > 0) {
    jupiterVsCoingeckoBps =
      ((input.jupiterImpliedPriceUsd - input.coingeckoPriceUsd) / input.coingeckoPriceUsd) * 10_000;
    const absDev = Math.abs(jupiterVsCoingeckoBps);
    if (absDev >= 250) {
      riskPoints += 28;
      checks.push({
        id: "jup_cg_deviation",
        label: "Jupiter Quote vs. CoinGecko Market",
        severity: "BLOCK",
        value: `${jupiterVsCoingeckoBps >= 0 ? "+" : ""}${jupiterVsCoingeckoBps.toFixed(1)} bps`,
        threshold: "|dev| < 250 bps",
        rationale: "Severe price dislocation between executable Jupiter route and CoinGecko reference.",
      });
    } else if (absDev >= 80) {
      riskPoints += 12;
      checks.push({
        id: "jup_cg_deviation",
        label: "Jupiter Quote vs. CoinGecko Market",
        severity: "WARN",
        value: `${jupiterVsCoingeckoBps >= 0 ? "+" : ""}${jupiterVsCoingeckoBps.toFixed(1)} bps`,
        threshold: "|dev| < 80 bps",
        rationale: "Elevated routing spread; verify slippage cap before signing.",
      });
    } else {
      checks.push({
        id: "jup_cg_deviation",
        label: "Jupiter Quote vs. CoinGecko Market",
        severity: "PASS",
        value: `${jupiterVsCoingeckoBps >= 0 ? "+" : ""}${jupiterVsCoingeckoBps.toFixed(1)} bps`,
        threshold: "|dev| < 80 bps",
        rationale: "Jupiter executable quote tightly aligned with CoinGecko market price.",
      });
    }
  } else {
    riskPoints += 12;
    checks.push({
      id: "jup_cg_deviation",
      label: "Jupiter Quote vs. CoinGecko Market",
      severity: "WARN",
      value: "Reference comparison unavailable",
      threshold: "Independent CoinGecko + Jupiter quotes required",
      rationale: "Independent CoinGecko reference or Jupiter executable quote unavailable; never self-compared.",
    });
  }

  // 3. Asset-Class-Aware Authority & Session Check
  if (input.assetClass === "RWA_XSTOCK") {
    const clock = getNyseSession(input.now);
    checks.push({
      id: "rwa_authority",
      label: "Issuer Authority (RWA Policy)",
      severity: "PASS",
      value: `mint=${input.mintAuthority}, freeze=${input.freezeAuthority}`,
      threshold: "Issuer-controlled expected for regulated xStocks",
      rationale: "Regulated RWA issuers retain mint/freeze authority for redemption & compliance; not flagged as SPL rug risk.",
    });
    if (!clock.isRegularOpen) {
      riskPoints += 10;
      checks.push({
        id: "nyse_session",
        label: "NYSE Underlying Market Hours",
        severity: "WARN",
        value: `${clock.session} (${clock.nyTimeFormatted})`,
        threshold: "REGULAR session (09:30–16:00 ET)",
        rationale: clock.spreadRiskNote,
      });
    } else {
      checks.push({
        id: "nyse_session",
        label: "NYSE Underlying Market Hours",
        severity: "PASS",
        value: `REGULAR (${clock.nyTimeFormatted})`,
        threshold: "REGULAR session (09:30–16:00 ET)",
        rationale: clock.spreadRiskNote,
      });
    }
  } else {
    // Strict SPL Token Authority Checks
    if (input.mintAuthority === "yes" || input.freezeAuthority === "yes") {
      riskPoints += 35;
      checks.push({
        id: "spl_authority",
        label: "SPL Mint & Freeze Authority",
        severity: "BLOCK",
        value: `mint=${input.mintAuthority}, freeze=${input.freezeAuthority}`,
        threshold: "mint=no & freeze=no",
        rationale: "Active mint or freeze authority allows supply dilution or wallet freezing on non-RWA SPL token.",
      });
    } else {
      checks.push({
        id: "spl_authority",
        label: "SPL Mint & Freeze Authority",
        severity: "PASS",
        value: `mint=${input.mintAuthority}, freeze=${input.freezeAuthority}`,
        threshold: "mint=no & freeze=no",
        rationale: "Mint and freeze authorities are revoked.",
      });
    }
  }

  // 4. LP-Excluded Top-10 Holder Concentration
  if (input.top10ExLpPct !== null) {
    const blockCap = input.assetClass === "RWA_XSTOCK" ? 95 : 55;
    const warnCap = input.assetClass === "RWA_XSTOCK" ? 80 : 30;
    if (input.top10ExLpPct > blockCap) {
      riskPoints += 25;
      checks.push({
        id: "holder_concentration",
        label: "Top-10 Holders (LP Excluded)",
        severity: "BLOCK",
        value: `${input.top10ExLpPct.toFixed(1)}%`,
        threshold: `<= ${blockCap}%`,
        rationale: "Extreme supply concentration outside liquidity pools creates acute dump risk.",
      });
    } else if (input.top10ExLpPct > warnCap) {
      riskPoints += 12;
      checks.push({
        id: "holder_concentration",
        label: "Top-10 Holders (LP Excluded)",
        severity: "WARN",
        value: `${input.top10ExLpPct.toFixed(1)}%`,
        threshold: `<= ${warnCap}%`,
        rationale: "Moderately concentrated holder distribution.",
      });
    } else {
      checks.push({
        id: "holder_concentration",
        label: "Top-10 Holders (LP Excluded)",
        severity: "PASS",
        value: `${input.top10ExLpPct.toFixed(1)}%`,
        threshold: `<= ${warnCap}%`,
        rationale: "Well-distributed holder base after stripping LP vaults.",
      });
    }
  }

  // 5. CoinGecko GT Score
  if (input.gtScore !== null) {
    if (input.gtScore < 45) {
      riskPoints += 22;
      checks.push({
        id: "gt_score",
        label: "CoinGecko GT Score",
        severity: "BLOCK",
        value: `${input.gtScore.toFixed(1)} / 100`,
        threshold: ">= 45 (pass >= 70)",
        rationale: "Low composite GeckoTerminal trust score across pool, tx, and holder signals.",
      });
    } else if (input.gtScore < 70) {
      riskPoints += 10;
      checks.push({
        id: "gt_score",
        label: "CoinGecko GT Score",
        severity: "WARN",
        value: `${input.gtScore.toFixed(1)} / 100`,
        threshold: ">= 70",
        rationale: "Mid-tier GT Score; monitor pool maturity and holder breadth.",
      });
    } else {
      checks.push({
        id: "gt_score",
        label: "CoinGecko GT Score",
        severity: "PASS",
        value: `${input.gtScore.toFixed(1)} / 100`,
        threshold: ">= 70",
        rationale: "Strong composite GeckoTerminal trust score.",
      });
    }
  }

  // 6. Pool Age
  if (input.poolAgeHours !== null) {
    if (input.poolAgeHours < 6) {
      riskPoints += 18;
      checks.push({
        id: "pool_age",
        label: "Pool Maturity",
        severity: "WARN",
        value: `${input.poolAgeHours.toFixed(1)}h`,
        threshold: ">= 24h",
        rationale: "Brand-new Solana pool with elevated rug/liquidity-pull hazard.",
      });
    } else {
      checks.push({
        id: "pool_age",
        label: "Pool Maturity",
        severity: "PASS",
        value: input.poolAgeHours >= 48 ? `${Math.round(input.poolAgeHours / 24)}d` : `${input.poolAgeHours.toFixed(1)}h`,
        threshold: ">= 6h",
        rationale: "Pool has survived initial launch volatility window.",
      });
    }
  }

  const hasBlock = checks.some((c) => c.severity === "BLOCK");
  const hasWarn = checks.some((c) => c.severity === "WARN");
  const verdict: PreTradeRiskVerdict["verdict"] = hasBlock
    ? "BLOCK"
    : hasWarn
      ? "CAUTION"
      : "ALLOW";

  return {
    verdict,
    riskScore: Math.min(100, riskPoints),
    jupiterVsCoingeckoBps,
    ammImpactBps: amm.priceImpactBps,
    executableAt100BpsUsd: amm.executableAt100BpsUsd,
    checks,
  };
}
