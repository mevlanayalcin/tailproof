import { NextRequest, NextResponse } from "next/server";
import { PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { fetchTokenSecurityBundle, fetchXStocksCatalog } from "@/lib/coingecko/queries";
import { fetchJupiterBuyQuote } from "@/lib/solana/jupiter";
import { evaluatePreTradeRisk } from "@/lib/quant/risk-gates";
import { withSolanaMainnetConnection } from "@/lib/solana/rpc";
import { TOKEN_PRESETS } from "@/lib/solana/presets";

export const dynamic = "force-dynamic";

const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const SOLANA_ADDR_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const VERIFIED_STATIC_RWA_MINTS = new Set(
  TOKEN_PRESETS.filter((t) => t.assetClass === "RWA_XSTOCK").map((t) => t.mint)
);

const ACTION_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding",
  "X-Action-Version": "2.2",
  "X-Blockchain-Ids": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
};

const blinkRateHits = new Map<string, number[]>();
function checkBlinkRateLimit(req: NextRequest, maxPerMin = 30): boolean {
  const ip =
    req.headers.get("x-real-ip")?.trim() ||
    req.headers.get("x-forwarded-for")?.split(",").pop()?.trim() ||
    "local";
  const now = Date.now();
  if (blinkRateHits.size > 500) {
    for (const [k, v] of blinkRateHits) {
      if (!v.some((ts) => now - ts < 60_000)) blinkRateHits.delete(k);
    }
  }
  const recent = (blinkRateHits.get(ip) ?? []).filter((ts) => now - ts < 60_000);
  if (recent.length >= maxPerMin) return false;
  recent.push(now);
  blinkRateHits.set(ip, recent);
  return true;
}

async function computeServerRiskCheck(mint: string, orderUsd: number) {
  const [bundle, xstocks] = await Promise.all([
    fetchTokenSecurityBundle(mint),
    fetchXStocksCatalog().catch(() => null),
  ]);
  const verifiedRwaSet = new Set<string>(VERIFIED_STATIC_RWA_MINTS);
  if (xstocks) {
    for (const m of xstocks.solanaMintsByCoinId.values()) verifiedRwaSet.add(m);
  }
  const isRwa = verifiedRwaSet.has(mint);
  const decimals = bundle.info?.decimals ?? (isRwa ? 8 : 6);

  // Prefer top pool where requested mint positively matches base_token relationship
  const matchedPool =
    bundle.topPools.find((p) => (p.relationships?.base_token?.data?.id ?? "").endsWith(`_${mint}`)) ??
    bundle.topPools[0];
  const matchedBaseId = matchedPool?.relationships?.base_token?.data?.id ?? "";
  const isBaseMatch = Boolean(matchedPool && matchedBaseId && matchedBaseId.endsWith(`_${mint}`));
  const poolReserveUsd = Number(matchedPool?.attributes?.reserve_in_usd ?? 0) || 0;
  const cgPrice = isBaseMatch ? Number(matchedPool?.attributes?.base_token_price_usd ?? 0) || 0 : 0;
  const poolCreatedAt = matchedPool?.attributes?.pool_created_at;
  const poolAgeHours = poolCreatedAt
    ? Math.max(0, (Date.now() - new Date(poolCreatedAt).getTime()) / 3_600_000)
    : null;

  const poolAddrs = new Set(bundle.topPools.map((p) => p.attributes.address));
  const filteredHolders = bundle.topHolders.filter(
    (h) =>
      !poolAddrs.has(h.address) &&
      !(h.label && /pool|raydium|orca|meteora|vault|lp|authority/i.test(h.label))
  );
  const top10ExLpPct =
    filteredHolders.length > 0
      ? filteredHolders.slice(0, 10).reduce((s, h) => s + (Number(h.percentage) || 0), 0)
      : null;
  const devHoldingPct =
    bundle.info?.developer_holding_percentage !== undefined &&
    bundle.info?.developer_holding_percentage !== null
      ? Number(bundle.info.developer_holding_percentage)
      : null;

  const quote = await fetchJupiterBuyQuote({ outputMint: mint, outputDecimals: decimals, orderUsd });
  const verdict = evaluatePreTradeRisk({
    assetClass: isRwa ? "RWA_XSTOCK" : "SPL",
    symbol: bundle.info?.symbol ?? mint.slice(0, 6),
    orderUsd,
    poolReserveUsd,
    coingeckoPriceUsd: cgPrice,
    jupiterImpliedPriceUsd: quote?.impliedTokenPriceUsd ?? null,
    jupiterPriceImpactPct: quote?.priceImpactPct ?? null,
    gtScore: bundle.info?.gt_score ?? null,
    mintAuthority: bundle.info?.mint_authority ?? "unknown",
    freezeAuthority: bundle.info?.freeze_authority ?? "unknown",
    top10ExLpPct,
    devHoldingPct,
    poolAgeHours,
  });

  return { bundle, poolReserveUsd, verdict };
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: ACTION_HEADERS });
}

export async function GET(req: NextRequest) {
  if (!checkBlinkRateLimit(req, 30)) {
    return NextResponse.json(
      { message: "Rate limit exceeded (30 risk checks/min per IP)." },
      { status: 429, headers: ACTION_HEADERS }
    );
  }
  const mint = req.nextUrl.searchParams.get("mint")?.trim() || TOKEN_PRESETS[0].mint;
  if (!SOLANA_ADDR_RE.test(mint)) {
    return NextResponse.json(
      { message: "Invalid Solana base58 mint address." },
      { status: 400, headers: ACTION_HEADERS }
    );
  }
  const orderUsd = Math.max(50, Math.min(500_000, Number(req.nextUrl.searchParams.get("orderUsd") ?? 2500) || 2500));

  try {
    const { bundle, poolReserveUsd, verdict } = await computeServerRiskCheck(mint, orderUsd);
    const symbol = bundle.info?.symbol ?? mint.slice(0, 6);
    const devText =
      verdict.jupiterVsCoingeckoBps !== null
        ? `${verdict.jupiterVsCoingeckoBps >= 0 ? "+" : ""}${verdict.jupiterVsCoingeckoBps.toFixed(1)} bps vs CoinGecko`
        : "comparison unavailable";

    return NextResponse.json(
      {
        type: "action",
        icon: bundle.info?.image_url || "https://assets.coingecko.com/coins/images/4128/large/solana.png",
        title: `TailProof Risk Check: ${symbol} ($${orderUsd.toLocaleString()}) — ${verdict.verdict}`,
        description: `Risk Score ${verdict.riskScore}/100 | Pool Depth $${Math.round(poolReserveUsd).toLocaleString()} | Jupiter Quote ${devText} | AMM Impact ${verdict.ammImpactBps.toFixed(1)} bps. Data by CoinGecko API.`,
        label: `Attest ${verdict.verdict} Onchain (Memo)`,
        links: {
          actions: [
            {
              type: "transaction",
              label: `Record Onchain Pre-Trade Attestation (${verdict.verdict})`,
              href: `/api/actions/risk-check?mint=${mint}&orderUsd=${orderUsd}`,
            },
          ],
        },
      },
      { headers: ACTION_HEADERS }
    );
  } catch (err) {
    return NextResponse.json(
      { message: err instanceof Error ? err.message : "Failed to compute Blink risk check" },
      { status: 500, headers: ACTION_HEADERS }
    );
  }
}

export async function POST(req: NextRequest) {
  if (!checkBlinkRateLimit(req, 30)) {
    return NextResponse.json(
      { message: "Rate limit exceeded (30 risk checks/min per IP)." },
      { status: 429, headers: ACTION_HEADERS }
    );
  }
  try {
    const body = (await req.json()) as { account?: string };
    if (!body?.account) {
      return NextResponse.json({ message: "Missing signer account public key." }, { status: 400, headers: ACTION_HEADERS });
    }
    const payer = new PublicKey(body.account);
    const mint = req.nextUrl.searchParams.get("mint")?.trim() || TOKEN_PRESETS[0].mint;
    if (!SOLANA_ADDR_RE.test(mint)) {
      return NextResponse.json({ message: "Invalid Solana base58 mint address." }, { status: 400, headers: ACTION_HEADERS });
    }
    const orderUsd = Math.max(50, Math.min(500_000, Number(req.nextUrl.searchParams.get("orderUsd") ?? 2500) || 2500));

    // Always recompute verdict & risk score server-side; never trust caller-supplied verdict query params
    const { verdict } = await computeServerRiskCheck(mint, orderUsd);
    const memoText = `TailProof|mint=${mint}|usd=${orderUsd}|verdict=${verdict.verdict}|risk=${verdict.riskScore}|src=coingecko+jupiter|ts=${Math.floor(Date.now() / 1000)}`;

    const { blockhash } = await withSolanaMainnetConnection((conn) => conn.getLatestBlockhash("confirmed"));
    const tx = new Transaction({ feePayer: payer, recentBlockhash: blockhash }).add(
      new TransactionInstruction({
        keys: [{ pubkey: payer, isSigner: true, isWritable: false }],
        programId: MEMO_PROGRAM_ID,
        data: Buffer.from(memoText, "utf8"),
      })
    );

    const serialized = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
    return NextResponse.json(
      {
        type: "transaction",
        transaction: serialized,
        message: `Server-verified pre-trade attestation ready: ${memoText}`,
      },
      { headers: ACTION_HEADERS }
    );
  } catch (err) {
    return NextResponse.json(
      { message: err instanceof Error ? err.message : "Failed to construct attestation tx" },
      { status: 400, headers: ACTION_HEADERS }
    );
  }
}
