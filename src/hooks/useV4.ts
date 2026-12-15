/**
 * React-query hooks over the BrownFi V4 read layer (lib/sdk/v4).
 *
 * V4 has no indexer: pools come from Core's PoolRegistered logs + Lens.getPool,
 * quotes from an eth_call simulation of the Router. Every hook is disabled (and
 * returns no data) on a chain without a V4 deployment.
 */
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { Address, Hex } from 'viem'
import { createReadClient } from 'lib/sdk/rpc'
import {
  V4RevertError,
  fetchV4MaxExactOut,
  fetchV4PoolPythUpdate,
  fetchV4Pools,
  getV4Deployment,
  quoteV4ExactInput,
  quoteV4ExactOutput,
  v4SwapDirection,
  type V4Deployment,
  type V4Pool,
  type V4PythUpdate,
} from 'lib/sdk/v4'

const keys = {
  pools: (chainId: number | undefined) => ['v4', 'pools', chainId] as const,
  pythUpdate: (chainId: number | undefined, oracleId: Hex | undefined) =>
    ['v4', 'pythUpdate', chainId, oracleId] as const,
}

// A signed Pyth payload stays usable for the feed's max age (about an hour), but a
// quote should track the market, so the payload behind a quote is at most this old.
const PYTH_UPDATE_STALE_MS = 10_000

/** A revert is the contract's answer, not a flaky RPC — retrying cannot change it. */
const retryUnlessReverted = (failureCount: number, error: unknown) =>
  !(error instanceof V4RevertError) && failureCount < 2

/** Every V4 pool on the chain with its current Lens state. Empty while no pool is registered. */
export function useV4Pools(chainId: number | undefined) {
  const deployment = getV4Deployment(chainId)
  return useQuery<V4Pool[]>({
    queryKey: keys.pools(chainId),
    queryFn: () => fetchV4Pools(createReadClient(deployment!.chainId), deployment!),
    enabled: !!deployment,
    // Reserves move with every swap; the log scan behind the list is incremental
    // (lib/sdk/v4/pools.ts), so a refetch costs one small getLogs + one getPool per pool.
    staleTime: 15_000,
    refetchInterval: 60_000,
  })
}

const pythUpdateQuery = (deployment: V4Deployment, oracleId: Hex) => ({
  queryKey: keys.pythUpdate(deployment.chainId, oracleId),
  queryFn: (): Promise<V4PythUpdate> =>
    fetchV4PoolPythUpdate(createReadClient(deployment.chainId), deployment, oracleId),
  staleTime: PYTH_UPDATE_STALE_MS,
})

/**
 * Signed Pyth payloads for a pool's feeds plus the exact fee — the `updateData`
 * argument and the msg.value of Router.exactInput / exactOutput / addLiquidity.
 * Call `refetch()` right before building a transaction to send the newest prices.
 */
export function useV4PythUpdate(chainId: number | undefined, oracleId: Hex | undefined) {
  const deployment = getV4Deployment(chainId)
  return useQuery<V4PythUpdate>({
    queryKey: keys.pythUpdate(chainId, oracleId),
    queryFn: () => pythUpdateQuery(deployment!, oracleId!).queryFn(),
    enabled: !!deployment && !!oracleId,
    staleTime: PYTH_UPDATE_STALE_MS,
  })
}

/** Same payload the hooks use, for imperative callers (e.g. a submit handler). */
export function fetchV4PythUpdateCached(queryClient: QueryClient, deployment: V4Deployment, oracleId: Hex) {
  return queryClient.fetchQuery(pythUpdateQuery(deployment, oracleId))
}

export interface V4Quote {
  zeroForOne: boolean
  tokenIn: Address
  tokenOut: Address
  amountIn: bigint
  amountOut: bigint
  /** The prices the quote ran against. Send the same payload (and `fee` as msg.value) with the swap. */
  update: V4PythUpdate
}

interface UseV4QuoteArgs {
  chainId: number | undefined
  pool: Pick<V4Pool, 'id' | 'base' | 'quote' | 'oracleId'> | undefined
  /** The token the trader pays. */
  tokenIn: Address | undefined
  /** Exact amount of tokenIn (exactIn) or of the other token (exact out), in raw units. */
  amount: bigint | undefined
  exactIn: boolean
}

/**
 * Quote a swap on one pool. The quote is simulated after pushing fresh Pyth prices
 * in the same eth_call, i.e. against the state the swap transaction itself will
 * create — stored prices that have gone stale do not make it revert.
 * `error` is a V4RevertError (with the contract's reason) when the pool refuses the trade.
 */
export function useV4Quote({ chainId, pool, tokenIn, amount, exactIn }: UseV4QuoteArgs) {
  const deployment = getV4Deployment(chainId)
  const queryClient = useQueryClient()
  return useQuery<V4Quote>({
    queryKey: ['v4', 'quote', chainId, pool?.id, tokenIn, amount?.toString(), exactIn],
    queryFn: async () => {
      const direction = v4SwapDirection(pool!, tokenIn!)
      const client = createReadClient(deployment!.chainId)
      const update = await fetchV4PythUpdateCached(queryClient, deployment!, pool!.oracleId)
      const args = { poolId: pool!.id, zeroForOne: direction.zeroForOne, update }
      const [amountIn, amountOut] = exactIn
        ? [amount!, await quoteV4ExactInput(client, deployment!, { ...args, amountIn: amount! })]
        : [await quoteV4ExactOutput(client, deployment!, { ...args, amountOut: amount! }), amount!]
      return { ...direction, amountIn, amountOut, update }
    },
    enabled: !!deployment && !!pool && !!tokenIn && amount !== undefined && amount > 0n,
    staleTime: PYTH_UPDATE_STALE_MS,
    refetchInterval: 15_000,
    retry: retryUnlessReverted,
  })
}

/** Largest exact-output amount the pool can fill when paying `tokenIn` (fresh prices, like useV4Quote). */
export function useV4MaxExactOut({ chainId, pool, tokenIn }: Omit<UseV4QuoteArgs, 'amount' | 'exactIn'>) {
  const deployment = getV4Deployment(chainId)
  const queryClient = useQueryClient()
  return useQuery<bigint>({
    queryKey: ['v4', 'maxExactOut', chainId, pool?.id, tokenIn],
    queryFn: async () => {
      const { zeroForOne } = v4SwapDirection(pool!, tokenIn!)
      const update = await fetchV4PythUpdateCached(queryClient, deployment!, pool!.oracleId)
      return fetchV4MaxExactOut(createReadClient(deployment!.chainId), deployment!, {
        poolId: pool!.id,
        zeroForOne,
        update,
      })
    },
    enabled: !!deployment && !!pool && !!tokenIn,
    staleTime: PYTH_UPDATE_STALE_MS,
    retry: retryUnlessReverted,
  })
}
