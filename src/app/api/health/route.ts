import { NextResponse } from "next/server";
import { fetchSolPriceUsd } from "@/lib/coingecko/queries";
import { hasCoinGeckoKey } from "@/lib/coingecko/client";
import { fetchSolanaSlot } from "@/lib/solana/rpc";
import { getNyseSession } from "@/lib/quant/rwa-basis";

export const dynamic = "force-dynamic";

export async function GET() {
  const [slotRes, solRes] = await Promise.allSettled([
    fetchSolanaSlot(),
    fetchSolPriceUsd(),
  ]);

  const solanaSlot = slotRes.status === "fulfilled" ? slotRes.value : null;
  const solPriceUsd = solRes.status === "fulfilled" ? solRes.value : null;
  const coingeckoConnected = typeof solPriceUsd === "number" && solPriceUsd > 0;
  const ok = coingeckoConnected && solanaSlot !== null;

  return NextResponse.json(
    {
      ok,
      coingeckoKeyConfigured: hasCoinGeckoKey(),
      coingeckoConnected,
      // Global quota counters & visitor request audit logs intentionally omitted from public health
      coingeckoUsage: null,
      solanaSlot,
      solPriceUsd,
      nyseSession: getNyseSession(),
    },
    { status: ok ? 200 : 503 }
  );
}
