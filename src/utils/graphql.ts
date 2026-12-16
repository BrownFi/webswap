import { ChainId } from '@brownfi/sdk'
import { VERSION, isV3Like, isV4, v3UseIndexer } from 'lib/sdk/constants/addresses'

export const graphqlFetcher = async ({
  operationName,
  query,
  variables,
}: {
  operationName: string
  query: string
  // `variables.version` says which protocol version is asked about. Only V3 has an
  // indexer (/indexer/v3); every other version gets "no data" without a request.
  // Both `chainId` and `version` are stripped before send.
  variables: object
}) => {
  const { chainId, version, ...restVar } = variables as { chainId: number; version?: number }
  // No V3 indexer for this chain (V3_USE_INDEXER off, e.g. Base until the
  // BE configures chainId 8453) → the endpoint answers HTTP 500 for every call.
  // Short-circuit here rather than per-hook: pool list and pool detail each fan out
  // a handful of V3 queries (pair, pair-account, transactions, chart buckets), and
  // gating them one by one has already let strays through. Those pages read on-chain
  // on these chains anyway, so returning no data is the correct answer — and it
  // matches the `res.data ?? null` contract every caller already handles.
  if (isV3Like(version) && !v3UseIndexer(chainId, version)) return null
  // BrownFi V4 has no indexer at all (pools are read on-chain, hooks/useV4PairStats).
  // Same answer as above, for the same reason: charts, pair-account and history
  // queries of the shared pool screens get "no data" instead of hitting /indexer.
  if (isV4(version)) return null
  // BrownFi V1/V2 are archived: their indexer (VITE_API_URL/indexer, no /v3) answers
  // HTTP 500 on every chain. Nothing may be sent there — a missing or unknown
  // version included, since that is where such a query used to be routed. Callers
  // already handle null ("no data"); V2 screens show an archived state and read
  // LP balances on-chain instead.
  if (!isV3Like(version)) return null
  if (chainId !== ChainId.BERA_MAINNET) {
    query = query.replace(/stakeLP/g, '')
  }
  // Indexer routing per (chain, version):
  // - V3: VITE_API_URL/indexer/v3 (BE multi-chain indexer), unless
  //   VITE_INDEXER_V3_URL is set — an optional Bera override pointing at the
  //   Goldsky subgraph for the v3-final factory 0x6Ccf36d3.
  const V3_INDEXER_OVERRIDE: Record<number, string | undefined> = {
    [ChainId.BERA_MAINNET]: import.meta.env.VITE_INDEXER_V3_URL,
  }
  const override = version === VERSION.V3 ? V3_INDEXER_OVERRIDE[chainId] : undefined
  const useOverride = !!override && v3UseIndexer(chainId, version)
  const url = useOverride
    ? override
    : `${import.meta.env.VITE_API_URL}/indexer/v3?chainId=${chainId}`
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 10_000)
  try {
    // Indexer is a public read-only GraphQL endpoint — no cookies, no auth.
    // `credentials: 'include'` would trigger the credentials-CORS rule against
    // the API's `Access-Control-Allow-Origin: *` (forbidden combo), causing
    // intermittent failures depending on whether any cookies were set for
    // api.brownfi.io. Omitting credentials makes behavior deterministic.
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ operationName, query, variables: restVar }),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const res = await response.json()
    if (Array.isArray(res.errors) && res.errors.length > 0) {
      throw new Error(res.errors.map((error: { message?: string }) => error.message ?? 'GraphQL request failed').join('; '))
    }
    return res.data ?? null
  } finally {
    clearTimeout(timeoutId)
  }
}
