export interface ApiAuditEntry {
  id: string;
  provider: "coingecko" | "solana-rpc" | "jupiter";
  endpoint: string;
  params: string;
  status: number;
  latencyMs: number;
  cacheHit: boolean;
  timestamp: string;
  docsUrl?: string;
}

export interface CgPoolAttributes {
  address: string;
  name: string;
  base_token_price_usd: string | null;
  quote_token_price_usd: string | null;
  reserve_in_usd: string | null;
  fdv_usd: string | null;
  market_cap_usd: string | null;
  pool_created_at: string | null;
  price_change_percentage?: {
    m5?: string;
    m15?: string;
    m30?: string;
    h1?: string;
    h6?: string;
    h24?: string;
  };
  volume_usd?: {
    m5?: string;
    m15?: string;
    m30?: string;
    h1?: string;
    h6?: string;
    h24?: string;
  };
  transactions?: {
    m5?: { buys: number; sells: number; buyers: number; sellers: number };
    h1?: { buys: number; sells: number; buyers: number; sellers: number };
    h24?: { buys: number; sells: number; buyers: number; sellers: number };
  };
}

export interface CgPoolItem {
  id: string;
  type: string;
  attributes: CgPoolAttributes;
  relationships?: {
    base_token?: { data?: { id: string } };
    quote_token?: { data?: { id: string } };
    dex?: { data?: { id: string } };
  };
}

export interface CgWalletTradeItem {
  id: string;
  type: string;
  attributes: {
    pool_address: string;
    pool_dex: string;
    block_number: number;
    block_timestamp: string;
    tx_hash: string;
    tx_from_address: string;
    kind: "buy" | "sell";
    from_token_address: string;
    to_token_address: string;
    from_token_amount: string;
    to_token_amount: string;
    price_from_in_usd: string | null;
    price_to_in_usd: string | null;
    volume_in_usd: string | null;
  };
}

export interface CgTokenInfoAttributes {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  image_url?: string;
  coingecko_coin_id?: string | null;
  gt_score?: number | null;
  gt_score_details?: Record<string, number>;
  mint_authority?: "yes" | "no" | "unknown";
  freeze_authority?: "yes" | "no" | "unknown";
  is_honeypot?: string;
  developer_holding_percentage?: string | number | null;
  holders?: {
    count?: number;
    distribution_percentage?: {
      top_10?: string;
      "11_20"?: string;
      "21_40"?: string;
      rest?: string;
    };
  };
}

export interface CgTopHolder {
  rank: number;
  address: string;
  label: string | null;
  amount: string;
  percentage: string;
  value: string | null;
}

export interface CgTopTrader {
  address: string;
  realized_pnl_usd: string | null;
  unrealized_pnl_usd: string | null;
  token_balance: string | null;
  average_buy_price_usd: string | null;
  average_sell_price_usd: string | null;
  total_buy_count: number;
  total_sell_count: number;
  total_buy_usd: string | null;
  total_sell_usd: string | null;
}

export interface LiveWsTradeEvent {
  type: "trade";
  poolAddress: string;
  blockNumber: number;
  timestampMs: number;
  side: "buy" | "sell";
  priceUsd: number;
  volumeUsd: number;
  tokenAmount: number;
  txHash: string;
  maker: string;
}

export interface LiveWsPoolStatsEvent {
  type: "pool_stats";
  poolAddress: string;
  timestampMs: number;
  m5: { buys: number; sells: number; buyVolUsd: number; sellVolUsd: number; buyers: number; sellers: number };
  h1: { buys: number; sells: number; buyVolUsd: number; sellVolUsd: number; buyers: number; sellers: number };
  h24: { buys: number; sells: number; buyVolUsd: number; sellVolUsd: number; buyers: number; sellers: number };
}
