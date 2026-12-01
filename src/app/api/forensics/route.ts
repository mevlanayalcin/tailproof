import { NextRequest, NextResponse } from "next/server";
import type { ApiAuditEntry } from "@/lib/coingecko/types";
import {
  fetchMultiTokens,
  fetchPoolOhlcv,
  fetchSolPriceUsd,
  fetchWalletPnl,
  fetchWalletTrades,
} from "@/lib/coingecko/queries";
import { fetchTxExecutionMeta } from "@/lib/solana/rpc";
import {
  auditSingleFill,
  summarizeWalletForensics,
  type CandlePoint,
  type RawWalletFill,
} from "@/lib/quant/execution";
import { WALLET_PRESETS } from "@/lib/solana/presets";

export const dynamic = "force-dynamic";

const SOLANA_ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export async function GET(req: NextRequest) {
  const wallet = req.nextUrl.searchParams.get("wallet")?.trim() || WALLET_PRESETS[0].address;
  if (!SOLANA_ADDR_RE.test(wallet)) {
    return NextResponse.json({ error: "Invalid Solana base58 wallet address." }, { status: 400 });
  }

  const audit: ApiAuditEntry[] = [];
  try {
    const [tradesRaw, pnl, solPriceUsd] = await Promise.all([
      fetchWalletTrades(wallet, 30, audit),
      fetchWalletPnl(wallet, audit).catch(() => null),
      fetchSolPriceUsd(audit),
    ]);

    // Resolve token symbols via one batch multi-token call
    const mintSet = new Set<string>();
    for (const tr of tradesRaw) {
      mintSet.add(tr.attributes.from_token_address);
      mintSet.add(tr.attributes.to_token_address);
    }
    const multi = await fetchMultiTokens(Array.from(mintSet), audit).catch(() => ({
      tokens: [],
      poolsById: new Map(),
    }));
    const symMap = new Map<string, string>();
    symMap.set("So11111111111111111111111111111111111111112", "SOL");
    symMap.set("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "USDC");
    symMap.set("Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", "USDT");
    for (const t of multi.tokens) {
      symMap.set(t.address, t.symbol);
    }

    // Group trades by poolAddress (top 6 most-traded pools) to fetch historical 1m/15m OHLCV around exact fill times
    const poolGroups = new Map<string, { maxTs: number; count: number }>();
    for (const tr of tradesRaw) {
      const pa = tr.attributes.pool_address;
      const ts = Math.floor(new Date(tr.attributes.block_timestamp).getTime() / 1000);
      const cur = poolGroups.get(pa) ?? { maxTs: ts, count: 0 };
      cur.maxTs = Math.max(cur.maxTs, ts);
      cur.count += 1;
      poolGroups.set(pa, cur);
    }

    const topPools = Array.from(poolGroups.entries())
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 6);

    const candleMap = new Map<string, CandlePoint[]>();
    await Promise.all(
      topPools.map(async ([poolAddress, meta]) => {
        // Fetch 1-minute candles covering up to +180s after most recent fill so next-candle reversion works
        const candles = await fetchPoolOhlcv({
          poolAddress,
          timeframe: "minute",
          aggregate: 1,
          limit: 120,
          beforeTimestamp: meta.maxTs + 180,
          audit,
        }).catch(() => []);
        if (candles.length > 0) {
          candleMap.set(poolAddress, candles);
        }
      })
    );

    // Enrich top 5 largest-volume fills with live Solana RPC getTransaction priority fee + compute units
    const sortedByVol = [...tradesRaw]
      .sort((a, b) => Number(b.attributes.volume_in_usd ?? 0) - Number(a.attributes.volume_in_usd ?? 0))
      .slice(0, 5);
    const txMetaMap = new Map<string, { feeLamports: number; computeUnits: number | null }>();
    await Promise.all(
      sortedByVol.map(async (tr) => {
        const meta = await fetchTxExecutionMeta(tr.attributes.tx_hash, audit);
        if (meta) txMetaMap.set(tr.attributes.tx_hash, meta);
      })
    );

    const auditedFills = tradesRaw.map((tr) => {
      const a = tr.attributes;
      const side = a.kind === "buy" ? "buy" : "sell";
      const baseAddr = side === "buy" ? a.to_token_address : a.from_token_address;
      const quoteAddr = side === "buy" ? a.from_token_address : a.to_token_address;
      const fillPriceUsd =
        side === "buy" ? Number(a.price_to_in_usd ?? 0) : Number(a.price_from_in_usd ?? 0);
      const baseAmount = side === "buy" ? Number(a.to_token_amount ?? 0) : Number(a.from_token_amount ?? 0);
      const quoteAmount = side === "buy" ? Number(a.from_token_amount ?? 0) : Number(a.to_token_amount ?? 0);

      const rawFill: RawWalletFill = {
        id: tr.id,
        txHash: a.tx_hash,
        blockNumber: a.block_number,
        timestampIso: a.block_timestamp,
        timestampSec: Math.floor(new Date(a.block_timestamp).getTime() / 1000),
        poolAddress: a.pool_address,
        poolDex: a.pool_dex,
        side,
        baseTokenAddress: baseAddr,
        quoteTokenAddress: quoteAddr,
        baseSymbol: symMap.get(baseAddr) ?? baseAddr.slice(0, 5),
        quoteSymbol: symMap.get(quoteAddr) ?? quoteAddr.slice(0, 5),
        fillPriceUsd,
        volumeUsd: Number(a.volume_in_usd ?? 0) || 0,
        baseAmount,
        quoteAmount,
      };

      const rpcMeta = txMetaMap.get(a.tx_hash);
      return auditSingleFill({
        fill: rawFill,
        candles: candleMap.get(a.pool_address) ?? [],
        solPriceUsd,
        solanaFeeLamports: rpcMeta?.feeLamports ?? null,
        computeUnits: rpcMeta?.computeUnits ?? null,
      });
    });

    const summary = summarizeWalletForensics(wallet, auditedFills);

    // Pick top benchmarked pool to return candles for interactive chart replay
    const chartPool =
      summary.worstFills[0]?.poolAddress ?? topPools[0]?.[0] ?? null;
    const chartCandles = chartPool ? candleMap.get(chartPool) ?? [] : [];

    return NextResponse.json({
      wallet,
      solPriceUsd,
      pnl,
      summary,
      fills: auditedFills,
      chartPool,
      chartCandles,
      presets: WALLET_PRESETS,
      auditTrail: audit,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to audit wallet execution", auditTrail: audit },
      { status: 500 }
    );
  }
}
