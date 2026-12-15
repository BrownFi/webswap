/**
 * React-query hooks over the BrownFi V4 read layer (lib/sdk/v4).
 *
 * V4 has no indexer: pools come from Core's PoolRegistered logs + Lens.getPool,
 * quotes from an eth_call simulation of the Router. Every hook is disabled (and
 * returns no data) on a chain without a V4 deployment.
 */
import { useCallback, useMemo } from 'react'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import type { TransactionResponse } from '@ethersproject/providers'
import { BaseError, isAddressEqual, type Address, type Hex } from 'viem'
import { useActiveWeb3React } from 'hooks'
import { useTransactionAdder } from 'state/transactions/hooks'
import { createReadClient } from 'lib/sdk/rpc'
import {
  V4RevertError,
  decodeV4Revert,
  fetchV4Claimable,
  fetchV4DepositAccess,
  fetchV4MaxExactOut,
  fetchV4OracleConfig,
  lpTokenAbi,
  previewV4AddLiquidity,
  v4PoolUsdPrices,
  fetchV4PoolPythUpdate,
  fetchV4Pools,
  getV4Deployment,
  quoteV4ExactInput,
  quoteV4ExactOutput,
  v4SwapDirection,
  type V4Deployment,
  type V4Pool,
  type V4PythUpdate,
  type V4TxRequest,
} from 'lib/sdk/v4'

const keys = {
  pools: (chainId: number | undefined) => ['v4', 'pools', chainId] as const,
  pythUpdate: (chainId: number | undefined, oracleId: Hex | undefined) =>
    ['v4', 'pythUpdate', chainId, oracleId] as const,
}

// A signed Pyth payload stays usable for the feed's max age (about an hour), but a
// quote should track the market, so the payload behind a quote is at most this old.
const PYTH_UPDATE_STALE_MS = 10_000

/** How often an open quote is re-simulated. */
export const V4_QUOTE_REFRESH_MS = 15_000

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
  /** True when the trader pays the pool's base token. */
  baseIn: boolean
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
    refetchInterval: V4_QUOTE_REFRESH_MS,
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

/** The pool with this id, from the cached pool list. */
export function useV4Pool(chainId: number | undefined, id: string | undefined) {
  const query = useV4Pools(chainId)
  const pool = useMemo(
    () => (id ? query.data?.find((p) => p.id.toLowerCase() === id.toLowerCase()) : undefined),
    [query.data, id],
  )
  return { pool, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch }
}

/**
 * Pick the pool for a token pair (either order). A pair can have several pools
 * (one per tick spacing); the seeded one with the deepest base reserve wins.
 */
export function pickV4Pool(pools: readonly V4Pool[] | undefined, tokenA?: string, tokenB?: string): V4Pool | undefined {
  if (!pools || !tokenA || !tokenB) return undefined
  const a = tokenA as Address
  const b = tokenB as Address
  return pools
    .filter(
      (p) =>
        p.seeded &&
        ((isAddressEqual(p.base, a) && isAddressEqual(p.quote, b)) || (isAddressEqual(p.base, b) && isAddressEqual(p.quote, a))),
    )
    .sort((x, y) => (x.reserveBase === y.reserveBase ? 0 : x.reserveBase > y.reserveBase ? -1 : 1))[0]
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/**
 * The pool a swap of tokenA against tokenB runs on. A link can name the pool
 * (`?chain=<id>&pool=<PoolId>`, utils/v4Links.ts): that pool is used while it is on
 * the active chain and its two tokens are the selected pair, in either order.
 * Otherwise (no link, another chain, unknown id, or the user picked another token)
 * the pair lookup of pickV4Pool decides.
 */
export function selectV4SwapPool(
  pools: readonly V4Pool[] | undefined,
  ref: { chainId?: number; poolId?: string } | undefined,
  chainId: number | undefined,
  tokenA?: string,
  tokenB?: string,
): V4Pool | undefined {
  if (!pools || !tokenA || !tokenB) return undefined
  if (ref?.poolId && (ref.chainId === undefined || ref.chainId === chainId)) {
    const named = pools.find((p) => sameAddress(p.id, ref.poolId!))
    if (
      named &&
      ((sameAddress(named.base, tokenA) && sameAddress(named.quote, tokenB)) ||
        (sameAddress(named.base, tokenB) && sameAddress(named.quote, tokenA)))
    ) {
      return named
    }
  }
  return pickV4Pool(pools, tokenA, tokenB)
}

/** The V4 pool that trades tokenA against tokenB, if one exists. */
export function useV4PoolForTokens(chainId: number | undefined, tokenA?: string, tokenB?: string) {
  const query = useV4Pools(chainId)
  const pool = useMemo(() => pickV4Pool(query.data, tokenA, tokenB), [query.data, tokenA, tokenB])
  return { pool, isLoading: query.isLoading, isError: query.isError }
}

/**
 * USD prices of a pool's two tokens, from the BE price proxy (the same response
 * that carries the signed update). Display only: TVL, position value, price impact.
 */
export function useV4UsdPrices(chainId: number | undefined, pool: Pick<V4Pool, 'oracleId'> | undefined) {
  const deployment = getV4Deployment(chainId)
  const oracleId = pool?.oracleId
  const { data: config } = useQuery({
    queryKey: ['v4', 'oracleConfig', chainId, oracleId],
    queryFn: () => fetchV4OracleConfig(createReadClient(deployment!.chainId), deployment!, oracleId!),
    enabled: !!deployment && !!oracleId,
    staleTime: Infinity,
  })
  const { data: update } = useQuery<V4PythUpdate>({
    queryKey: keys.pythUpdate(chainId, oracleId),
    queryFn: () => pythUpdateQuery(deployment!, oracleId!).queryFn(),
    enabled: !!deployment && !!oracleId,
    staleTime: PYTH_UPDATE_STALE_MS,
    refetchInterval: 30_000,
  })
  return useMemo(() => {
    if (!config || !update) return { baseUsd: undefined, quoteUsd: undefined }
    return v4PoolUsdPrices(config, update.prices)
  }, [config, update])
}

export interface V4Position {
  /** LP token balance (pool shares). */
  shares: bigint
  /** LP fees waiting in Core.claimFees. */
  claimableBase: bigint
  claimableQuote: bigint
}

/** The account's LP balance and claimable fees on one pool. */
export function useV4Position(chainId: number | undefined, pool: Pick<V4Pool, 'id' | 'lpToken'> | undefined, account?: string | null) {
  const deployment = getV4Deployment(chainId)
  return useQuery<V4Position>({
    queryKey: ['v4', 'position', chainId, pool?.id, account],
    queryFn: async () => {
      const client = createReadClient(deployment!.chainId)
      const [shares, claimable] = await Promise.all([
        client.readContract({ address: pool!.lpToken, abi: lpTokenAbi, functionName: 'balanceOf', args: [account as Address] }),
        fetchV4Claimable(client, deployment!, pool!.id, account as Address),
      ])
      return { shares, claimableBase: claimable.baseFee, claimableQuote: claimable.quoteFee }
    },
    enabled: !!deployment && !!pool && !!account,
    staleTime: 10_000,
    refetchInterval: 30_000,
  })
}

/** Whether the account (and the Router) may deposit into the pool — see lib/sdk/v4/access.ts. */
export function useV4DepositAccess(chainId: number | undefined, poolId: Hex | undefined, account?: string | null) {
  const deployment = getV4Deployment(chainId)
  return useQuery({
    queryKey: ['v4', 'depositAccess', chainId, poolId, account ?? null],
    queryFn: () =>
      fetchV4DepositAccess(createReadClient(deployment!.chainId), deployment!, poolId!, (account as Address) || undefined),
    enabled: !!deployment && !!poolId,
    staleTime: 30_000,
  })
}

export interface V4AddPreview {
  baseIn: bigint
  quoteIn: bigint
  shares: bigint
  /** The prices the preview ran against; send the same payload with the deposit. */
  update: V4PythUpdate
}

/** Lens.previewAddLiquidity after a simulated price update: what a deposit of up to (maxBase, maxQuote) takes and mints. */
export function useV4AddPreview(args: {
  chainId: number | undefined
  pool: Pick<V4Pool, 'id' | 'oracleId'> | undefined
  maxBase: bigint | undefined
  maxQuote: bigint | undefined
}) {
  const { chainId, pool, maxBase, maxQuote } = args
  const deployment = getV4Deployment(chainId)
  const queryClient = useQueryClient()
  return useQuery<V4AddPreview>({
    queryKey: ['v4', 'addPreview', chainId, pool?.id, maxBase?.toString(), maxQuote?.toString()],
    queryFn: async () => {
      const update = await fetchV4PythUpdateCached(queryClient, deployment!, pool!.oracleId)
      const preview = await previewV4AddLiquidity(createReadClient(deployment!.chainId), deployment!, {
        poolId: pool!.id,
        maxBase: maxBase!,
        maxQuote: maxQuote!,
        update,
      })
      return { ...preview, update }
    },
    enabled: !!deployment && !!pool && maxBase !== undefined && maxQuote !== undefined && (maxBase > 0n || maxQuote > 0n),
    staleTime: PYTH_UPDATE_STALE_MS,
    refetchInterval: 15_000,
    retry: retryUnlessReverted,
  })
}

const GAS_MARGIN_BPS = 2_000n

/**
 * Dry-run a V4 transaction from `account` and size its gas. A revert is thrown as a
 * V4RevertError carrying the contract's custom error, so the caller can show the
 * real reason BEFORE the wallet opens instead of a failed transaction after.
 */
export async function preflightV4Tx(chainId: number, account: Address, tx: V4TxRequest): Promise<bigint> {
  const client = createReadClient(chainId)
  try {
    const gas = await client.estimateGas({ account, to: tx.to, data: tx.data, value: tx.value })
    return gas + (gas * GAS_MARGIN_BPS) / 10_000n
  } catch (error) {
    if (error instanceof BaseError) {
      const carrier = error.walk((e) => typeof (e as { data?: unknown })?.data === 'string') as { data?: Hex } | null
      if (carrier?.data) throw new V4RevertError(decodeV4Revert(carrier.data), carrier.data, error)
    }
    throw error
  }
}

/**
 * Send a V4 transaction built by lib/sdk/v4/tx.ts with the connected wallet:
 * preflight (revert reason + gas), sign, record it in the transaction list, and
 * refresh every V4 query once it is mined. Resolves with the transaction hash.
 */
export function useV4SendTransaction() {
  const { account, chainId, library } = useActiveWeb3React()
  const addTransaction = useTransactionAdder()
  const queryClient = useQueryClient()
  return useCallback(
    async (tx: V4TxRequest, summary: string): Promise<string> => {
      if (!account || !library) throw new Error('Connect a wallet first.')
      const gasLimit = await preflightV4Tx(chainId, account as Address, tx)
      const response: TransactionResponse = await library.getSigner(account).sendTransaction({
        to: tx.to,
        data: tx.data,
        value: `0x${tx.value.toString(16)}`,
        gasLimit: `0x${gasLimit.toString(16)}`,
      })
      addTransaction(response, { summary })
      response
        .wait()
        .catch(() => undefined)
        .finally(() => queryClient.invalidateQueries({ queryKey: ['v4'] }))
      return response.hash
    },
    [account, chainId, library, addTransaction, queryClient],
  )
}
