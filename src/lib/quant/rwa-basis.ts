import { computeAmmImpact } from "./amm";

export type NyseSession = "REGULAR" | "PRE_MARKET" | "AFTER_HOURS" | "WEEKEND";

export interface NyseClockStatus {
  session: NyseSession;
  nyTimeFormatted: string;
  isRegularOpen: boolean;
  spreadRiskNote: string;
}

export interface RwaBasisRow {
  rwaId: string;
  coinId: string;
  symbol: string;
  name: string;
  solanaMint: string;
  imageUrl?: string;
  solanaDexPriceUsd: number;
  referencePriceUsd: number;
  referenceSource: string;
  basisBps: number; // positive = Solana DEX trading at premium over reference
  absBasisBps: number;
  solanaReserveUsd: number;
  volume24hUsd: number;
  priceChange24hPct: number;
  executableAt100BpsUsd: number;
  /** Max USD order size before constant-product AMM impact eats the entire observed basis spread */
  maxArbCapacityUsd: number;
  estimatedArbProfitUsd: number;
  session: NyseSession;
  status: "TIGHT" | "ELEVATED_SPREAD" | "ARB_WINDOW";
}

/**
 * Exact America/New_York market session clock using Intl.DateTimeFormat (handles EST/EDT DST automatically).
 */
export function getNyseSession(now: Date = new Date()): NyseClockStatus {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "Mon";
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const minutesOfDay = (hour === 24 ? 0 : hour) * 60 + minute;

  const nyTimeFormatted = `${weekday} ${String(hour === 24 ? 0 : hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} ET`;

  if (weekday === "Sat" || weekday === "Sun") {
    return {
      session: "WEEKEND",
      nyTimeFormatted,
      isRegularOpen: false,
      spreadRiskNote: "NYSE closed (weekend). Solana xStocks trade 24/7; oracle/DEX premium-discount widens until Monday 09:30 ET.",
    };
  }
  if (minutesOfDay >= 9 * 60 + 30 && minutesOfDay < 16 * 60) {
    return {
      session: "REGULAR",
      nyTimeFormatted,
      isRegularOpen: true,
      spreadRiskNote: "NYSE regular session open (09:30–16:00 ET). Arb desks keep xStock basis tightest.",
    };
  }
  if (minutesOfDay >= 4 * 60 && minutesOfDay < 9 * 60 + 30) {
    return {
      session: "PRE_MARKET",
      nyTimeFormatted,
      isRegularOpen: false,
      spreadRiskNote: "NYSE pre-market (04:00–09:30 ET). Thinner equity book can drive temporary Solana xStock basis.",
    };
  }
  return {
    session: "AFTER_HOURS",
    nyTimeFormatted,
    isRegularOpen: false,
    spreadRiskNote: "NYSE after-hours / closed. Earnings or macro shocks price on Solana DEXs before traditional open.",
  };
}

export function computeRwaBasisRow(params: {
  rwaId: string;
  coinId: string;
  symbol: string;
  name: string;
  solanaMint: string;
  imageUrl?: string;
  solanaDexPriceUsd: number;
  referencePriceUsd: number;
  referenceSource: string;
  solanaReserveUsd: number;
  volume24hUsd: number;
  priceChange24hPct: number;
  dexFeeBps?: number;
  now?: Date;
}): RwaBasisRow {
  const clock = getNyseSession(params.now);
  const dexFeeBps = params.dexFeeBps ?? 25;
  const basisBps =
    params.referencePriceUsd > 0
      ? ((params.solanaDexPriceUsd - params.referencePriceUsd) / params.referencePriceUsd) * 10_000
      : 0;
  const absBasisBps = Math.abs(basisBps);

  const amm = computeAmmImpact({
    orderUsd: 10_000,
    poolReserveUsd: params.solanaReserveUsd,
    dexFeeBps,
  });

  // Net arbitrageable spread after DEX fee
  const netSpreadBps = Math.max(0, absBasisBps - dexFeeBps);
  // Optimal trade size in x*y=k to maximize arb profit: move spot price to reference => sqrt(1 + s) - 1 times D
  const s = netSpreadBps / 10_000;
  const maxArbCapacityUsd =
    s > 0 && amm.effectiveDepthUsd > 0 ? amm.effectiveDepthUsd * (Math.sqrt(1 + s) - 1) : 0;
  // Average realized capture on optimal arb trade is ~half the net spread
  const estimatedArbProfitUsd = maxArbCapacityUsd * (s / 2);

  let status: RwaBasisRow["status"] = "TIGHT";
  if (netSpreadBps >= 50 && maxArbCapacityUsd >= 500) {
    status = "ARB_WINDOW";
  } else if (absBasisBps >= 30) {
    status = "ELEVATED_SPREAD";
  }

  return {
    rwaId: params.rwaId,
    coinId: params.coinId,
    symbol: params.symbol,
    name: params.name,
    solanaMint: params.solanaMint,
    imageUrl: params.imageUrl,
    solanaDexPriceUsd: params.solanaDexPriceUsd,
    referencePriceUsd: params.referencePriceUsd,
    referenceSource: params.referenceSource,
    basisBps,
    absBasisBps,
    solanaReserveUsd: params.solanaReserveUsd,
    volume24hUsd: params.volume24hUsd,
    priceChange24hPct: params.priceChange24hPct,
    executableAt100BpsUsd: amm.executableAt100BpsUsd,
    maxArbCapacityUsd,
    estimatedArbProfitUsd,
    session: clock.session,
    status,
  };
}
