import { NextResponse } from "next/server";
import { fetchKeyUsage, fetchSolPriceUsd } from "@/lib/coingecko/queries";
import { getRecentGlobalAudit, hasCoinGeckoKey } from "@/lib/coingecko/client";
import { fetchSolanaSlot } from "@/lib/solana/rpc";
import { getNyseSession } from "@/lib/quant/rwa-basis";

export const dynamic = "force-dynamic";

export async function GET() {
  const [keyRes, slotRes, solRes] = await Promise.allSettled([
    fetchKeyUsage(),
    fetchSolanaSlot(),
    fetchSolPriceUsd(),
  ]);

  return NextResponse.json({
    ok: true,
    coingeckoKeyConfigured: hasCoinGeckoKey(),
    coingeckoUsage: keyRes.status === "fulfilled" ? keyRes.value : null,
    solanaSlot: slotRes.status === "fulfilled" ? slotRes.value : null,
    solPriceUsd: solRes.status === "fulfilled" ? solRes.value : null,
    nyseSession: getNyseSession(),
    recentAudit: getRecentGlobalAudit(40),
  });
}
