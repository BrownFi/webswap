/**
 * Pure amount math for V4 transactions: slippage bounds, the pro-rata removal
 * preview and the price impact shown on the swap screen. No RPC, no rounding
 * surprises — every bound rounds in the direction that protects the user.
 */

const BPS = 10_000n

function checkBps(slippageBps: number): bigint {
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10_000) {
    throw new Error(`V4: slippage must be 0..10000 bps, got ${slippageBps}`)
  }
  return BigInt(slippageBps)
}

/** Lowest amount still accepted: floor(amount × (1 − slippage)). For amountOutMinimum, minShares, minBase, minQuote. */
export function minAfterSlippage(amount: bigint, slippageBps: number): bigint {
  return (amount * (BPS - checkBps(slippageBps))) / BPS
}

/** Highest amount still accepted: ceil(amount × (1 + slippage)). For amountInMaximum. */
export function maxAfterSlippage(amount: bigint, slippageBps: number): bigint {
  const numerator = amount * (BPS + checkBps(slippageBps))
  return (numerator + BPS - 1n) / BPS
}

/**
 * What Core.removeLiquidity pays for `shares` (BFV4Core._remove): a plain
 * pro-rata cut of the reserves, rounded down. No oracle price is involved.
 */
export function v4RemovePreview(
  pool: { reserveBase: bigint; reserveQuote: bigint; lpSupply: bigint },
  shares: bigint,
): { base: bigint; quote: bigint } {
  if (pool.lpSupply === 0n || shares <= 0n) return { base: 0n, quote: 0n }
  return {
    base: (shares * pool.reserveBase) / pool.lpSupply,
    quote: (shares * pool.reserveQuote) / pool.lpSupply,
  }
}

/** `percent` (0..100, whole numbers) of an LP balance; 100 returns the balance exactly. */
export function v4SharesForPercent(balance: bigint, percent: number): bigint {
  if (!Number.isFinite(percent) || percent <= 0) return 0n
  if (percent >= 100) return balance
  return (balance * BigInt(Math.floor(percent * 100))) / 10_000n
}

const toUnits = (raw: bigint, decimals: number): number => Number(raw) / 10 ** decimals

/**
 * How much worse than the oracle price a swap executes, as a fraction (0.003 = 0.3 %).
 * It includes the pool fee and spread, because V4 quotes already contain both.
 * `referencePrice` is quote tokens per 1 base token. Undefined when it cannot be computed.
 */
export function v4PriceImpact(args: {
  baseIn: boolean
  amountIn: bigint
  amountOut: bigint
  baseDecimals: number
  quoteDecimals: number
  referencePrice: number | undefined
}): number | undefined {
  const { baseIn, amountIn, amountOut, baseDecimals, quoteDecimals, referencePrice } = args
  if (!referencePrice || !(referencePrice > 0) || amountIn <= 0n || amountOut <= 0n) return undefined
  const base = toUnits(baseIn ? amountIn : amountOut, baseDecimals)
  const quote = toUnits(baseIn ? amountOut : amountIn, quoteDecimals)
  if (!(base > 0) || !(quote > 0)) return undefined
  const executionPrice = quote / base
  // Selling base: a lower price is worse. Buying base: a higher price is worse.
  return baseIn ? 1 - executionPrice / referencePrice : executionPrice / referencePrice - 1
}

/** A rate parameter of BFV4Types.Params (scaled by RATE = 1e8) as a percentage number. */
export const v4RateToPercent = (rate: number | bigint): number => Number(rate) / 1e6
