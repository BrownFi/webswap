import { decodeAbiParameters, type Address, type Hex, type PublicClient } from 'viem'
import { configAbi } from './abis'
import type { V4Deployment } from './addresses'

/**
 * A pool's oracle descriptor (BFV4Types.OracleConfig), read from the chain.
 *
 * Config.oracleData(oracleId) is the address of a data contract whose runtime code
 * is 0x00 followed by abi.encode(OracleConfig) (BFV4Descriptor.sol). The descriptor
 * is immutable — a pool changes oracle by switching to another oracleId — so it can
 * be cached forever per id.
 */
const FEED_POLICY = [
  { name: 'heartbeat', type: 'uint64' },
  { name: 'maxPriceAge', type: 'uint64' },
  { name: 'maxConfRatio', type: 'uint32' },
  { name: 'lagAllowance', type: 'uint32' },
] as const

const ORACLE_CONFIG = [
  {
    type: 'tuple',
    components: [
      {
        name: 'sources',
        type: 'tuple[4]',
        components: [
          { name: 'class', type: 'uint8' },
          { name: 'weight', type: 'uint32' },
          { name: 'reader', type: 'address' },
          { name: 'sourceRef', type: 'bytes32' },
          { name: 'minLiquidityUsdWad', type: 'uint256' },
          {
            name: 'feed',
            type: 'tuple',
            components: [
              { name: 'adapter', type: 'address' },
              { name: 'base', type: 'address' },
              { name: 'quote', type: 'address' },
              { name: 'mode', type: 'uint8' },
              { name: 'primaryRef', type: 'bytes32' },
              { name: 'quoteUsdRef', type: 'bytes32' },
              { name: 'primaryPolicy', type: 'tuple', components: FEED_POLICY },
              { name: 'quoteUsdPolicy', type: 'tuple', components: FEED_POLICY },
            ],
          },
        ],
      },
      { name: 'minFeedWeight', type: 'uint32' },
      { name: 'feedDisThreshold', type: 'uint32' },
      { name: 'minFeedCount', type: 'uint8' },
    ],
  },
] as const

/** Source classes of BFV4Oracle: 0 = empty slot, 1 = price feed, 2 = AMM TWAP reader, 3 = AMM spot reader. */
export const V4_SOURCE_CLASS = { EMPTY: 0, FEED: 1, AMM_TWAP: 2, AMM_SPOT: 3 } as const

// OracleConfig is a static tuple of 79 words; the data contract prefixes one 0x00 byte.
const DESCRIPTOR_BYTES = 79 * 32
const ZERO_REF = `0x${'00'.repeat(32)}`

export type V4OracleConfig = ReturnType<typeof decodeV4OracleDescriptor>

/** Decode the runtime code of an oracle data contract. */
export function decodeV4OracleDescriptor(code: Hex) {
  if (code.length !== 2 + 2 * (DESCRIPTOR_BYTES + 1) || !code.startsWith('0x00')) {
    throw new Error('V4: not an oracle descriptor')
  }
  return decodeAbiParameters(ORACLE_CONFIG, `0x${code.slice(4)}`)[0]
}

export interface V4OracleFeeds {
  /** Distinct price-feed ids (Pyth ids on the RC1 deployment) the pool's price is built from. */
  feedIds: Hex[]
  /** Shortest maxPriceAge (seconds) among those feeds: older stored prices revert StaleFeed. */
  maxPriceAge: number
  /** AMM readers (TWAP/spot) that also feed the reference price — no update payload exists for these. */
  ammSources: { class: number; reader: Address; sourceRef: Hex }[]
}

/** The feeds a pool needs fresh, taken from its descriptor. */
export function v4OracleFeeds(config: V4OracleConfig): V4OracleFeeds {
  const feedIds = new Set<Hex>()
  const ages: number[] = []
  const ammSources: V4OracleFeeds['ammSources'] = []
  for (const source of config.sources) {
    if (source.class === V4_SOURCE_CLASS.FEED) {
      feedIds.add(source.feed.primaryRef.toLowerCase() as Hex)
      ages.push(Number(source.feed.primaryPolicy.maxPriceAge))
      if (source.feed.quoteUsdRef !== ZERO_REF) {
        feedIds.add(source.feed.quoteUsdRef.toLowerCase() as Hex)
        ages.push(Number(source.feed.quoteUsdPolicy.maxPriceAge))
      }
    } else if (source.class !== V4_SOURCE_CLASS.EMPTY) {
      ammSources.push({ class: source.class, reader: source.reader, sourceRef: source.sourceRef })
    }
  }
  return { feedIds: [...feedIds], maxPriceAge: ages.length ? Math.min(...ages) : 0, ammSources }
}

/** Feed modes of BFV4Oracle: 1 = primary feed prices base in quote, 2 = primary feed prices base in USD. */
export const V4_FEED_MODE = { PAIR: 1, USD: 2 } as const

/**
 * USD prices of a pool's base and quote token, from its first price-feed source and
 * a feed-id → price map (pyth.ts parseV4PythPrices). Display only (TVL, position
 * value, price impact) — the contracts compute their own reference price.
 * A side is undefined when its feed is missing from `prices`.
 */
export function v4PoolUsdPrices(
  config: V4OracleConfig,
  prices: Record<string, number>,
): { baseUsd: number | undefined; quoteUsd: number | undefined } {
  const source = config.sources.find((s) => s.class === V4_SOURCE_CLASS.FEED)
  if (!source) return { baseUsd: undefined, quoteUsd: undefined }
  const primary = prices[source.feed.primaryRef.toLowerCase()]
  const quoteUsd = source.feed.quoteUsdRef !== ZERO_REF ? prices[source.feed.quoteUsdRef.toLowerCase()] : undefined
  if (source.feed.mode === V4_FEED_MODE.USD) return { baseUsd: primary, quoteUsd }
  // PAIR mode: primary is base priced in quote.
  return { baseUsd: primary !== undefined && quoteUsd !== undefined ? primary * quoteUsd : undefined, quoteUsd }
}

const descriptorCache = new Map<string, Promise<V4OracleConfig>>()

/** Read and decode the descriptor for an oracleId. Cached per (chain, config, id); failures are not cached. */
export function fetchV4OracleConfig(
  client: Pick<PublicClient, 'readContract' | 'getCode'>,
  deployment: V4Deployment,
  oracleId: Hex,
): Promise<V4OracleConfig> {
  const key = `${deployment.chainId}:${deployment.config}:${oracleId}`.toLowerCase()
  const cached = descriptorCache.get(key)
  if (cached) return cached
  const promise = (async () => {
    const pointer = await client.readContract({
      address: deployment.config,
      abi: configAbi,
      functionName: 'oracleData',
      args: [oracleId],
    })
    const code = await client.getCode({ address: pointer })
    if (!code) throw new Error(`V4: oracle ${oracleId} is not registered`)
    return decodeV4OracleDescriptor(code)
  })()
  descriptorCache.set(key, promise)
  promise.catch(() => descriptorCache.delete(key))
  return promise
}
