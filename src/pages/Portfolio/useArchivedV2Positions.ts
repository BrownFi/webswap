/**
 * LP tokens the connected wallet still holds in BrownFi V2 pools, read from the
 * chain itself.
 *
 * BrownFi V2 is archived and its indexer is gone, so Portfolio can no longer ask
 * "which V2 pools does this account have a position in". The contracts are still
 * there and still hold user liquidity, though, and the V2 factory lists every
 * pair it created (`allPairsLength` / `allPairs`). So per chain: enumerate the
 * factory's pairs, read `balanceOf(account)` on each, and for the ones with a
 * balance read tokens, reserves and total supply to show the pooled amounts.
 *
 * What this deliberately does NOT give (it needs indexer history, and a made-up
 * number would be worse than none): USD value, cost basis, PnL, APR, and closed
 * positions. It also only sees LP tokens held by the wallet itself — LP staked in
 * a reward vault sits at the vault's address and has to be unstaked there first.
 *
 * The rows exist to make withdrawal reachable: each one links to
 * `/remove/<token0>/<token1>?v=v2`, which useVersion still resolves to V2.
 */
import { useQueries } from '@tanstack/react-query'
import { formatUnits } from 'viem'
import { useActiveWeb3React } from 'hooks'
import { availableChains } from 'connectors'
import { FACTORY_ADDRESS, ROUTER_ADDRESS } from 'lib/sdk/constants/addresses'
import { createReadClient, rpcUrlsFor } from 'lib/sdk/rpc'
import { isV4OnlyChain } from 'lib/sdk/v4/addresses'

const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11' as const
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000'

const FACTORY_ABI = [
  { inputs: [], name: 'allPairsLength', outputs: [{ type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [{ type: 'uint256' }], name: 'allPairs', outputs: [{ type: 'address' }], stateMutability: 'view', type: 'function' },
] as const

const PAIR_ABI = [
  { inputs: [{ type: 'address' }], name: 'balanceOf', outputs: [{ type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'token0', outputs: [{ type: 'address' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'token1', outputs: [{ type: 'address' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'getReserves', outputs: [{ type: 'uint112' }, { type: 'uint112' }, { type: 'uint32' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'totalSupply', outputs: [{ type: 'uint256' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'decimals', outputs: [{ type: 'uint8' }], stateMutability: 'view', type: 'function' },
] as const

const ERC20_ABI = [
  { inputs: [], name: 'symbol', outputs: [{ type: 'string' }], stateMutability: 'view', type: 'function' },
  { inputs: [], name: 'decimals', outputs: [{ type: 'uint8' }], stateMutability: 'view', type: 'function' },
] as const

/**
 * Chains of this build that have a V2 deployment to look at. OP Mainnet still
 * carries a retired V2 entry in the address maps but runs as a V4-only chain
 * (useVersion locks it to V4, so its remove page could not reach V2 anyway).
 */
export const ARCHIVED_V2_CHAINS: number[] = availableChains
  .map((chain) => chain.id as number)
  .filter((chainId) => !!ROUTER_ADDRESS[chainId] && !!FACTORY_ADDRESS[chainId] && !isV4OnlyChain(chainId))
  .filter((chainId) => rpcUrlsFor(chainId).length > 0)

export interface ArchivedV2Token {
  address: string
  symbol: string
  decimals: number
}

export interface ArchivedV2Position {
  chainId: number
  pairAddress: string
  token0: ArchivedV2Token
  token1: ArchivedV2Token
  /** LP tokens held by the wallet (not staked ones), as a decimal string. */
  lpBalance: string
  /** Share of the pool's total supply, 0–1. */
  share: number
  /** The wallet's share of each reserve, as a decimal string. */
  amount0: string
  amount1: string
}

/** bigint ratio as a JS number without overflowing on 18-decimals values. */
const ratio = (part: bigint, whole: bigint): number => (whole > 0n ? Number((part * 1_000_000_000_000n) / whole) / 1e12 : 0)

export async function fetchArchivedV2Positions(chainId: number, account: string): Promise<ArchivedV2Position[]> {
  const factory = FACTORY_ADDRESS[chainId] as `0x${string}` | undefined
  if (!factory) return []
  const client = createReadClient(chainId)

  const length = Number(await client.readContract({ address: factory, abi: FACTORY_ABI, functionName: 'allPairsLength' }))
  if (length === 0) return []

  const addrResp = await client.multicall({
    contracts: Array.from({ length }, (_, i) => ({
      address: factory,
      abi: FACTORY_ABI,
      functionName: 'allPairs' as const,
      args: [BigInt(i)] as const,
    })),
    multicallAddress: MULTICALL3,
    allowFailure: true,
  })
  const pairs = addrResp
    .map((r) => (r.status === 'success' ? (r.result as string) : undefined))
    .filter((a): a is string => !!a && a !== ZERO_ADDRESS)
  if (pairs.length === 0) return []

  const balanceResp = await client.multicall({
    contracts: pairs.map((pair) => ({
      address: pair as `0x${string}`,
      abi: PAIR_ABI,
      functionName: 'balanceOf' as const,
      args: [account as `0x${string}`] as const,
    })),
    multicallAddress: MULTICALL3,
    allowFailure: true,
  })
  const held = pairs
    .map((pair, i) => ({ pair, balance: balanceResp[i].status === 'success' ? (balanceResp[i].result as bigint) : 0n }))
    .filter((p) => p.balance > 0n)
  if (held.length === 0) return []

  const stateResp = await client.multicall({
    contracts: held.flatMap(({ pair }) => [
      { address: pair as `0x${string}`, abi: PAIR_ABI, functionName: 'token0' as const },
      { address: pair as `0x${string}`, abi: PAIR_ABI, functionName: 'token1' as const },
      { address: pair as `0x${string}`, abi: PAIR_ABI, functionName: 'getReserves' as const },
      { address: pair as `0x${string}`, abi: PAIR_ABI, functionName: 'totalSupply' as const },
      { address: pair as `0x${string}`, abi: PAIR_ABI, functionName: 'decimals' as const },
    ]),
    multicallAddress: MULTICALL3,
    allowFailure: true,
  })

  const rows = held.flatMap(({ pair, balance }, i) => {
    const [t0, t1, reserves, supply, lpDecimals] = stateResp.slice(i * 5, i * 5 + 5)
    // Without the two token addresses there is no /remove link to offer.
    if (t0.status !== 'success' || t1.status !== 'success') return []
    const [reserve0, reserve1] = reserves.status === 'success' ? (reserves.result as readonly [bigint, bigint, number]) : [0n, 0n]
    return [
      {
        pair,
        balance,
        token0: t0.result as string,
        token1: t1.result as string,
        reserve0,
        reserve1,
        totalSupply: supply.status === 'success' ? (supply.result as bigint) : 0n,
        lpDecimals: lpDecimals.status === 'success' ? Number(lpDecimals.result) : 18,
      },
    ]
  })
  if (rows.length === 0) return []

  const tokens = Array.from(new Set(rows.flatMap((r) => [r.token0.toLowerCase(), r.token1.toLowerCase()])))
  const tokenResp = await client.multicall({
    contracts: tokens.flatMap((address) => [
      { address: address as `0x${string}`, abi: ERC20_ABI, functionName: 'symbol' as const },
      { address: address as `0x${string}`, abi: ERC20_ABI, functionName: 'decimals' as const },
    ]),
    multicallAddress: MULTICALL3,
    allowFailure: true,
  })
  const tokenMeta = new Map<string, { symbol: string; decimals: number }>()
  tokens.forEach((address, i) => {
    const [symbol, decimals] = tokenResp.slice(i * 2, i * 2 + 2)
    tokenMeta.set(address, {
      symbol: symbol.status === 'success' ? String(symbol.result) : `${address.slice(0, 6)}…`,
      decimals: decimals.status === 'success' ? Number(decimals.result) : 18,
    })
  })

  return rows.map((r) => {
    const meta0 = tokenMeta.get(r.token0.toLowerCase())!
    const meta1 = tokenMeta.get(r.token1.toLowerCase())!
    const owed = (reserve: bigint) => (r.totalSupply > 0n ? (reserve * r.balance) / r.totalSupply : 0n)
    return {
      chainId,
      pairAddress: r.pair,
      token0: { address: r.token0, ...meta0 },
      token1: { address: r.token1, ...meta1 },
      lpBalance: formatUnits(r.balance, r.lpDecimals),
      share: ratio(r.balance, r.totalSupply),
      amount0: formatUnits(owed(r.reserve0), meta0.decimals),
      amount1: formatUnits(owed(r.reserve1), meta1.decimals),
    }
  })
}

export function useArchivedV2Positions(): {
  positions: ArchivedV2Position[]
  isLoading: boolean
  /** Chains whose read failed — their positions are unknown, not absent. */
  failedChainIds: number[]
} {
  const { account } = useActiveWeb3React()
  const accountLower = account?.toLowerCase()
  const queries = useQueries({
    queries: ARCHIVED_V2_CHAINS.map((chainId) => ({
      queryKey: ['portfolio', 'archivedV2', chainId, accountLower],
      queryFn: () => fetchArchivedV2Positions(chainId, accountLower!),
      enabled: !!accountLower,
      staleTime: 5 * 60_000,
      gcTime: 30 * 60_000,
      refetchInterval: false as const,
      refetchOnWindowFocus: true,
      retry: 1,
    })),
  })
  return {
    positions: queries.flatMap((q) => q.data ?? []),
    isLoading: queries.some((q) => q.isLoading),
    failedChainIds: ARCHIVED_V2_CHAINS.filter((_, i) => !!queries[i]?.error),
  }
}
