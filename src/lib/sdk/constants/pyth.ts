import { ChainId } from './chainId'

// Off-chain Pyth price source, resolved PER CHAIN. Most chains fetch the public Pyth
// Hermes endpoint directly. Berachain and Robinhood Chain use BrownFi's BE proxy (Manh) which
// re-exposes the SAME `pyth/v2/updates/price/latest` response shape (binary.data hex +
// parsed[].price), so every caller parses the result identically regardless of source.
//
// The BE proxy is served on the same host as the indexer (VITE_API_URL): api.brownfi.io
// on prod, beta-api on beta, dev-api on dev — all expose /pyth/v2/updates/price/latest.
// Deriving from VITE_API_URL keeps each chain on the right host per environment.
// Chains where the FE must NOT send a Pyth update blob: the router's oracle is
// keeper-fed on-chain, so every updateData argument is the empty bytes '0x' (per
// Chester, 2026-10-09). These chains still USE Pyth — factory.priceFeedIds holds
// the canonical Pyth feed ids and router.PYTH() serves the prices — so feed-id
// lookups and off-chain Hermes price reads (USD display) stay enabled; only the
// in-tx update is dropped, because pushing a blob the keeper already owns is
// redundant (and the custom oracle rejects it).
// Robinhood joined 2026-11-20: prices are read on-chain, so the FE stops sending
// the blob there too (team request). Verified via eth_call the same day: every live
// RBH pool quotes with '0x' and WETH/USDG addLiquidity succeeds with '0x'. Caveat:
// a token whose feed the keeper does not push (MSFT/TSLA were ~54 days old) now
// reverts StalePrice instead of being refreshed by the blob.
const EMPTY_UPDATE_DATA_CHAINS = new Set<number>([ChainId.HEMI_MAINNET, ChainId.ROBINHOOD_MAINNET])
export const usesEmptyPythUpdateData = (chainId?: number): boolean =>
  chainId != null && EMPTY_UPDATE_DATA_CHAINS.has(chainId)

const HERMES_UPDATES = 'https://hermes.pyth.network/v2/updates/price/latest'
const API_BASE = (import.meta.env.VITE_API_URL || 'https://api.brownfi.io').replace(/\/$/, '')
const API_PROXY_UPDATES = `${API_BASE}/pyth/v2/updates/price/latest`

/** Base URL for the price-update-blob + parsed-price fetch, for the given chain.
 *  Berachain + Robinhood + Arbitrum + Linea + HyperEVM use BrownFi's BE proxy
 *  (same response shape as Hermes). */
export function pythUpdatesBase(chainId?: number): string {
  return chainId === ChainId.BERA_MAINNET ||
    chainId === ChainId.ROBINHOOD_MAINNET ||
    chainId === ChainId.ARBITRUM_MAINNET ||
    chainId === ChainId.LINEA_MAINNET ||
    chainId === ChainId.HYPER_EVM ||
    // Hemi never sends an update blob (see usesEmptyPythUpdateData), but its feed
    // ids are still read off-chain for USD display — and the public Hermes host
    // started answering 401 to our egress, so use the proxy here too.
    chainId === ChainId.HEMI_MAINNET ||
    // OP Mainnet (BrownFi V4): the Router pushes a real signed update on every
    // swap/add, so the blob is required. Public Hermes answers 401 here as well;
    // the proxy serves the ETH/USD + USDC/USD ids on api and beta-api (2026-12-15).
    chainId === ChainId.OP_MAINNET
    ? API_PROXY_UPDATES
    : HERMES_UPDATES
}

/**
 * Build the `updates/price/latest` URL (encoding=hex + the feed ids) for a chain.
 * Returns a URL so callers can `.toString()` / fetch it. Same params + response on
 * every source, so the only per-chain difference is the host/path.
 */
export function buildPythUpdatesUrl(chainId: number | undefined, feedIds: string[]): URL {
  const url = new URL(`${pythUpdatesBase(chainId)}?encoding=hex`)
  feedIds.forEach((id) => url.searchParams.append('ids[]', id))
  return url
}

/** Normalize BE/Hermes hex payloads and discard feeds with no update payload. */
export function normalizePythUpdateData(data: unknown): `0x${string}`[] {
  if (!Array.isArray(data)) return []
  return data
    .filter((value): value is string => typeof value === 'string' && value.replace(/^0x/i, '').length > 0)
    .map((value) => `0x${value.replace(/^0x/i, '')}` as `0x${string}`)
}
