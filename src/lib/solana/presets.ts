export interface WalletPreset {
  label: string;
  address: string;
  tag: string;
}

export interface TokenPreset {
  symbol: string;
  name: string;
  mint: string;
  assetClass: "SPL" | "RWA_XSTOCK";
  decimals: number;
}

export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const SOL_MINT = "So11111111111111111111111111111111111111112";

export const WALLET_PRESETS: WalletPreset[] = [
  {
    label: "Pro Solana MM / Arb Desk",
    address: "4GQeEya6ZTwvXre4Br6ZfDyfe2WQMkcDz2QbkJZazVqS",
    tag: "High-frequency Orca/Meteora/Raydium",
  },
  {
    label: "Active Pump/Raydium Trader",
    address: "8Bmji3Ze7wrkwGPqo6fMRyMmAweQVATRKvCPzvuL7H18",
    tag: "Live multi-pool swaps",
  },
  {
    label: "Solana Spot Execution Desk",
    address: "5wwih1wqY4fYZaPaNHwDCxVKTY3SHHN1MWFWhoqnD7iv",
    tag: "Recent USDC/SPL fills",
  },
];

export const TOKEN_PRESETS: TokenPreset[] = [
  {
    symbol: "TSLAx",
    name: "Tesla xStock (Solana RWA)",
    mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
    assetClass: "RWA_XSTOCK",
    decimals: 8,
  },
  {
    symbol: "NVDAx",
    name: "NVIDIA xStock (Solana RWA)",
    mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    assetClass: "RWA_XSTOCK",
    decimals: 8,
  },
  {
    symbol: "TRUMP",
    name: "OFFICIAL TRUMP",
    mint: "6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN",
    assetClass: "SPL",
    decimals: 6,
  },
  {
    symbol: "JUP",
    name: "Jupiter",
    mint: "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN",
    assetClass: "SPL",
    decimals: 6,
  },
  {
    symbol: "BONK",
    name: "Bonk",
    mint: "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263",
    assetClass: "SPL",
    decimals: 5,
  },
];
