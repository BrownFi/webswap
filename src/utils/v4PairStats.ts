/**
 * BrownFi V4 pool → the `PairStats` row the V2/V3 pool screens are built on.
 *
 * The pool list, the pool row and the pool detail page all render from one shape:
 * `PairStats` (what the V2/V3 indexer returns, and what hooks/useV3PoolsOnChain
 * rebuilds from chain reads). Projecting a V4 pool onto that shape is what lets OP
 * Mainnet go through the very same components instead of a second set of screens.
 *
 * What V4 can fill in is read on-chain (Lens.getPool, ERC-20 metadata, Pyth prices).
 * What only an indexer knows — volume, fees, APR, history — has no V4 source: those
 * fields stay 0 here and the components print "--" for them when `stats.v4` is set
 * (never a made-up number).
 */
import { JSBI, Pair, Token, TokenAmount } from '@brownfi/sdk'
import { checksumAddress, formatUnits, type Address } from 'viem'
import type { PairStats } from 'components/PositionCard/usePoolStats'
import { VERSION } from 'lib/sdk/constants/addresses'
import type { V4Pool } from 'lib/sdk/v4'

/** BFV4Types rates are scaled by 1e8. As a fraction: 0.003 = 0.3 %. */
const RATE = 1e8
const fraction = (rate: number | bigint): number => Number(rate) / RATE

/** The V4-only part of a pool row: identity, access and the pool's own parameters (fractions). */
export interface PairStatsV4 {
  /** bytes32 PoolId — what V4 URLs and transactions name the pool by. */
  poolId: `0x${string}`
  /** The pool's LP token (an ERC-20 clone). Balances and total supply are read from it. */
  lpToken: string
  /** The Core hook that holds every V4 pool; the explorer link of a pool points here. */
  core: string
  base: string
  quote: string
  curator: string
  /** True when deposits are restricted to allow-listed wallets. Undefined while unknown. */
  isPrivate?: boolean
  tickSpacing: number
  /** Share of swap fees that does not go to LPs. */
  nonLpShare: number
  /** BFV4Types.Params, by their contract names. `fee` is on PairStats.fee. */
  params: {
    kBase: number
    kQuote: number
    lambda: number
    compress: number
    sellSpread: number
    buySpread: number
    gamma: number
    disThreshold: number
    ammDisThreshold: number
    wLeg1: number
  }
}

export interface V4TokenMeta {
  symbol: string
  name: string
  /** Whole-token total supply (display only). */
  totalSupply: number
}

export interface V4PairStatsExtras {
  /** ERC-20 metadata by lowercase token address. Missing entries render as "???". */
  tokens?: Record<string, V4TokenMeta | undefined>
  /** USD prices of base and quote; a missing side prices that reserve at 0 (TVL understated, never invented). */
  usd?: { baseUsd?: number; quoteUsd?: number }
  isPrivate?: boolean
}

type PoolInput = Pick<
  V4Pool,
  | 'id'
  | 'base'
  | 'quote'
  | 'lpToken'
  | 'curator'
  | 'baseDecimals'
  | 'quoteDecimals'
  | 'tickSpacing'
  | 'nonLpShare'
  | 'reserveBase'
  | 'reserveQuote'
  | 'lpSupply'
  | 'params'
  | 'currency0'
>

export function v4PoolToPairStats(
  pool: PoolInput,
  core: string,
  extras: V4PairStatsExtras = {},
  nowSeconds: number = Math.floor(Date.now() / 1000),
): PairStats {
  // PairStats (like the SDK Pair) orders tokens by address; base/quote is carried by quoteTokenIndex.
  const baseIsToken0 = pool.currency0.toLowerCase() === pool.base.toLowerCase()
  const side = (isBase: boolean) => {
    const address = isBase ? pool.base : pool.quote
    const decimals = isBase ? pool.baseDecimals : pool.quoteDecimals
    const meta = extras.tokens?.[address.toLowerCase()]
    const price = (isBase ? extras.usd?.baseUsd : extras.usd?.quoteUsd) ?? 0
    return {
      reserve: Number(formatUnits(isBase ? pool.reserveBase : pool.reserveQuote, decimals)),
      token: {
        id: address.toLowerCase(),
        decimals,
        symbol: meta?.symbol ?? '???',
        name: meta?.name ?? meta?.symbol ?? '???',
        price: price > 0 ? price : 0,
        priceFeedId: '',
        totalSupply: meta?.totalSupply ?? 0,
      },
    }
  }
  const s0 = side(baseIsToken0)
  const s1 = side(!baseIsToken0)

  return {
    __typename: 'pair',
    id: pool.id,
    fee: fraction(pool.params.fee),
    protocolFee: 0,
    totalSupply: Number(formatUnits(pool.lpSupply, 18)),
    reserve0: s0.reserve,
    reserve1: s1.reserve,
    tvl: s0.reserve * s0.token.price + s1.reserve * s1.token.price,
    // Indexer-only history. No V4 source: kept at 0 and printed as "--" (see `v4` below).
    feeDay: 0,
    apr: 0,
    volumeDay: 0,
    volume7Day: 0,
    updatedAt: nowSeconds,
    lambda: fraction(pool.params.lambda),
    // Kappa of the base and quote side, under the names the shared tags read.
    kB: fraction(pool.params.kBase),
    kQ: fraction(pool.params.kQuote),
    quoteTokenIndex: baseIsToken0 ? 1 : 0,
    token0: s0.token,
    token1: s1.token,
    v4: {
      poolId: pool.id,
      lpToken: pool.lpToken,
      core,
      base: pool.base,
      quote: pool.quote,
      curator: pool.curator,
      isPrivate: extras.isPrivate,
      tickSpacing: Number(pool.tickSpacing),
      nonLpShare: fraction(pool.nonLpShare),
      params: {
        kBase: fraction(pool.params.kBase),
        kQuote: fraction(pool.params.kQuote),
        lambda: fraction(pool.params.lambda),
        compress: fraction(pool.params.compress),
        sellSpread: fraction(pool.params.sellSpread),
        buySpread: fraction(pool.params.buySpread),
        gamma: fraction(pool.params.gamma),
        disThreshold: fraction(pool.params.disThreshold),
        ammDisThreshold: fraction(pool.params.ammDisThreshold),
        wLeg1: fraction(pool.params.wLeg1),
      },
    },
  }
}

/**
 * The SDK Pair of a V4 row: reserves and tokens as the shared components read them,
 * with `liquidityToken` set to the pool's real LP token so LP balance and total
 * supply reads hit the right contract.
 */
export function v4PairFromStats(
  stats: PairStats,
  chainId: number,
  symbolOf: (address: string, fallback: string) => { symbol?: string; name?: string } = (_a, s) => ({ symbol: s }),
): Pair {
  const amount = (token: NonNullable<PairStats['token0']>, reserve: number) => {
    const address = checksumAddress(token.id as Address)
    const shown = symbolOf(address, token.symbol)
    return new TokenAmount(
      new Token(chainId, address, token.decimals, shown.symbol ?? token.symbol, shown.name ?? token.name),
      JSBI.BigInt(Math.round(reserve * 10 ** token.decimals)),
    )
  }
  const pair = new Pair(amount(stats.token0!, stats.reserve0), amount(stats.token1!, stats.reserve1), VERSION.V4)
  ;(pair as { liquidityToken: Token }).liquidityToken = new Token(
    chainId,
    checksumAddress(stats.v4!.lpToken as Address),
    18,
    'BF-V4',
    'BrownFi V4',
  )
  return pair
}

/** The identity the V4 link builders (utils/v4Links.ts) need, from a pool row. */
export const v4LinkTarget = (v4: PairStatsV4) => ({ id: v4.poolId, base: v4.base, quote: v4.quote })
