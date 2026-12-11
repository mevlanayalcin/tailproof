# TailProof — Solana Execution Forensics, Survivorship-Adjusted Backtester & xStocks Basis Terminal

**Live Production App:** https://tailproof.94-237-97-125.sslip.io  
**Demo Video (2m 48s):** https://www.loom.com/share/1af62efb7dee4616b020ad50806c2a84  
**Track:** Long Tail Hackathon — Trading & Financial Markets (Solana × CoinGecko API)  
**Data Attribution:** Data by [CoinGecko API](https://www.coingecko.com/en/api)

TailProof is a Solana execution audit and quantitative risk terminal built from scratch for the CoinGecko × Superteam Long Tail Hackathon (Dec 1–15, 2026). Financial calculations are implemented in deterministic TypeScript modules backed by live CoinGecko Analyst REST/WebSocket data, Solana Mainnet RPC transaction metadata & simulation, and Jupiter Swap v1 route quotes, traceable down to API calls via the built-in **API Audit Ledger**.

---

## Core Desks & Screenshots

### 1. Execution Forensics (Wallet Slippage, 1m Reversion Heuristic & Priority Fees)
Audits any Solana mainnet wallet (via connected Wallet Standard wallet, pasted base58 address, or live mainnet presets) by matching historical DEX fills against CoinGecko's fill-time 1-minute historical pool OHLCV candle and next-minute close. Decomposes execution slippage across Raydium, Raydium CLMM, Orca, Meteora, and PumpSwap, flags adverse fill-then-reversion patterns via a **1-minute candle MEV heuristic** (indicative adverse-selection signal, not proof of sandwich execution), and enriches top fills with live Solana Mainnet RPC `getTransaction` priority fees and compute units.

![Execution Forensics](docs/screenshots/01-execution-forensics.png)

### 2. Survivorship-Adjusted Observed-Cohort Backtest Lab
Most retail Solana backtesters test only tokens that survived until today. TailProof queries two live discoverable Solana cohorts from CoinGecko's pool `megafilter`—active pools (`good_gt_score`) and currently discoverable decayed pools (`-90%` to `-100%` drawdowns)—and replays the exact same strategy across **Survivors Only** vs. **Observed Cohort (Incl. Decayed Pools)** using multiplicative constant-product AMM price impact calibrated from pool reserves (`reserve_in_usd`), DEX fees, and Solana priority fees. Outputs exact **Observed Survivorship Sensitivity (pp & USD)**, Max Drawdown, Sharpe, Sortino, Calmar, Profit Factor, and historical `VaR(95%)` / `CVaR(95%)`. *(Note: comparing discoverable active and decayed cohorts demonstrates survivorship sensitivity on observed pools; it does not reconstruct delisted historical pools unavailable in point-in-time archives.)*

![Survivorship-Adjusted Observed-Cohort Backtest Lab](docs/screenshots/02-backtest-lab.png)

### 3. xStocks / RWA Basis Monitor, Indicative Cross-DEX Scanner, Live WebSocket Tape & CLMM LP Planner
Tracks Solana's tokenized equities and RWAs (`xstocks-ecosystem`) against CoinGecko global composite pricing in real time alongside an automatic EST/EDT **NYSE market-hours clock** (`REGULAR`, `PRE_MARKET`, `AFTER_HOURS`, `WEEKEND`). Includes a **Cross-DEX Indicative Dislocation Scanner** (`INDICATIVE_SPREAD` — comparing venue pool quotes net of default fee assumptions; indicative until both legs are quoted at a concrete order size and timestamp), a server-side **CoinGecko Analyst WebSocket (`wss://stream.coingecko.com/v1`)** SSE relay (`OnchainTrade G2` & `OnchainPoolStats G5`), an interactive V2/CLMM **Impermanent Loss vs. Fee APR Breakeven Planner** with out-of-range tick accrual guards, and a **10,000-Path Block Bootstrap Monte Carlo 24h VaR/CVaR + Almgren-Chriss Optimal TWAP Slicer** (`/api/quant-risk`).

![xStocks Basis, Live WebSocket Tape and LP Planner](docs/screenshots/03-xstocks-websocket-desk.png)
![Monte Carlo VaR/CVaR & Optimal TWAP Slicer](docs/screenshots/05-monte-carlo-twap-quant.png)
![Cross-DEX Dislocation Scanner](docs/screenshots/06-cross-dex-arb.png)

### 4. Pre-Trade Risk Guard, Jupiter Quote Comparison, Mainnet RPC Simulation & Solana Blinks
Compares live **Jupiter Swap v1** executable routes (`lite-api.jup.ag/swap/v1/quote`) against independent CoinGecko onchain reference pricing and constant-product AMM models (emitting an explicit `WARN` `"Reference comparison unavailable"` when CoinGecko reference or Jupiter quote is absent — never comparing a quote to itself). Applies **asset-class-aware security gates** using a **verified RWA mint allowlist** (populated from presets + live CoinGecko `xstocks-ecosystem` mints, never spoofable token names) and distinguishes LP-filtered vs. unfiltered holder concentration. Includes read-only Solana Mainnet RPC swap simulation (`/api/swap-simulate` with `sigVerify: false`, multi-RPC failover, and first-class `SIMULATION_FAILED` handling when `sim.value.err` is non-null), one-click onchain **Solana Memo risk attestation**, and a rate-limited **Solana Action / Blink v2.2** (`/actions.json` + `/api/actions/risk-check`).

![Pre-Trade Risk Guard](docs/screenshots/04-pretrade-guard.png)

---

## Quantitative Formulas & Verification

All financial math lives in deterministic TypeScript modules under `src/lib/quant/` and is verified by `tests/quant.test.ts`:

- **Signed Slippage (`execution.ts`):** Buy fills use `(fillPrice - mid) / mid * 10,000`; sell fills use `(mid - fillPrice) / mid * 10,000` where `mid = (open + close) / 2` of the fill-minute candle. Positive bps = execution cost; negative bps = price improvement.
- **Constant-Product Impact & Multiplicative Cost (`amm.ts`):** Calibrated from one-sided active depth $D = (R/2) \cdot c$, post-fee impact $p = \Delta x_{\text{eff}} / (D + \Delta x_{\text{eff}})$, exact total input-value loss $1 - (1 - f)(1 - p)$ (strictly bounded $< 10{,}000\text{ bps}$), and gross-order analytical inverse $x_{\text{gross}}(p) = \frac{D \cdot p}{(1 - p)(1 - f)}$ for executable depth at 50/100/250 bps.
- **Multiplicative Backtest Execution (`backtest.ts`):** Entry and exit DEX fees, pool-depth-scaled AMM impacts, and Solana priority fees compound multiplicatively without double-counting friction; stop-loss / liquidity-collapse (`-80%`) checks precede take-profit conservatively on the same bar.
- **CLMM Out-of-Range Guard (`amm.ts`):** Impermanent loss $2\sqrt{r}/(1+r) - 1$ scales with tick concentration; when the simulated price move exceeds the `±X%` CLMM range, fee accrual scales down proportionally to estimated time in-range and flags `OUT OF RANGE`.

---

## How CoinGecko API is Used

Every desk in TailProof runs strictly server-side against the CoinGecko Analyst API with a live API Audit Trail drawer showing endpoints, latencies, and cache status:
- `/onchain/networks/solana/wallets/{address}/trades` & `/pools/{pool}/ohlcv/minute` — Execution Forensics pairs live swaps against 1-minute historical midpoints to quantify slippage, venue fill quality, and 1-minute adverse-reversion patterns.
- `/onchain/pools/megafilter` & `/ohlcv/hour` — Powers Survivorship-Adjusted Observed-Cohort Backtesting and the **10,000-Path Block Bootstrap Monte Carlo 24h VaR/CVaR + Almgren-Chriss TWAP Slicer** (`/api/quant-risk`).
- `/rwas/issuers/xstocks-ecosystem`, `/rwas/{slug}/tickers`, `/coins/{id}/tickers`, & `/onchain/networks/solana/tokens/{mint}/pools` — Powers the CEX vs. Solana DEX xStocks/RWA Basis Matrix (`/api/rwa-venues`) and the **Indicative Cross-DEX Dislocation Scanner** (`/api/dex-arb`).
- **CoinGecko WebSocket (`wss://stream.coingecko.com/v1` `G2`/`G5`)** — Streams live Solana pool trade and order-flow tape over `/api/stream`.

## How Solana is Used

- **Live Solana Mainnet RPC Swap Simulation (`/api/swap-simulate`) & Priority Fee Forensics (`getTransaction`):** Simulates real Jupiter Swap v1 transactions on Mainnet via multi-RPC failover (`sigVerify: false`, returning exact Compute Units consumed, program logs, and explicit `SIMULATION_FAILED` status on RPC errors) and inspects real on-chain priority fees.
- **Jupiter Swap v1 Integration & Wallet Execution:** Compares live Jupiter executable quotes against independent CoinGecko reference prices, visualizes the `$1K → $250K` Slippage & Liquidity Wall Frontier Curve, and executes swaps via Solana Wallet Standard.
- **Solana Actions / Blinks v2.2 (`/actions.json`, `/api/actions/risk-check`):** Rate-limited Pre-Trade Risk Guard checks with strict Base58 mint validation and verified RWA mint allowlisting.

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

---

## Security, Boilerplate Disclosure & Attribution

- `COINGECKO_API_KEY` runs strictly server-side; public `/api/health` redacts API usage counters, and `/api/actions/risk-check` + `/api/swap-simulate` enforce per-IP rate limits.
- *Shared boilerplate disclosure:* Built as an independent Trading & Financial Markets entry for the Long Tail Hackathon; shares only lightweight Next.js/Tailwind/Wallet-Standard/secret-scan scaffolding with the author's other independent track repos.
- Market data, onchain pool analytics, wallet trade histories, RWA datasets, and real-time trade streams are **Data by CoinGecko API** ([coingecko.com/en/api](https://www.coingecko.com/en/api)). TailProof provides quantitative analytics and execution telemetry for informational purposes only and is not financial advice.

## License

MIT — Built from scratch during Long Tail: a CoinGecko API Hackathon on Solana (Dec 1–15, 2026).
