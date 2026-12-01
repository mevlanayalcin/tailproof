import { NextRequest, NextResponse } from "next/server";
import { Connection, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { fetchTokenSecurityBundle } from "@/lib/coingecko/queries";
import { fetchJupiterBuyQuote } from "@/lib/solana/jupiter";
import { evaluatePreTradeRisk } from "@/lib/quant/risk-gates";
import { getSolanaRpcUrl } from "@/lib/solana/rpc";
import { TOKEN_PRESETS } from "@/lib/solana/presets";

export const dynamic = "force-dynamic";

const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");

const ACTION_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding",
  "X-Action-Version": "2.2",
  "X-Blockchain-Ids": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
};

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: ACTION_HEADERS });
}

export async function GET(req: NextRequest) {
  const mint = req.nextUrl.searchParams.get("mint")?.trim() || TOKEN_PRESETS[0].mint;
  const orderUsd = Math.max(50, Math.min(500_000, Number(req.nextUrl.searchParams.get("orderUsd") ?? 2500) || 2500));

  try {
    const bundle = await fetchTokenSecurityBundle(mint);
    const decimals = bundle.info?.decimals ?? 6;
    const isRwa = /xstock/i.test(bundle.info?.name ?? "");
    const topPool = bundle.topPools[0];
    const poolReserveUsd = Number(topPool?.attributes?.reserve_in_usd ?? 0) || 0;
    const cgPrice = Number(topPool?.attributes?.base_token_price_usd ?? 0) || 0;

    const quote = await fetchJupiterBuyQuote({ outputMint: mint, outputDecimals: decimals, orderUsd });
    const verdict = evaluatePreTradeRisk({
      assetClass: isRwa ? "RWA_XSTOCK" : "SPL",
      symbol: bundle.info?.symbol ?? mint.slice(0, 6),
      orderUsd,
      poolReserveUsd,
      coingeckoPriceUsd: cgPrice > 0 ? cgPrice : quote?.impliedTokenPriceUsd ?? 0,
      jupiterImpliedPriceUsd: quote?.impliedTokenPriceUsd ?? null,
      jupiterPriceImpactPct: quote?.priceImpactPct ?? null,
      gtScore: bundle.info?.gt_score ?? null,
      mintAuthority: bundle.info?.mint_authority ?? "unknown",
      freezeAuthority: bundle.info?.freeze_authority ?? "unknown",
      top10ExLpPct: null,
      devHoldingPct: null,
      poolAgeHours: null,
    });

    const symbol = bundle.info?.symbol ?? mint.slice(0, 6);
    const devText =
      verdict.jupiterVsCoingeckoBps !== null
        ? `${verdict.jupiterVsCoingeckoBps >= 0 ? "+" : ""}${verdict.jupiterVsCoingeckoBps.toFixed(1)} bps vs CoinGecko`
        : "n/a";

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
              href: `/api/actions/risk-check?mint=${mint}&orderUsd=${orderUsd}&verdict=${verdict.verdict}&risk=${verdict.riskScore}`,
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
  try {
    const body = (await req.json()) as { account?: string };
    if (!body?.account) {
      return NextResponse.json({ message: "Missing signer account public key." }, { status: 400, headers: ACTION_HEADERS });
    }
    const payer = new PublicKey(body.account);
    const mint = req.nextUrl.searchParams.get("mint") || TOKEN_PRESETS[0].mint;
    const orderUsd = req.nextUrl.searchParams.get("orderUsd") || "2500";
    const verdict = req.nextUrl.searchParams.get("verdict") || "CHECKED";
    const risk = req.nextUrl.searchParams.get("risk") || "0";

    const memoText = `TailProof|mint=${mint}|usd=${orderUsd}|verdict=${verdict}|risk=${risk}|src=coingecko+jupiter|ts=${Math.floor(Date.now() / 1000)}`;

    const conn = new Connection(getSolanaRpcUrl(), "confirmed");
    const { blockhash } = await conn.getLatestBlockhash("confirmed");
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
        message: `Pre-trade attestation ready: ${memoText}`,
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
