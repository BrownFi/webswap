/**
 * V4 pools as `PairStats` rows (utils/v4PairStats.ts), for the shared pool list and
 * pool detail screens. Everything is read for the `chainId` passed in — the chain in
 * the URL on the detail page — never the app's selected chain, so a shared link
 * shows the same pool whatever network the app is on.
 */
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { erc20Abi, type Address } from 'viem'
import type { PairStats } from 'components/PositionCard/usePoolStats'
import { useV4Pools } from 'hooks/useV4'
import { createReadClient } from 'lib/sdk/rpc'
import {
  V4_DEPOSIT_MODE,
  configAbi,
  fetchV4OracleConfig,
  fetchV4PythLatest,
  getV4Deployment,
  v4OracleFeeds,
  v4PoolUsdPrices,
  type V4Deployment,
  type V4Pool,
} from 'lib/sdk/v4'
import { v4PoolToPairStats, type V4PairStatsExtras, type V4TokenMeta } from 'utils/v4PairStats'

type ExtrasById = Record<string, V4PairStatsExtras>

const settled = <T,>(result: PromiseSettledResult<T>): T | undefined =>
  result.status === 'fulfilled' ? result.value : undefined

/**
 * What Lens.getPool does not carry: token symbols, USD prices and the deposit mode.
 * Every piece is best effort — a pool whose price feed or metadata cannot be read
 * still gets a row (unpriced / "???"), it is never dropped.
 */
async function fetchV4PairStatsExtras(deployment: V4Deployment, pools: readonly V4Pool[]): Promise<ExtrasById> {
  const client = createReadClient(deployment.chainId)

  const addresses = Array.from(new Set(pools.flatMap((p) => [p.base.toLowerCase(), p.quote.toLowerCase()])))
  const decimalsOf: Record<string, number> = {}
  for (const p of pools) {
    decimalsOf[p.base.toLowerCase()] = p.baseDecimals
    decimalsOf[p.quote.toLowerCase()] = p.quoteDecimals
  }
  const read = (address: string, functionName: 'symbol' | 'name' | 'totalSupply') =>
    client.readContract({ address: address as Address, abi: erc20Abi, functionName })
  const tokenEntries = await Promise.all(
    addresses.map(async (address): Promise<[string, V4TokenMeta | undefined]> => {
      const [symbol, name, supply] = await Promise.allSettled([
        read(address, 'symbol'),
        read(address, 'name'),
        read(address, 'totalSupply'),
      ])
      const sym = settled(symbol) as string | undefined
      if (!sym) return [address, undefined]
      const raw = settled(supply) as bigint | undefined
      return [
        address,
        {
          symbol: sym,
          name: (settled(name) as string | undefined) ?? sym,
          totalSupply: raw === undefined ? 0 : Number(raw) / 10 ** decimalsOf[address],
        },
      ]
    }),
  )
  const tokens = Object.fromEntries(tokenEntries)

  const perPool = await Promise.all(
    pools.map(async (pool): Promise<[string, V4PairStatsExtras]> => {
      const [usd, mode] = await Promise.allSettled([
        (async () => {
          const config = await fetchV4OracleConfig(client, deployment, pool.oracleId)
          const { prices } = await fetchV4PythLatest(deployment.chainId, v4OracleFeeds(config).feedIds)
          return v4PoolUsdPrices(config, prices)
        })(),
        client.readContract({ address: deployment.config, abi: configAbi, functionName: 'depositMode', args: [pool.id] }),
      ])
      const depositMode = settled(mode)
      return [
        pool.id.toLowerCase(),
        {
          tokens,
          usd: settled(usd),
          isPrivate: depositMode === undefined ? undefined : Number(depositMode) === V4_DEPOSIT_MODE.RESTRICTED,
        },
      ]
    }),
  )
  return Object.fromEntries(perPool)
}

/** Every V4 pool on `chainId` as a pool-list row. Disabled (no data) unless `enabled` and V4 is deployed there. */
export function useV4PairStatsList(chainId: number | undefined, enabled = true) {
  const deployment = enabled ? getV4Deployment(chainId) : undefined
  const poolsQuery = useV4Pools(deployment?.chainId)
  const pools = poolsQuery.data
  const idsKey = useMemo(() => (pools ?? []).map((p) => p.id).join(','), [pools])

  const extrasQuery = useQuery<ExtrasById>({
    queryKey: ['v4', 'pairStatsExtras', deployment?.chainId, idsKey],
    queryFn: () => fetchV4PairStatsExtras(deployment!, pools!),
    enabled: !!deployment && !!pools && pools.length > 0,
    // Prices move; symbols and the deposit mode ride along (a handful of cheap reads).
    staleTime: 15_000,
    refetchInterval: 30_000,
  })

  const data = useMemo<PairStats[] | undefined>(() => {
    if (!deployment || !pools) return undefined
    if (pools.length === 0) return []
    // Wait for the first extras answer so rows never flash "???" / $0 before the real values.
    if (!extrasQuery.data && !extrasQuery.isError) return undefined
    return pools.map((pool) => v4PoolToPairStats(pool, deployment.core, extrasQuery.data?.[pool.id.toLowerCase()]))
  }, [deployment, pools, extrasQuery.data, extrasQuery.isError])

  return {
    data,
    isLoading: !!deployment && data === undefined && !poolsQuery.isError,
    isError: poolsQuery.isError,
    refetch: poolsQuery.refetch,
  }
}

/** One V4 pool (by PoolId) as a pool row; `data` is null once the list is known and the id is not in it. */
export function useV4PairStats(chainId: number | undefined, poolId: string | undefined, enabled = true) {
  const list = useV4PairStatsList(chainId, enabled && !!poolId)
  const data = useMemo<PairStats | null | undefined>(() => {
    if (!list.data) return list.isError ? null : undefined
    return list.data.find((p) => p.id.toLowerCase() === poolId?.toLowerCase()) ?? null
  }, [list.data, list.isError, poolId])
  return { data, isLoading: list.isLoading }
}
