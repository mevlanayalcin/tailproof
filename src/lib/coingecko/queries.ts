import { cgGet } from "./client";
import type {
  ApiAuditEntry,
  CgPoolItem,
  CgTokenInfoAttributes,
  CgTopHolder,
  CgTopTrader,
  CgWalletTradeItem,
} from "./types";
import type { CandlePoint } from "../quant/execution";

export interface KeyUsageInfo {
  plan: string;
  rate_limit_request_per_minute: number;
  monthly_call_credit: number;
  current_total_monthly_calls: number;
  current_remaining_monthly_calls: number;
}

export async function fetchKeyUsage(audit?: ApiAuditEntry[]): Promise<KeyUsageInfo> {
  return cgGet<KeyUsageInfo>("/key", undefined, { ttlMs: 30_000, auditCollector: audit });
}

export async function fetchSolPriceUsd(audit?: ApiAuditEntry[]): Promise<number> {
  const res = await cgGet<{
    data?: { attributes?: { token_prices?: Record<string, string> } };
  }>(
    "/onchain/simple/networks/solana/token_price/So11111111111111111111111111111111111111112",
    undefined,
    { ttlMs: 20_000, auditCollector: audit }
  );
  const p = Number(
    res?.data?.attributes?.token_prices?.["So11111111111111111111111111111111111111112"] ?? 140
  );
  return Number.isFinite(p) && p > 0 ? p : 140;
}

export async function fetchSolanaMegafilterPools(
  params: Record<string, string | number | boolean | undefined>,
  audit?: ApiAuditEntry[]
): Promise<{
  pools: CgPoolItem[];
  tokensById: Map<string, { address: string; name: string; symbol: string; image_url?: string }>;
}> {
  const raw = await cgGet<{
    data?: CgPoolItem[];
    included?: Array<{
      id: string;
      type: string;
      attributes?: { address?: string; name?: string; symbol?: string; image_url?: string };
    }>;
  }>("/onchain/pools/megafilter", { networks: "solana", include: "base_token,quote_token,dex", ...params }, {
    ttlMs: 45_000,
    auditCollector: audit,
  });

  const tokensById = new Map<string, { address: string; name: string; symbol: string; image_url?: string }>();
  for (const inc of raw.included ?? []) {
    if (inc.type === "token" && inc.attributes?.address) {
      tokensById.set(inc.id, {
        address: inc.attributes.address,
        name: inc.attributes.name ?? inc.attributes.symbol ?? "Token",
        symbol: inc.attributes.symbol ?? "TKN",
        image_url: inc.attributes.image_url,
      });
    }
  }
  return { pools: raw.data ?? [], tokensById };
}

export async function fetchPoolOhlcv(params: {
  poolAddress: string;
  timeframe: "minute" | "hour" | "day";
  aggregate?: number;
  limit?: number;
  beforeTimestamp?: number;
  audit?: ApiAuditEntry[];
}): Promise<CandlePoint[]> {
  const raw = await cgGet<{
    data?: { attributes?: { ohlcv_list?: number[][] } };
  }>(
    `/onchain/networks/solana/pools/${params.poolAddress}/ohlcv/${params.timeframe}`,
    {
      aggregate: params.aggregate ?? 1,
      limit: params.limit ?? 100,
      before_timestamp: params.beforeTimestamp,
      currency: "usd",
    },
    { ttlMs: 45_000, auditCollector: params.audit }
  );

  const list = raw?.data?.attributes?.ohlcv_list ?? [];
  return list
    .map(([ts, o, h, l, c, v]) => ({
      timestamp: Number(ts),
      open: Number(o),
      high: Number(h),
      low: Number(l),
      close: Number(c),
      volumeUsd: Number(v),
    }))
    .filter((x) => Number.isFinite(x.timestamp) && Number.isFinite(x.close) && x.close > 0)
    .sort((a, b) => a.timestamp - b.timestamp);
}

export async function fetchWalletTrades(
  walletAddress: string,
  limit = 40,
  audit?: ApiAuditEntry[]
): Promise<CgWalletTradeItem[]> {
  const raw = await cgGet<{ data?: CgWalletTradeItem[] }>(
    `/onchain/networks/solana/wallets/${walletAddress}/trades`,
    { limit },
    { ttlMs: 25_000, auditCollector: audit }
  );
  return raw?.data ?? [];
}

export async function fetchWalletPnl(
  walletAddress: string,
  audit?: ApiAuditEntry[]
): Promise<{
  totalRealizedPnlUsd: number;
  totalUnrealizedPnlUsd: number;
  totalTokens: number;
  tokenStats: Array<{
    address: string;
    name: string;
    symbol: string;
    realizedPnlUsd: number;
    unrealizedPnlUsd: number;
    avgBuyUsd: number;
    avgSellUsd: number;
  }>;
}> {
  const raw = await cgGet<{
    data?: {
      attributes?: {
        total_realized_pnl_usd?: string;
        total_unrealized_pnl_usd?: string;
        total_tokens?: number;
        token_stats?: Array<{
          address: string;
          name: string;
          symbol: string;
          realized_pnl_usd: string | null;
          unrealized_pnl_usd: string | null;
          average_buy_price_usd: string | null;
          average_sell_price_usd: string | null;
        }>;
      };
    };
  }>(`/onchain/wallets/${walletAddress}/pnl`, { networks: "solana" }, { ttlMs: 45_000, auditCollector: audit });

  const a = raw?.data?.attributes;
  return {
    totalRealizedPnlUsd: Number(a?.total_realized_pnl_usd ?? 0) || 0,
    totalUnrealizedPnlUsd: Number(a?.total_unrealized_pnl_usd ?? 0) || 0,
    totalTokens: Number(a?.total_tokens ?? 0) || 0,
    tokenStats: (a?.token_stats ?? []).slice(0, 12).map((t) => ({
      address: t.address,
      name: t.name,
      symbol: t.symbol,
      realizedPnlUsd: Number(t.realized_pnl_usd ?? 0) || 0,
      unrealizedPnlUsd: Number(t.unrealized_pnl_usd ?? 0) || 0,
      avgBuyUsd: Number(t.average_buy_price_usd ?? 0) || 0,
      avgSellUsd: Number(t.average_sell_price_usd ?? 0) || 0,
    })),
  };
}

export async function fetchTokenSecurityBundle(
  mintAddress: string,
  audit?: ApiAuditEntry[]
): Promise<{
  info: CgTokenInfoAttributes | null;
  topHolders: CgTopHolder[];
  topTraders: CgTopTrader[];
  topPools: CgPoolItem[];
}> {
  const [infoRes, holdersRes, tradersRes, poolsRes] = await Promise.allSettled([
    cgGet<{ data?: { attributes?: CgTokenInfoAttributes } }>(
      `/onchain/networks/solana/tokens/${mintAddress}/info`,
      undefined,
      { ttlMs: 60_000, auditCollector: audit }
    ),
    cgGet<{ data?: { attributes?: { holders?: CgTopHolder[] } } }>(
      `/onchain/networks/solana/tokens/${mintAddress}/top_holders`,
      { holders: 20 },
      { ttlMs: 60_000, auditCollector: audit }
    ),
    cgGet<{ data?: { attributes?: { traders?: CgTopTrader[] } } }>(
      `/onchain/networks/solana/tokens/${mintAddress}/top_traders`,
      { traders: 8 },
      { ttlMs: 60_000, auditCollector: audit }
    ),
    cgGet<{ data?: CgPoolItem[] }>(
      `/onchain/networks/solana/tokens/${mintAddress}/pools`,
      { page: 1 },
      { ttlMs: 30_000, auditCollector: audit }
    ),
  ]);

  return {
    info: infoRes.status === "fulfilled" ? (infoRes.value?.data?.attributes ?? null) : null,
    topHolders: holdersRes.status === "fulfilled" ? (holdersRes.value?.data?.attributes?.holders ?? []) : [],
    topTraders: tradersRes.status === "fulfilled" ? (tradersRes.value?.data?.attributes?.traders ?? []) : [],
    topPools: poolsRes.status === "fulfilled" ? (poolsRes.value?.data ?? []) : [],
  };
}

export async function fetchMultiTokens(
  addresses: string[],
  audit?: ApiAuditEntry[]
): Promise<{
  tokens: Array<{
    address: string;
    name: string;
    symbol: string;
    decimals: number;
    imageUrl?: string;
    coinId?: string | null;
    priceUsd: number;
    totalReserveUsd: number;
    volume24hUsd: number;
    marketCapUsd: number;
    topPoolAddress?: string;
  }>;
  poolsById: Map<string, CgPoolItem>;
}> {
  const unique = Array.from(new Set(addresses.filter(Boolean))).slice(0, 30);
  if (unique.length === 0) return { tokens: [], poolsById: new Map() };

  const raw = await cgGet<{
    data?: Array<{
      id: string;
      attributes: {
        address: string;
        name: string;
        symbol: string;
        decimals: number;
        image_url?: string;
        coingecko_coin_id?: string | null;
        price_usd?: string | null;
        total_reserve_in_usd?: string | null;
        volume_usd?: { h24?: string | null };
        market_cap_usd?: string | null;
      };
      relationships?: { top_pools?: { data?: Array<{ id: string }> } };
    }>;
    included?: CgPoolItem[];
  }>(`/onchain/networks/solana/tokens/multi/${unique.join(",")}`, { include: "top_pools" }, {
    ttlMs: 30_000,
    auditCollector: audit,
  });

  const poolsById = new Map<string, CgPoolItem>();
  for (const inc of raw.included ?? []) {
    poolsById.set(inc.id, inc);
  }

  const tokens = (raw.data ?? []).map((t) => {
    const firstPoolId = t.relationships?.top_pools?.data?.[0]?.id;
    const pool = firstPoolId ? poolsById.get(firstPoolId) : undefined;
    return {
      address: t.attributes.address,
      name: t.attributes.name,
      symbol: t.attributes.symbol,
      decimals: t.attributes.decimals ?? 6,
      imageUrl: t.attributes.image_url,
      coinId: t.attributes.coingecko_coin_id,
      priceUsd: Number(t.attributes.price_usd ?? 0) || 0,
      totalReserveUsd: Number(t.attributes.total_reserve_in_usd ?? 0) || 0,
      volume24hUsd: Number(t.attributes.volume_usd?.h24 ?? 0) || 0,
      marketCapUsd: Number(t.attributes.market_cap_usd ?? 0) || 0,
      topPoolAddress: pool?.attributes?.address,
    };
  });

  return { tokens, poolsById };
}

export async function fetchXStocksCatalog(audit?: ApiAuditEntry[]): Promise<{
  issuerMarketCapUsd: number;
  issuerVolume24hUsd: number;
  solanaMintsByCoinId: Map<string, string>;
  topMarkets: Array<{
    id: string;
    symbol: string;
    name: string;
    image: string;
    current_price: number;
    market_cap: number;
    total_volume: number;
    price_change_percentage_24h: number;
  }>;
}> {
  const [issuer, markets] = await Promise.all([
    cgGet<{
      market_cap?: number;
      volume_24h?: number;
      tokens?: Array<{ id: string; symbol: string; name: string; platforms?: Record<string, string> }>;
    }>("/rwas/issuers/xstocks-ecosystem", undefined, { ttlMs: 300_000, auditCollector: audit }),
    cgGet<
      Array<{
        id: string;
        symbol: string;
        name: string;
        image: string;
        current_price: number;
        market_cap: number;
        total_volume: number;
        price_change_percentage_24h: number;
      }>
    >(
      "/coins/markets",
      { vs_currency: "usd", category: "xstocks-ecosystem", order: "volume_desc", per_page: 25, page: 1 },
      { ttlMs: 45_000, auditCollector: audit }
    ),
  ]);

  const solanaMintsByCoinId = new Map<string, string>();
  for (const t of issuer.tokens ?? []) {
    const mint = t.platforms?.solana;
    if (mint) solanaMintsByCoinId.set(t.id, mint);
  }

  return {
    issuerMarketCapUsd: Number(issuer.market_cap ?? 0) || 0,
    issuerVolume24hUsd: Number(issuer.volume_24h ?? 0) || 0,
    solanaMintsByCoinId,
    topMarkets: markets ?? [],
  };
}
