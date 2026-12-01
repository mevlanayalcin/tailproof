import WebSocket from "ws";
import type { LiveWsPoolStatsEvent, LiveWsTradeEvent } from "./types";

type StreamEvent = LiveWsTradeEvent | LiveWsPoolStatsEvent | { type: "status"; connected: boolean; pools: string[]; message: string };
type Listener = (ev: StreamEvent) => void;

class CoinGeckoWsRelay {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private watchedPools = new Set<string>();
  private tradeBuffer: LiveWsTradeEvent[] = [];
  private poolStatsMap = new Map<string, LiveWsPoolStatsEvent>();
  private connected = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private confirmedChannels = new Set<string>();

  public subscribe(pools: string[], listener: Listener): () => void {
    this.listeners.add(listener);
    let added = false;
    for (const p of pools.slice(0, 6)) {
      if (p && !this.watchedPools.has(p)) {
        this.watchedPools.add(p);
        added = true;
      }
    }
    // Keep watched pool set bounded
    while (this.watchedPools.size > 10) {
      const first = this.watchedPools.values().next().value;
      if (first) this.watchedPools.delete(first);
    }

    listener({
      type: "status",
      connected: this.connected,
      pools: Array.from(this.watchedPools),
      message: this.connected ? "Connected to wss://stream.coingecko.com/v1" : "Connecting to CoinGecko Analyst WebSocket…",
    });

    // Replay recent buffered trades & latest stats immediately so UI populates instantaneously
    for (const st of this.poolStatsMap.values()) {
      if (pools.includes(st.poolAddress)) listener(st);
    }
    for (const tr of this.tradeBuffer.slice(0, 20).reverse()) {
      if (pools.includes(tr.poolAddress)) listener(tr);
    }

    this.ensureConnected();
    if (added && this.connected) {
      this.pushSetPools();
    }

    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.ws) {
        // Keep alive briefly or close cleanly when idle
        setTimeout(() => {
          if (this.listeners.size === 0 && this.ws) {
            this.ws.close();
            this.ws = null;
            this.connected = false;
          }
        }, 30_000);
      }
    };
  }

  private broadcast(ev: StreamEvent) {
    for (const l of this.listeners) {
      try {
        l(ev);
      } catch {
        // Ignore closed stream listener
      }
    }
  }

  private ensureConnected() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const key = process.env.COINGECKO_API_KEY?.trim();
    if (!key) {
      this.broadcast({ type: "status", connected: false, pools: [], message: "COINGECKO_API_KEY not configured" });
      return;
    }

    const url = `wss://stream.coingecko.com/v1?x_cg_pro_api_key=${encodeURIComponent(key)}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    this.confirmedChannels.clear();

    ws.on("open", () => {
      this.connected = true;
      ws.send(JSON.stringify({ command: "subscribe", identifier: JSON.stringify({ channel: "OnchainTrade" }) }));
      ws.send(JSON.stringify({ command: "subscribe", identifier: JSON.stringify({ channel: "OnchainPoolStats" }) }));
      this.broadcast({
        type: "status",
        connected: true,
        pools: Array.from(this.watchedPools),
        message: "Live CoinGecko Analyst WebSocket active (OnchainTrade + OnchainPoolStats)",
      });
    });

    ws.on("message", (buf) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(buf.toString());
      } catch {
        return;
      }
      if (msg.type === "ping") return;

      if (msg.type === "confirm_subscription" && typeof msg.identifier === "string") {
        this.confirmedChannels.add(msg.identifier);
        this.pushSetPools(msg.identifier);
        return;
      }

      if (msg.c === "G2" && typeof msg.pa === "string") {
        const ev: LiveWsTradeEvent = {
          type: "trade",
          poolAddress: msg.pa,
          blockNumber: Number(msg.bn ?? 0),
          timestampMs: Number(msg.t ?? Date.now()),
          side: msg.ty === "b" ? "buy" : "sell",
          priceUsd: Number(msg.pu ?? 0),
          volumeUsd: Number(msg.vo ?? 0),
          tokenAmount: Number(msg.to ?? 0),
          txHash: String(msg.tx ?? ""),
          maker: String(msg.txf ?? ""),
        };
        this.tradeBuffer.unshift(ev);
        if (this.tradeBuffer.length > 80) this.tradeBuffer.length = 80;
        this.broadcast(ev);
        return;
      }

      if (msg.c === "G5" && typeof msg.pa === "string") {
        const parseBucket = (b: unknown) => {
          const obj = (b ?? {}) as Record<string, unknown>;
          return {
            buys: Number(obj.b ?? 0),
            sells: Number(obj.s ?? 0),
            buyVolUsd: Number(obj.bvo ?? 0),
            sellVolUsd: Number(obj.svo ?? 0),
            buyers: Number(obj.by ?? 0),
            sellers: Number(obj.sl ?? 0),
          };
        };
        const ev: LiveWsPoolStatsEvent = {
          type: "pool_stats",
          poolAddress: msg.pa,
          timestampMs: Date.now(),
          m5: parseBucket(msg.m5),
          h1: parseBucket(msg.h1),
          h24: parseBucket(msg.h24),
        };
        this.poolStatsMap.set(ev.poolAddress, ev);
        this.broadcast(ev);
      }
    });

    ws.on("close", () => {
      this.connected = false;
      this.ws = null;
      this.broadcast({ type: "status", connected: false, pools: Array.from(this.watchedPools), message: "WebSocket reconnecting…" });
      if (this.listeners.size > 0 && !this.reconnectTimer) {
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.ensureConnected();
        }, 3_000);
      }
    });

    ws.on("error", () => {
      // Handled by close reconnect
    });
  }

  private pushSetPools(specificIdentifier?: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const poolKeys = Array.from(this.watchedPools).map((p) => `solana:${p}`);
    if (poolKeys.length === 0) return;
    const targets = specificIdentifier ? [specificIdentifier] : Array.from(this.confirmedChannels);
    for (const id of targets) {
      this.ws.send(
        JSON.stringify({
          command: "message",
          identifier: id,
          data: JSON.stringify({
            "network_id:pool_addresses": poolKeys,
            action: "set_pools",
          }),
        })
      );
    }
  }
}

const g = globalThis as unknown as { __tailproofWsRelay?: CoinGeckoWsRelay };
export const wsRelay = (g.__tailproofWsRelay ??= new CoinGeckoWsRelay());
