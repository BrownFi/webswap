// Competitor (rival DEX) comparison data, keyed per chain. The pool list and
// pool detail show a side-by-side of our pool vs the dominant competitor on the
// same chain — Kodiak (Bera), Project X (HyperEVM), Uniswap (Arbitrum),
// Etherex (Linea). See getCompetitor.
import { ChainId } from '@brownfi/sdk'
import { fetchKodiakPairMap } from './kodiakService'
import { fetchProjectXPairMap } from './projectXService'
import { fetchUniswapPairMap, fetchUniswapRobinhoodPairMap } from './uniswapService'
import { fetchEtherexPairMap } from './etherexService'
import { CompetitorPairData, CompetitorReference, competitorPairKey } from './competitorTypes'
export type { CompetitorPairData, CompetitorReference } from './competitorTypes'
export { competitorPairKey } from './competitorTypes'

export function competitorReferences(data: CompetitorPairData): CompetitorReference[] {
  return data.references?.length
    ? data.references
    : [{ version: 'V3', feeTier: data.feeTier, tvlUSD: data.tvlUSD, vol24hUSD: data.vol24hUSD, fees24hUSD: data.fees24hUSD }]
}

export function competitorBestReference(data: CompetitorPairData): CompetitorReference {
  return competitorReferences(data).reduce((best, reference) => (reference.vol24hUSD > best.vol24hUSD ? reference : best))
}

// Berachain token addresses used by the reference-pair overrides below.
const BERA_DOLO = '0x0F81001eF0A83ecCE5ccebf63EB302c70a39a654'
const BERA_HONEY = '0xFCBD14DC51f0A4d49d5E53C2E0950e0bC26d0Dce'
const BERA_WBERA = '0x6969696969696969696969696969696969696969'
const ROBINHOOD_CASHCAT = '0x020bfC650A365f8BB26819deAAbF3E21291018b4'
const ROBINHOOD_USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168'
const ROBINHOOD_WETH = '0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73'

// Reference-pair overrides. For a few of our pools the natural same-pair match
// on the competitor DEX is a near-dead pool (negligible TVL/volume), so the
// side-by-side comparison is meaningless. Point those at a more-liquid related
// pair on the same competitor instead. Keyed per chain by OUR pool's pair key →
// the competitor pair key to look up in its place.
const REFERENCE_PAIR_OVERRIDES: Partial<Record<number, Record<string, string>>> = {
  [ChainId.BERA_MAINNET]: {
    // Kodiak's DOLO/HONEY pool is dead (~$59 TVL, $0 24h vol). Reference the
    // active DOLO/WBERA pool instead (~$128k TVL, ~$9.5k 24h vol).
    [competitorPairKey(BERA_DOLO, BERA_HONEY)]: competitorPairKey(BERA_DOLO, BERA_WBERA),
  },
  [ChainId.ROBINHOOD_MAINNET]: {
    [competitorPairKey(ROBINHOOD_CASHCAT, ROBINHOOD_USDG)]: competitorPairKey(ROBINHOOD_CASHCAT, ROBINHOOD_WETH),
  },
}

// Competitor-map lookup key for one of OUR pools: the pair key, unless a
// per-chain override redirects it to a different competitor pair.
export function competitorLookupKey(chainId: number, a: string, b: string): string {
  const key = competitorPairKey(a, b)
  return REFERENCE_PAIR_OVERRIDES[chainId]?.[key] ?? key
}

export interface CompetitorConfig {
  // Display name shown in the column headers / comparison card.
  name: string
  // React Query cache key — shared between the list and detail pages.
  queryKey: string
  // Fetches the competitor's pools and returns a pair-keyed map.
  fetch: () => Promise<Record<string, CompetitorPairData>>
}

// Returns the competitor config for a chain, or undefined where we have none.
export function getCompetitor(chainId: number): CompetitorConfig | undefined {
  switch (chainId) {
    case ChainId.BERA_MAINNET:
      return { name: 'Kodiak', queryKey: 'kodiakPairMap', fetch: fetchKodiakPairMap }
    case ChainId.HYPER_EVM:
      return { name: 'Project X', queryKey: 'projectXPairMap', fetch: fetchProjectXPairMap }
    case ChainId.ARBITRUM_MAINNET:
      return { name: 'Uniswap', queryKey: 'uniswapPairMap', fetch: fetchUniswapPairMap }
    case ChainId.OP_MAINNET:
      // BrownFi V4 pools on OP against the top Uniswap V3 pool of the same pair — the
      // same explore-pools query as Arbitrum, asked for OPTIMISM.
      return { name: 'Uniswap', queryKey: 'uniswapOptimismPairMap', fetch: () => fetchUniswapPairMap('OPTIMISM') }
    case ChainId.LINEA_MAINNET:
      return { name: 'Etherex', queryKey: 'etherexPairMap', fetch: fetchEtherexPairMap }
    case ChainId.ROBINHOOD_MAINNET:
      // Uniswap V4 on Robinhood (V3 is empty there) — see fetchUniswapRobinhoodPairMap.
      return { name: 'Uniswap', queryKey: 'uniswapRobinhoodPairMap:v2', fetch: fetchUniswapRobinhoodPairMap }
    default:
      return undefined
  }
}
