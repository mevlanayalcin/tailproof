# TailProof — Solana Execution Forensics, Survivorship-Bias-Free Backtester & xStocks Basis Terminal

**Live Production App:** https://tailproof.213-182-213-210.sslip.io  
**Demo Video (2m 48s):** https://www.loom.com/share/1af62efb7dee4616b020ad50806c2a84  
**Track:** Long Tail Hackathon — Trading & Financial Markets (Solana × CoinGecko API)  
**Data Attribution:** Data by [CoinGecko API](https://www.coingecko.com/en/api)

TailProof is an institutional-grade Solana execution audit and quantitative risk terminal built from scratch for the CoinGecko × Superteam Long Tail Hackathon (Dec 1–15, 2026). Every number in the interface is mathematically verifiable, backed by live CoinGecko Analyst REST/WebSocket data, Solana Mainnet RPC transaction metadata, and Jupiter Swap v1 route quotes, and traceable down to exact API calls via the built-in **API Audit Ledger**.

---

## Core Desks & Screenshots

### 1. Execution Forensics (Wallet Slippage, MEV Reversion & Priority Fees)
Audits any Solana mainnet wallet (via connected Wallet Standard wallet, pasted base58 address, or live mainnet presets) by matching every historical DEX fill against CoinGecko's exact fill-time 1-minute historical pool OHLCV candle and next-minute close. Decomposes hidden execution tax across Raydium, Raydium CLMM, Orca, Meteora, and PumpSwap, flags probable MEV sandwich adverse selection, and enriches top fills with real Solana Mainnet RPC `getTransaction` priority fees and compute units.

![Execution Forensics](docs/screenshots/01-execution-forensics.png)

### 2. Survivorship-Bias-Free Backtest Lab
Every retail Solana backtester cheats by testing only tokens that survived until today. TailProof queries two live Solana cohorts from CoinGecko's pool `megafilter`—diverse active pools (`good_gt_score`) and real historically decayed/rugged pools (`-90%` to `-100%` drawdowns)—and replays the exact same strategy across **Survivors Only (Biased)** vs. **Full Universe (Unbiased)** using multiplicative constant-product AMM price impact calibrated from pool reserves (`reserve_in_usd`), DEX fees, and Solana priority fees. Outputs exact **Survivorship Bias Illusion (pp & USD)**, Max Drawdown, Sharpe, Sortino, Calmar, Profit Factor, and historical `VaR(95%)` / `CVaR(95%)`, with clickable per-pool OHLCV trade replay.

![Survivorship-Bias-Free Backtest Lab](docs/screenshots/02-backtest-lab.png)

### 3. xStocks / RWA Basis Monitor, Live Analyst WebSocket Tape & CLMM LP Planner
Tracks Solana's 800+ tokenized equities and RWAs (`xstocks-ecosystem`) against CoinGecko global composite pricing in real time alongside an automatic EST/EDT **NYSE market-hours clock** (`REGULAR`, `PRE_MARKET`, `AFTER_HOURS`, `WEEKEND`). Calculates exact basis spread (bps), executable depth before 100 bps impact, and optimal AMM arbitrage capacity before spread convergence. Includes a server-side **CoinGecko Analyst WebSocket (`wss://stream.coingecko.com/v1`)** SSE relay streaming sub-second Solana trades (`OnchainTrade G2`) and rolling 5m/1h/24h orderflow stats (`OnchainPoolStats G5`), plus an interactive V2/CLMM **Impermanent Loss vs. Fee APR Breakeven Planner** with out-of-range tick accrual guards.

![xStocks Basis, Live WebSocket Tape and LP Planner](docs/screenshots/03-xstocks-websocket-desk.png)

### 4. Pre-Trade Risk Guard, Jupiter Quote Comparison & Solana Blinks
Compares live **Jupiter Swap v1** executable routes (`lite-api.jup.ag/swap/v1/quote`) against CoinGecko onchain reference pricing and constant-product AMM models. Applies **asset-class-aware security gates**—enforcing strict mint/freeze authority and LP-excluded top-10 holder caps on standard SPL tokens while switching to issuer-aware rules and NYSE session checks on regulated Solana xStocks. Includes a persistent Paper Execution Blotter, one-click onchain **Solana Memo risk attestation**, and a spec-compliant **Solana Action / Blink** (`/actions.json` + `/api/actions/risk-check`).

![Pre-Trade Risk Guard](docs/screenshots/04-pretrade-guard.png)

---

## Quantitative Formulas & Verification

All financial math lives in pure, deterministic TypeScript modules under `src/lib/quant/` and is verified by `tests/quant.test.ts`:

- **Signed Slippage (`execution.ts`):** Buy fills use `(fillPrice - mid) / mid * 10,000`; sell fills use `(mid - fillPrice) / mid * 10,000` where `mid = (open + close) / 2` of the fill-minute candle. Positive bps = execution cost; negative bps = price improvement.
- **Constant-Product Impact (`amm.ts`):** Calibrated from one-sided active depth $D = (R/2) \cdot c$, exact impact $\Delta x_{\text{eff}} / (D + \Delta x_{\text{eff}})$ with analytical inverse $x(p) = D \cdot p / (1 - p)$ for executable depth at 50/100/250 bps.
- **Multiplicative Backtest Execution (`backtest.ts`):** Entry and exit DEX fees, pool-depth-scaled AMM impacts, and Solana priority fees compound multiplicatively without double-counting friction; stop-loss / liquidity-collapse (`-80%`) checks precede take-profit conservatively on the same bar.
- **CLMM Out-of-Range Guard (`amm.ts`):** Impermanent loss $2\sqrt{r}/(1+r) - 1$ scales with tick concentration; when the simulated price move exceeds the `±X%` CLMM range, fee accrual scales down proportionally to estimated time in-range and flags `OUT OF RANGE`.

---

## Local Setup & Verification

```bash
# 1. Clone and install dependencies
git clone https://github.com/mevlanayalcin/tailproof.git
cd tailproof
pnpm install

# 2. Configure environment (never commit .env.local)
cp .env.example .env.local
# Set COINGECKO_API_KEY=<your_coingecko_pro_or_analyst_key> in .env.local

# 3. Run secret guard, TypeScript check, and mathematical unit tests
pnpm verify:secrets
pnpm typecheck
pnpm test

# 4. Run locally (http://localhost:3100)
pnpm dev
```

Or build and run production mode:

```bash
pnpm build
pnpm start
```

---

## Attribution & Disclaimer

Market data, onchain pool analytics, wallet trade histories, RWA datasets, and real-time trade streams are **Data by CoinGecko API** ([coingecko.com/en/api](https://www.coingecko.com/en/api)). TailProof provides quantitative analytics and execution telemetry for informational purposes only and is not financial advice.

## Institutional Quantitative Risk Engine (v2 Upgrade)

- **10,000-Path Block Bootstrap Monte Carlo VaR/CVaR (`/api/quant-risk`):** Computes 24h 95%/99% Value-at-Risk, 95% Expected Shortfall (CVaR), annualized realized volatility, and interactive 24-bin return tail histogram from 168 live hourly CoinGecko candles (`/onchain/networks/solana/pools/{pool}/ohlcv/hour`).
- **Almgren-Chriss × Constant-Product AMM Optimal TWAP Slicer:** Reconciles 50/50 constant-product one-sided depth (`R/2`) with volatility timing risk and Solana priority fees across `1x` to `16x` schedules to compute optimal slice count and exact USD saved vs. a single market order.
- **14/14 Vitest unit tests** passing (`0` secrets, `0` E2E errors).

![Monte Carlo VaR/CVaR & Optimal TWAP Slicer](docs/screenshots/05-monte-carlo-twap-quant.png)
![Cross-DEX Dislocation & Arbitrage Scanner](docs/screenshots/06-cross-dex-arb.png)

## How CoinGecko API is Used

Every desk in TailProof runs strictly server-side against the CoinGecko Analyst API with a live API Audit Trail drawer showing endpoints, latencies, and cache status:
- `/onchain/networks/solana/wallets/{address}/trades` & `/pools/{pool}/ohlcv/minute` — Execution Forensics pairs 100 live swaps against 1-minute historical midpoints to quantify slippage, venue fill quality, and MEV sandwich patterns.
- `/onchain/pools/megafilter` & `/ohlcv/hour` — Powers Survivorship-Bias-Free Backtesting (contrasting active pools vs. decayed PumpSwap pools under AMM friction & liquidity-depth caps) and the **10,000-Path Block Bootstrap Monte Carlo 24h VaR/CVaR + Almgren-Chriss TWAP Slicer** (`/api/quant-risk`).
- `/rwas/issuers/xstocks-ecosystem`, `/rwas/{slug}/tickers`, `/coins/{id}/tickers`, & `/onchain/networks/solana/tokens/{mint}/pools` — Powers the 14-venue CEX vs. Solana DEX xStocks/RWA Arbitrage Matrix (`/api/rwa-venues`) and the **Live Cross-DEX Solana Venue Dislocation Scanner** (`/api/dex-arb`).
- **CoinGecko WebSocket (`wss://stream.coingecko.com/v1` `G2`/`G5`)** — Streams live Solana pool trade and order-flow tape over `/api/stream`.

## How Solana is Used

- **Live Solana Mainnet RPC Swap Simulation (`/api/swap-simulate`) & Priority Fee Forensics (`getTransaction`):** Simulates real Jupiter Swap v1 transactions on Mainnet (`read-only`, returning exact Compute Units consumed and program execution logs) and inspects real on-chain priority fees.
- **Jupiter Swap v1 Integration & Wallet Execution:** Compares live Jupiter executable quotes against CoinGecko reference prices, visualizes the `$1K → $250K` Slippage & Liquidity Wall Frontier Curve, and executes live swaps via Solana Wallet Standard.
- **Solana Actions / Blinks v2.2 (`/actions.json`, `/api/actions/risk-check`):** Exposes Pre-Trade Risk Guard checks as shareable Solana Blinks.

*Built from scratch during Long Tail: a CoinGecko API Hackathon on Solana (Dec 1–15, 2026). Data provided by [CoinGecko API](https://www.coingecko.com/en/api).*
