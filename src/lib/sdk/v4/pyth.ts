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
  /** USD price per feed id (lowercase), from the same response as the payloads. Display only. */
  prices: Record<string, number>
}

/** Signed payloads and the parsed prices they carry. */
export interface V4PythLatest {
  updateData: Hex[]
  prices: Record<string, number>
}

interface ParsedPrice {
  id?: string
  price?: { price?: string | number; expo?: number }
}

/** Feed id (lowercase, 0x-prefixed) → price as a plain number, from the response's `parsed` array. */
export function parseV4PythPrices(parsed: unknown): Record<string, number> {
  const prices: Record<string, number> = {}
  if (!Array.isArray(parsed)) return prices
  for (const entry of parsed as ParsedPrice[]) {
    const raw = Number(entry?.price?.price)
    const expo = Number(entry?.price?.expo)
    if (!entry?.id || !Number.isFinite(raw) || !Number.isFinite(expo) || raw <= 0) continue
    prices[`0x${entry.id.replace(/^0x/i, '').toLowerCase()}`] = raw * 10 ** expo
  }
  return prices
}

/** Fetch the latest signed payloads (and parsed prices) for these feeds from the off-chain price source (BE proxy on OP). */
export async function fetchV4PythLatest(
  chainId: number,
  feedIds: readonly Hex[],
  fetcher: typeof fetch = fetch,
): Promise<V4PythLatest> {
  if (feedIds.length === 0) return { updateData: [], prices: {} }
  const response = await fetcher(buildPythUpdatesUrl(chainId, [...feedIds]).toString())
  if (!response.ok) throw new Error(`Pyth API error: HTTP ${response.status}`)
  const json = (await response.json()) as { binary?: { data?: unknown }; parsed?: unknown }
  const updateData = normalizePythUpdateData(json.binary?.data)
  // An empty answer must not silently turn into "send no update": the transaction
  // would then run on stale stored prices and revert on-chain instead of here.
  if (updateData.length === 0) throw new Error('Pyth API returned no update data')
  return { updateData, prices: parseV4PythPrices(json.parsed) }
}

/** Only the signed payloads — the Router's `updateData` argument. */
export async function fetchV4PythUpdateData(
  chainId: number,
  feedIds: readonly Hex[],
  fetcher: typeof fetch = fetch,
): Promise<Hex[]> {
  return (await fetchV4PythLatest(chainId, feedIds, fetcher)).updateData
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
  const { updateData, prices } = await fetchV4PythLatest(deployment.chainId, feedIds, fetcher)
  const fee = await readV4PythUpdateFee(client, deployment, updateData)
  return { updateData, fee, feedIds: [...feedIds], prices }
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
