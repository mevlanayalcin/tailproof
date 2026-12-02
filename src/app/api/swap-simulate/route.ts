import { NextRequest, NextResponse } from "next/server";
import { Connection, VersionedTransaction } from "@solana/web3.js";
import { z } from "zod";
import { getSolanaRpcUrl } from "@/lib/solana/rpc";
import { pushGlobalAudit } from "@/lib/coingecko/client";
import crypto from "node:crypto";

export const dynamic = "force-dynamic";

// Public high-balance Solana USDC account used strictly for read-only sigVerify:false RPC simulation when no wallet is connected
const READONLY_SIM_SIGNER = "4GQeEya6ZTwvXre4Br6ZfDyfe2WQMkcDz2QbkJZazVqS";

const SimReqSchema = z.object({
  quoteResponse: z.record(z.unknown()),
  userPublicKey: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/).optional(),
});

export async function POST(req: NextRequest) {
  try {
    const body = SimReqSchema.parse(await req.json());
    const signer = body.userPublicKey || READONLY_SIM_SIGNER;
    const isReadOnlySim = !body.userPublicKey;
    const jupBase = process.env.JUPITER_API_BASE?.trim() || "https://lite-api.jup.ag/swap/v1";

    const t0 = Date.now();
    const swapRes = await fetch(`${jupBase}/swap`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        quoteResponse: body.quoteResponse,
        userPublicKey: signer,
        wrapAndUnwrapSol: true,
        dynamicComputeUnitLimit: true,
        prioritizationFeeLamports: "auto",
      }),
      signal: AbortSignal.timeout(12_000),
    });

    pushGlobalAudit({
      id: crypto.randomUUID().slice(0, 8),
      provider: "jupiter",
      endpoint: "/swap/v1/swap",
      params: `signer=${signer.slice(0, 8)}… (${isReadOnlySim ? "sim" : "wallet"})`,
      status: swapRes.status,
      latencyMs: Date.now() - t0,
      cacheHit: false,
      timestamp: new Date().toISOString(),
      docsUrl: "https://dev.jup.ag/docs/swap-api/build-swap-transaction",
    });

    if (!swapRes.ok) {
      const txt = await swapRes.text().catch(() => "");
      return NextResponse.json({ error: `Jupiter /swap HTTP ${swapRes.status}: ${txt.slice(0, 180)}` }, { status: 400 });
    }

    const swapJson = (await swapRes.json()) as {
      swapTransaction?: string;
      lastValidBlockHeight?: number;
      prioritizationFeeLamports?: number;
      computeUnitLimit?: number;
    };

    if (!swapJson.swapTransaction) {
      return NextResponse.json({ error: "Jupiter did not return a serialized swapTransaction." }, { status: 400 });
    }

    // Run real Solana Mainnet RPC simulateTransaction (sigVerify: false, replaceRecentBlockhash: true)
    const t1 = Date.now();
    const conn = new Connection(getSolanaRpcUrl(), "confirmed");
    const vtx = VersionedTransaction.deserialize(Buffer.from(swapJson.swapTransaction, "base64"));
    const sim = await conn.simulateTransaction(vtx, {
      sigVerify: false,
      replaceRecentBlockhash: true,
    });

    pushGlobalAudit({
      id: crypto.randomUUID().slice(0, 8),
      provider: "solana-rpc",
      endpoint: "rpc:simulateTransaction",
      params: `cu=${sim.value.unitsConsumed ?? 0} err=${sim.value.err ? "YES" : "NONE"}`,
      status: 200,
      latencyMs: Date.now() - t1,
      cacheHit: false,
      timestamp: new Date().toISOString(),
      docsUrl: "https://solana.com/docs/rpc/http/simulatetransaction",
    });

    return NextResponse.json({
      ok: true,
      mode: isReadOnlySim ? "READONLY_MAINNET_SIMULATION" : "WALLET_EXECUTABLE_TX",
      signer,
      unitsConsumed: sim.value.unitsConsumed ?? null,
      computeUnitLimit: swapJson.computeUnitLimit ?? null,
      prioritizationFeeLamports: swapJson.prioritizationFeeLamports ?? null,
      lastValidBlockHeight: swapJson.lastValidBlockHeight ?? null,
      simulationError: sim.value.err ? JSON.stringify(sim.value.err) : null,
      logs: (sim.value.logs ?? []).slice(0, 18),
      swapTransactionBase64: isReadOnlySim ? null : swapJson.swapTransaction,
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Mainnet swap simulation failed" },
      { status: 400 }
    );
  }
}
