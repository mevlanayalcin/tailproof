import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { fetchPoolOhlcv } from "@/lib/coingecko/queries";
import { runMonteCarloAndTwap } from "@/lib/quant/monte-carlo";
import type { ApiAuditEntry } from "@/lib/coingecko/types";

export const dynamic = "force-dynamic";

const QuerySchema = z.object({
  poolAddress: z.string().min(32).max(50),
  orderUsd: z.coerce.number().positive().max(10_000_000).default(25_000),
  reserveUsd: z.coerce.number().positive().default(500_000),
});

export async function GET(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const parsed = QuerySchema.parse({
      poolAddress: sp.get("poolAddress"),
      orderUsd: sp.get("orderUsd") ?? 25_000,
      reserveUsd: sp.get("reserveUsd") ?? 500_000,
    });

    const audit: ApiAuditEntry[] = [];
    const candles = await fetchPoolOhlcv({
      poolAddress: parsed.poolAddress,
      timeframe: "hour",
      aggregate: 1,
      limit: 168,
      audit,
    });

    const report = runMonteCarloAndTwap({
      poolAddress: parsed.poolAddress,
      candles,
      orderUsd: parsed.orderUsd,
      reserveUsd: parsed.reserveUsd,
      paths: 10_000,
      horizonHours: 24,
    });

    return NextResponse.json({
      report,
      auditTrail: audit,
    });
  } catch (err) {
    if (err instanceof z.ZodError) {
      return NextResponse.json({ error: err.issues[0]?.message || "Invalid parameters" }, { status: 400 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Quant risk engine failed" },
      { status: 502 }
    );
  }
}
