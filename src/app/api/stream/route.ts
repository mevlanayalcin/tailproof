import { NextRequest } from "next/server";
import { wsRelay } from "@/lib/coingecko/ws-relay";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const poolsParam = req.nextUrl.searchParams.get("pools") ?? "";
  const pools = poolsParam
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s))
    .slice(0, 5);

  const targetPools =
    pools.length > 0 ? pools : ["3C5YE97HADPDxZehYq9Cis8AXr9aNyrUsczKzE1nDbW9"];

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream({
    start(controller) {
      unsubscribe = wsRelay.subscribe(targetPools, (ev) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
        } catch {
          // Stream closed
        }
      });

      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(`: keepalive ${Date.now()}\n\n`));
        } catch {
          if (heartbeat) clearInterval(heartbeat);
        }
      }, 15_000);
    },
    cancel() {
      if (unsubscribe) unsubscribe();
      if (heartbeat) clearInterval(heartbeat);
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
