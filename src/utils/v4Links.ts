/**
 * URLs of the BrownFi V4 screens.
 *
 * A V4 pool is a bytes32 PoolId behind the Core hook, not a pair contract, and one
 * token pair can have several pools (different parameters, public or private). So a
 * V4 link always names the chain and the pool itself:
 *
 *   /pool/<chainId>/<poolId>?v=v4
 *   /add/<base>/<quote>?chain=<chainId>&pool=<poolId>
 *   /remove/<base>/<quote>?chain=<chainId>&pool=<poolId>
 *   /swap?inputCurrency=<base>&outputCurrency=<quote>&chain=<chainId>&pool=<poolId>
 *
 * The token addresses stay in the path so the routes (and the token pickers) work
 * exactly as on V2/V3; `chain` + `pool` are what a reload, a new tab or a shared
 * link restore the pool from.
 */
export interface V4PoolLinkTarget {
  /** bytes32 PoolId. */
  id: string
  base: string
  quote: string
}

const POOL_ID = /^0x[0-9a-fA-F]{64}$/

export const isV4PoolId = (value: string | null | undefined): value is `0x${string}` =>
  typeof value === 'string' && POOL_ID.test(value)

const poolQuery = (chainId: number, pool: Pick<V4PoolLinkTarget, 'id'>) => `chain=${chainId}&pool=${pool.id}`

export const v4PoolDetailPath = (chainId: number, poolId: string) => `/pool/${chainId}/${poolId}?v=v4`

export const v4AddPath = (chainId: number, pool: V4PoolLinkTarget) =>
  `/add/${pool.base}/${pool.quote}?${poolQuery(chainId, pool)}`

export const v4RemovePath = (chainId: number, pool: V4PoolLinkTarget) =>
  `/remove/${pool.base}/${pool.quote}?${poolQuery(chainId, pool)}`

export const v4SwapPath = (chainId: number, pool: V4PoolLinkTarget) =>
  `/swap?inputCurrency=${pool.base}&outputCurrency=${pool.quote}&${poolQuery(chainId, pool)}`

export interface V4PoolRef {
  /** Chain named by the link, when it names one. */
  chainId: number | undefined
  /** Pool named by the link, when it names a well-formed PoolId. */
  poolId: `0x${string}` | undefined
}

/** Read `chain` and `pool` from a location search string. Malformed values are dropped, never guessed. */
export function parseV4PoolRef(search: string | URLSearchParams): V4PoolRef {
  const params = typeof search === 'string' ? new URLSearchParams(search) : search
  const chain = params.get('chain')
  const chainId = chain && /^[1-9]\d*$/.test(chain) ? Number(chain) : undefined
  const pool = params.get('pool')
  return { chainId, poolId: isV4PoolId(pool) ? pool : undefined }
}
