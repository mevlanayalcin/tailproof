import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";

export const dynamic = "force-dynamic";

const DATA_FILE = path.join(process.cwd(), "data", "paper-trades.json");

export interface PaperTradeRecord {
  id: string;
  timestamp: string;
  mint: string;
  symbol: string;
  assetClass: "SPL" | "RWA_XSTOCK";
  side: "BUY" | "SELL";
  orderUsd: number;
  coingeckoRefPriceUsd: number;
  jupiterExecPriceUsd: number;
  deviationBps: number;
  verdict: "ALLOW" | "CAUTION" | "BLOCK";
  riskScore: number;
  walletAddress: string | null;
  routeLabels: string[];
}

const CreateSchema = z.object({
  mint: z.string().min(32).max(48),
  symbol: z.string().min(1).max(20),
  assetClass: z.enum(["SPL", "RWA_XSTOCK"]),
  side: z.enum(["BUY", "SELL"]).default("BUY"),
  orderUsd: z.number().min(10).max(1_000_000),
  coingeckoRefPriceUsd: z.number().positive(),
  jupiterExecPriceUsd: z.number().positive(),
  deviationBps: z.number(),
  verdict: z.enum(["ALLOW", "CAUTION", "BLOCK"]),
  riskScore: z.number().min(0).max(100),
  walletAddress: z.string().nullable().optional(),
  routeLabels: z.array(z.string()).default([]),
});

function readRecords(): PaperTradeRecord[] {
  try {
    if (!fs.existsSync(DATA_FILE)) return [];
    return JSON.parse(fs.readFileSync(DATA_FILE, "utf8")) as PaperTradeRecord[];
  } catch {
    return [];
  }
}

function writeRecords(records: PaperTradeRecord[]) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  fs.writeFileSync(DATA_FILE, JSON.stringify(records.slice(0, 100), null, 2));
}

export async function GET() {
  return NextResponse.json({ trades: readRecords() });
}

export async function POST(req: NextRequest) {
  try {
    const body = CreateSchema.parse(await req.json());
    const rec: PaperTradeRecord = {
      id: crypto.randomUUID().slice(0, 10),
      timestamp: new Date().toISOString(),
      ...body,
      walletAddress: body.walletAddress ?? null,
    };
    const existing = readRecords();
    existing.unshift(rec);
    writeRecords(existing);
    return NextResponse.json({ trade: rec, trades: existing.slice(0, 50) }, { status: 201 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid paper trade payload" },
      { status: 400 }
    );
  }
}
