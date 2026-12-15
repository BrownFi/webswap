import type { Hex, PublicClient } from 'viem'
import { buildPythUpdatesUrl, normalizePythUpdateData } from '../constants/pyth'
import { pythAbi } from './abis'
import type { V4Deployment } from './addresses'
import { fetchV4OracleConfig, v4OracleFeeds } from './oracle'

/**
 * Pyth price updates for the V4 Router.
 *
 * How V4 takes prices (BFV4Router._updatePyth) — and how that differs from V3:
 *
 *  - The argument is a real `bytes[] updateData`, passed as-is. V3 routers take ONE
 *    `bytes` holding abi.encode(bytes[]) (see contract/swap.ts buildSwapUpdateData);
 *    do not wrap it here.
 *  - The Router is payable and requires msg.value to equal Pyth.getUpdateFee(updateData)
 *    EXACTLY — one wei more or less reverts InvalidPythFee. V3 routers pay Pyth from
 *    their own balance and the FE sends no value for it.
 *  - An empty array is allowed, with msg.value 0. Then nothing is pushed and the
 *    stored prices must already be fresh, or the pool reverts StaleFeed.
 *  - Only exactInput / exactOutput / addLiquidity take an update. The quote methods
 *    and the Lens previews take none: see quotes.ts for how a quote gets fresh prices.
 *
 * Which feeds: every feed in the pool's oracle descriptor (oracle.ts). On the RC1
 * WETH/USDC oracle that is ETH/USD and USDC/USD, both with a 3,700 s max age.
 */
export interface V4PythUpdate {
  /** Signed update payloads, one `bytes` per entry — the Router's `updateData` argument. */
  updateData: Hex[]
  /** Pyth.getUpdateFee(updateData): the exact msg.value for the Router call. 0 when updateData is empty. */
  fee: bigint
  feedIds: Hex[]
}

/** Fetch the latest signed payloads for these feeds from the off-chain price source (BE proxy on OP). */
export async function fetchV4PythUpdateData(
  chainId: number,
  feedIds: readonly Hex[],
  fetcher: typeof fetch = fetch,
): Promise<Hex[]> {
  if (feedIds.length === 0) return []
  const response = await fetcher(buildPythUpdatesUrl(chainId, [...feedIds]).toString())
  if (!response.ok) throw new Error(`Pyth API error: HTTP ${response.status}`)
  const json = (await response.json()) as { binary?: { data?: unknown } }
  const updateData = normalizePythUpdateData(json.binary?.data)
  // An empty answer must not silently turn into "send no update": the transaction
  // would then run on stale stored prices and revert on-chain instead of here.
  if (updateData.length === 0) throw new Error('Pyth API returned no update data')
  return updateData
}

/** The fee the Router must be sent for this payload. Empty payload → 0 without an RPC call. */
export async function readV4PythUpdateFee(
  client: Pick<PublicClient, 'readContract'>,
  deployment: V4Deployment,
  updateData: readonly Hex[],
): Promise<bigint> {
  if (updateData.length === 0) return 0n
  return client.readContract({
    address: deployment.pyth,
    abi: pythAbi,
    functionName: 'getUpdateFee',
    args: [updateData],
  })
}

/** Signed payloads + exact fee for a set of feeds. */
export async function fetchV4PythUpdate(
  client: Pick<PublicClient, 'readContract'>,
  deployment: V4Deployment,
  feedIds: readonly Hex[],
  fetcher: typeof fetch = fetch,
): Promise<V4PythUpdate> {
  const updateData = await fetchV4PythUpdateData(deployment.chainId, feedIds, fetcher)
  const fee = await readV4PythUpdateFee(client, deployment, updateData)
  return { updateData, fee, feedIds: [...feedIds] }
}

/** Signed payloads + exact fee for every feed of a pool's oracle (PoolView.oracleId). */
export async function fetchV4PoolPythUpdate(
  client: Pick<PublicClient, 'readContract' | 'getCode'>,
  deployment: V4Deployment,
  oracleId: Hex,
  fetcher: typeof fetch = fetch,
): Promise<V4PythUpdate> {
  const { feedIds } = v4OracleFeeds(await fetchV4OracleConfig(client, deployment, oracleId))
  return fetchV4PythUpdate(client, deployment, feedIds, fetcher)
}
