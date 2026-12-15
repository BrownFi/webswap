/**
 * Pure logic behind the V4 branch of the Add / Remove Liquidity pages: which pool a
 * URL names, the links those pages emit, how typed amounts map to the Lens / Core
 * arguments, and the state of the Supply button. No React, no RPC.
 */
import { Pair, Token, TokenAmount } from '@brownfi/sdk'
import { pickV4Pool } from 'hooks/useV4'
import { VERSION } from 'lib/sdk/constants/addresses'
import {
  V4_DEPOSIT_MODE,
  v4DepositGate,
  v4ErrorLabel,
  v4RemovePreview,
  v4SharesForPercent,
  type V4DepositAccess,
  type V4Pool,
} from 'lib/sdk/v4'
import { v4AddPath, v4RemovePath, type V4PoolRef } from './v4Links'

type PoolTokens = Pick<V4Pool, 'id' | 'base' | 'quote'>

const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase()

/** True when (a, b) are exactly the pool's two tokens, in either order. */
export const v4PoolHasTokens = (pool: Pick<V4Pool, 'base' | 'quote'>, a?: string, b?: string) =>
  (same(a, pool.base) && same(b, pool.quote)) || (same(a, pool.quote) && same(b, pool.base))

/**
 * The pool a liquidity URL points at.
 *
 * `?pool=<id>` names the pool exactly: a pair can have several pools (different
 * parameters, private or public), so a named pool is never replaced by another one
 * of the same pair — an unknown id, or one for another chain, resolves to nothing.
 * Without `pool` the pair in the path is looked up (pickV4Pool: of several pools, the
 * seeded one with the deepest base reserve).
 */
export function resolveV4Pool(
  pools: readonly V4Pool[] | undefined,
  args: { chainId: number | undefined; ref: V4PoolRef; tokenA?: string; tokenB?: string },
): V4Pool | undefined {
  if (!pools) return undefined
  const { ref, chainId } = args
  if (ref.poolId) {
    if (ref.chainId !== undefined && ref.chainId !== chainId) return undefined
    return pools.find((p) => same(p.id, ref.poolId))
  }
  return pickV4Pool(pools, args.tokenA, args.tokenB)
}

/** The order the page shows the pool's tokens in: the path's order when it names both, else base / quote. */
export function v4PoolSides(pool: Pick<V4Pool, 'base' | 'quote'>, tokenA?: string, tokenB?: string) {
  return same(tokenA, pool.quote) && same(tokenB, pool.base)
    ? { a: pool.quote, b: pool.base }
    : { a: pool.base, b: pool.quote }
}

/**
 * Link to the add / remove screen for tokens (a, b) on a V4 chain. `chain` is always
 * kept; `pool` is kept as long as both tokens still belong to that pool.
 */
export function v4LiquidityPath(
  kind: 'add' | 'remove',
  chainId: number,
  pool: PoolTokens | undefined,
  a?: string,
  b?: string,
): string {
  if (pool && a && b && v4PoolHasTokens(pool, a, b)) {
    return (kind === 'add' ? v4AddPath : v4RemovePath)(chainId, { id: pool.id, base: a, quote: b })
  }
  const tokens = [a, b].filter(Boolean).join('/')
  return `/${kind}${tokens ? `/${tokens}` : ''}?chain=${chainId}`
}

/**
 * Carry the current URL's other query parameters over to a link built here.
 * `chain` and `pool` are never carried: the built link alone decides those.
 */
export function v4KeepSearch(path: string, search: string): string {
  const kept = new URLSearchParams(search)
  kept.delete('chain')
  kept.delete('pool')
  const extra = kept.toString()
  return extra ? `${path}${path.includes('?') ? '&' : '?'}${extra}` : path
}

/**
 * Where the add screen goes when the user picks `picked` in one of the two token
 * panels — the same moves as the V2/V3 handlers (picking the other side's token
 * swaps the sides), with token addresses in the path and chain / pool kept.
 */
export function v4SelectTokenPath(args: {
  chainId: number
  pool: PoolTokens | undefined
  field: 'A' | 'B'
  picked: string
  a?: string
  b?: string
  /** Side A when it is still empty and the user picks side B (V2/V3 default to ETH; V4 to WETH). */
  fallbackA?: string
}): string {
  const { chainId, pool, field, picked, a, b } = args
  const [nextA, nextB] =
    field === 'A'
      ? same(picked, b)
        ? [picked, a]
        : [picked, b]
      : same(picked, a)
      ? b
        ? [b, picked]
        : [picked, undefined]
      : [a ?? args.fallbackA, picked]
  return v4LiquidityPath('add', chainId, pool, nextA, nextB)
}

/**
 * "Take whatever the other side needs": the Lens sizes a deposit at the oracle
 * price from two maxima, so leaving one side open returns the matching amount of
 * the other token for what the user typed (BFV4Curve.deposit caps it at uint128).
 */
export const V4_OPEN_SIDE = 2n ** 127n

/** Lens.previewAddLiquidity maxima for `raw` units typed on the side holding `typedToken`. */
export function v4AddMaxima(
  pool: Pick<V4Pool, 'base' | 'quote'>,
  typedToken: string | undefined,
  raw: bigint | undefined,
): { maxBase: bigint; maxQuote: bigint } | undefined {
  if (raw === undefined || raw <= 0n) return undefined
  if (same(typedToken, pool.base)) return { maxBase: raw, maxQuote: V4_OPEN_SIDE }
  if (same(typedToken, pool.quote)) return { maxBase: V4_OPEN_SIDE, maxQuote: raw }
  return undefined
}

/** The preview's base / quote amounts keyed by the page's A / B sides. */
export function v4AmountsBySide(
  pool: Pick<V4Pool, 'base' | 'quote'>,
  tokenA: string | undefined,
  amounts: { base: bigint; quote: bigint },
): { a: bigint; b: bigint } {
  return same(tokenA, pool.quote) ? { a: amounts.quote, b: amounts.base } : { a: amounts.base, b: amounts.quote }
}

export interface V4SupplyState {
  /** Text of the disabled Supply button; undefined when nothing is wrong. */
  error?: string
  /** The deposit gate's full explanation (private pool the user or the Router cannot deposit into). */
  notice?: string
  /** Still waiting for the pool list, the access check or the preview: disabled, no error. */
  pending: boolean
  isPrivate: boolean
}

/**
 * State of the Supply button on V4. Order: wallet → pool → deposit gate → amount →
 * preview → balances, so a wallet that may not deposit is told so before typing.
 * Removing liquidity never goes through this gate.
 */
export function v4SupplyState(args: {
  account: boolean
  poolsLoading: boolean
  pool: boolean
  access: V4DepositAccess | undefined
  /** The user typed a positive amount. */
  typed: boolean
  preview: { baseIn: bigint; quoteIn: bigint; shares: bigint } | undefined
  previewError?: unknown
  balances: { base: bigint | undefined; quote: bigint | undefined }
  symbols: { base: string; quote: string }
}): V4SupplyState {
  const { access, preview, balances } = args
  const isPrivate = access?.mode === V4_DEPOSIT_MODE.RESTRICTED
  const gate = v4DepositGate(access)
  const blocked = args.account && !!access && !gate.allowed && !!gate.blockedBy
  const short = (balance: bigint | undefined, need: bigint) => balance !== undefined && balance < need

  let error: string | undefined
  if (!args.account) error = 'Connect Wallet'
  else if (!args.pool) error = args.poolsLoading ? undefined : 'No V4 pool for this pair'
  else if (blocked) error = gate.blockedBy === 'router' ? 'Deposits not enabled yet' : 'Private pool — no access'
  else if (!args.typed) error = 'Enter an amount'
  else if (!preview) error = args.previewError ? v4ErrorLabel(args.previewError) ?? 'Preview unavailable' : undefined
  else if (preview.shares === 0n) error = 'Amount too small'
  else if (short(balances.base, preview.baseIn)) error = `Insufficient ${args.symbols.base} balance`
  else if (short(balances.quote, preview.quoteIn)) error = `Insufficient ${args.symbols.quote} balance`

  const pending = !error && (!args.pool || !gate.allowed || !preview)
  return { error, notice: blocked ? gate.message : undefined, pending, isPrivate }
}

export interface V4BurnAmounts {
  /** Shares to burn. */
  shares: bigint
  /** Share of the position being removed, as a fraction. */
  percent: { numerator: bigint; denominator: bigint }
  /** What Core.removeLiquidity pays for those shares (pro-rata, rounded down). */
  base: bigint
  quote: bigint
}

/**
 * Shares and payout for the remove screen's two inputs: a whole percentage of the
 * position (slider, 25/50/75/Max buttons) or an exact LP amount. An LP amount above
 * the balance removes nothing, as on V2/V3.
 */
export function v4BurnAmounts(
  pool: Pick<V4Pool, 'reserveBase' | 'reserveQuote' | 'lpSupply'>,
  balance: bigint | undefined,
  input: { percent: string } | { liquidity: bigint | undefined },
): V4BurnAmounts {
  let shares = 0n
  let percent = { numerator: 0n, denominator: 100n }
  if ('percent' in input) {
    const value = Math.min(100, Math.max(0, Math.floor(Number(input.percent) || 0)))
    percent = { numerator: BigInt(value), denominator: 100n }
    shares = balance === undefined ? 0n : v4SharesForPercent(balance, value)
  } else if (input.liquidity !== undefined && input.liquidity > 0n && balance !== undefined && input.liquidity <= balance) {
    shares = input.liquidity
    percent = { numerator: shares, denominator: balance }
  }
  return { shares, percent, ...v4RemovePreview(pool, shares) }
}

/** The pool's LP token (an 18-decimal ERC-20 clone per pool). */
export const v4LpToken = (chainId: number, pool: Pick<V4Pool, 'lpToken'>) =>
  new Token(chainId, pool.lpToken, 18, 'BF-V4', 'BrownFi V4')

/**
 * The pool as the `Pair` the V2/V3 components take (logos, "Your position" card, LP
 * input): its two reserves and its real LP token. It is display data only — a V4
 * pool prices at the oracle, so nothing may read a price off these reserves.
 */
export function v4DisplayPair(
  pool: Pick<V4Pool, 'base' | 'reserveBase' | 'reserveQuote' | 'lpToken'>,
  tokenA: Token,
  tokenB: Token,
): Pair {
  const [base, quote] = same(tokenA.address, pool.base) ? [tokenA, tokenB] : [tokenB, tokenA]
  const pair = new Pair(
    new TokenAmount(base, pool.reserveBase.toString()),
    new TokenAmount(quote, pool.reserveQuote.toString()),
    VERSION.V4,
  )
  ;(pair as { liquidityToken: Token }).liquidityToken = v4LpToken(base.chainId, pool)
  return pair
}

/** Oracle price of 1 `token` in the pool's other token, 6 significant digits; "-" while a price is missing. */
export function v4PriceText(
  pool: Pick<V4Pool, 'base' | 'quote'>,
  usd: { baseUsd: number | undefined; quoteUsd: number | undefined },
  token: string | undefined,
): string {
  const { baseUsd, quoteUsd } = usd
  if (!baseUsd || !quoteUsd || !v4PoolHasTokens(pool, token, same(token, pool.base) ? pool.quote : pool.base)) return '-'
  const price = same(token, pool.base) ? baseUsd / quoteUsd : quoteUsd / baseUsd
  return Number.isFinite(price) && price > 0 ? Number(price.toPrecision(6)).toString() : '-'
}
