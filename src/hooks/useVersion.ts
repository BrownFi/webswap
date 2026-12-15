import { useMemo, useState } from 'react'
import { ChainId, Pair } from '@brownfi/sdk'
import { useDispatch, useSelector } from 'react-redux'
import { switchVersion, versionSelector } from 'state/versionSlice'
import { useLocation } from 'react-router-dom'
import { isMainnet, isV3Enabled } from 'connectors'
import { ROUTER_ADDRESS, ROUTER_ADDRESS_V1, isV3Like, isV4, routerV3Gen, hasV3, VERSION, slugToVersion } from 'lib/sdk/constants/addresses'
import { isV4OnlyChain } from 'lib/sdk/v4/addresses'

export function useVersion({ chainId, pair }: { chainId: number | undefined | null; pair?: Pair | undefined | null }) {
  const location = useLocation()
  const dispatch = useDispatch()

  const { version: appVersion } = useSelector(versionSelector)
  const [stableVersion] = useState(() => appVersion)

  const isTest = useMemo(() => {
    const data: { test?: string } = Object.fromEntries(new URLSearchParams(location.search).entries())
    return !!data.test
  }, [location.search])

  // Explicit `?v=` slug from the URL takes precedence over the Redux toggle, so a
  // V2 pool link (e.g. from Portfolio/Pool list) opens as V2 even when the header
  // toggle is on V3. No `?v=` (most pages) → undefined → falls back to the toggle.
  const urlVersion = useMemo(() => slugToVersion(new URLSearchParams(location.search).get('v')), [location.search])

  const [version, isDisabled] = useMemo(() => {
    // V4-only chains (OP Mainnet, the V4 RC1 trial) are LOCKED to V4, before every
    // other rule: V4 reads the chain directly, so neither the mainnet lock list nor
    // the indexer capability below applies. The V2 address maps still carry a
    // retired OP entry, which is why this cannot be derived from "has no V2 router"
    // the way the Robinhood rule below is.
    if (isV4OnlyChain(chainId)) return [VERSION.V4, true]
    // Effective selection: an explicit URL `?v=` slug wins over the stored toggle.
    // V4 exists only on the V4-only chains handled above, so a V4 selection here is
    // an old `?v=4` link (V3's raw number before the renumbering) or a toggle value
    // carried over from OP: resolve it to V3 where V3 is deployed, else V2.
    const requested = urlVersion ?? stableVersion
    const selected = isV4(requested) ? (hasV3(chainId ?? undefined) ? VERSION.V3 : VERSION.V2) : requested
    // Robinhood (and any future V3-only chain) has NO V2 deployment — it lives only
    // in the V3 maps, not ROUTER_ADDRESS. Force V3 and LOCK the
    // toggle so a stale/default V2 selection can't resolve to a non-existent V2 here.
    if (hasV3(chainId ?? undefined) && !ROUTER_ADDRESS[chainId as number]) {
      return [VERSION.V3, true]
    }
    // V3 not available when API doesn't support /indexer/v3 (prod API today).
    // Mainnet keeps its per-chain lock list because the V1 chains (Viction,
    // U2U) live on mainnet only.
    if (isMainnet) {
      if ([ChainId.VICTION_MAINNET, ChainId.U2U_MAINNET].includes(chainId as number)) {
        return [1, true]
      }
      // Chains with V3 deployed honor the V2 / V3 toggle on
      // production; any other stored selection falls back to V2. (This is what
      // makes the V3 release selectable — previously every mainnet
      // chain was locked to V2.)
      if (hasV3(chainId ?? undefined)) {
        return [selected === VERSION.V3 ? VERSION.V3 : 2, false]
      }
      // Remaining mainnet chains are V2-only (no V3 deployment).
      if (
        [
          ChainId.BSC_MAINNET,
          ChainId.SEI_MAINNET,
          ChainId.MONAD,
          ChainId.ARBITRUM_SEPOLIA,
          ChainId.SEPOLIA,
        ].includes(chainId as number)
      ) {
        return [2, true]
      }
      return [2, false]
    }
    // Non-mainnet env (beta/testnet). If the API doesn't have V3 (e.g. beta
    // deployment pointing at prod API), force V2 to prevent /indexer/v3
    // 404s. Otherwise honour the effective selection (URL slug or stored toggle).
    if (!isV3Enabled) return [2, true]
    const selectedVersion = selected
    if (selectedVersion === 1 && !ROUTER_ADDRESS_V1[chainId as number]) return [2, false]
    if (isV3Like(selectedVersion) && !routerV3Gen(selectedVersion)[chainId as number]) return [2, false]
    // A stored or URL selection that is not a live version (an unknown number)
    // has no toggle entry, so fall back to V2.
    if (selectedVersion !== 1 && selectedVersion !== VERSION.V2 && !isV3Like(selectedVersion)) return [2, false]
    return [selectedVersion, false]
  }, [chainId, stableVersion, urlVersion])

  const dispatchSwitchVersion = (version: number) => {
    dispatch(switchVersion(version))
  }

  const isBeta = useMemo(() => {
    // Pairs that have graduated out of "beta" — promoted production pools.
    // Addresses are normalized to lowercase for case-insensitive comparison;
    // pair addresses arrive in mixed casing depending on source (CREATE2,
    // checksum, indexer, URL param), and the previous `Array.includes` check
    // was silently case-sensitive — same pair was beta on the list but not on
    // the detail page (or vice-versa) depending on which path built it.
    const promoted = new Set([
      // Bera Mainnet
      '0xd932c344e21ef6c3a94971bf4d4cc71304e2a66c', // WBERA/HONEY
      '0xd57da672354905b9e42df077df77e554dc5fd1cc', // USDC.e/WBERA
      '0x8ad2af4375245a260ee13ad5ffa7a8cd14ecbb99', // WETH/HONEY
      '0x85061aa68f32b9176784dbd57a2a3d17e6f88ac9', // WETH/WBERA
      '0xdc33131c0ddfd4f551879fbf20449975f1be6f97', // WBTC/WETH
      '0xc118dfd4ceeea0a10c79aea77921baebe9b259a5', // WBTC/HONEY
      '0x1c84a73ed3918ea5ca18564a8206a28119082d9f', // WBTC/WBERA
      '0xfc5b86437a50e9b4ae0f20ef9b50f8d79b053121', // WBERA/LBGT
      // Base Mainnet
      '0xdc46421b43688fddbb6030aae761385782e84905', // WETH/USDC
      // Hyper EVM Mainnet
      '0x122524e1c403739bd33ec54d606ddc287117b0a6', // WHYPE/USDT
      '0x73f341882dba17841d268d10c968855672f99000', // WHYPE/UETH
      '0x4aec17532b4cb741b515e5bd4d031390a3d82318', // WHYPE/UBTC
      '0xcc920076d4dc3eea5ca173414ab9135963b00f67', // WHYPE/USDC
      // LINEA Mainnet
      '0xa87e2c65f2b79164bab690ec6808431d8c419598', // USDC/WETH
      '0xec029ced99314ff39d59a121b60adfd1fdde4604', // USDC/LINEA
      '0xafdbf57c83c55b1813a140b087c502d47fb469a4', // USDT/WETH
      '0xa3805eb1b8fad35c2cfc6c148073493f316e3489', // LINEA/WETH
      '0x679e84fb0b5f922aaaa9e1d06cb044110a603852', // WBTC/WETH
      '0x4ede02365c2564422ff3fc297000fab082453d7c', // USDC/USDT
      // Arbitrum Mainnet
      '0x9106eef158990574f13ff631b730d5bf16d99139', // WETH/USDC
      '0xca138f5755225d887655b30961e1e3d8c2010a0f', // WETH/USDT
    ])
    const pairAddr = pair?.liquidityToken.address?.toLowerCase()
    const isPromoted = pairAddr ? promoted.has(pairAddr) : false

    return (version === 2 || isV3Like(version) || isV4(version)) && !isPromoted
  }, [pair?.liquidityToken.address, version])

  const enableGraphQL = useMemo(() => {
    // V2 indexer chains are listed explicitly because not every V2 deployment
    // also has an indexer. V3 follows a simpler rule: any chain with a V3
    // router has a V3 indexer (router + indexer ship together), so we derive
    // from the address map directly. Adding a chain to ROUTER_ADDRESS_V3
    // unlocks both contract calls and indexer queries.
    const v2Chains = [
      ChainId.BERA_MAINNET,
      ChainId.ARBITRUM_MAINNET,
      ChainId.BASE_MAINNET,
      ChainId.BSC_MAINNET,
      ChainId.HYPER_EVM,
      ChainId.LINEA_MAINNET,
      ChainId.SEI_MAINNET,
      ChainId.MONAD,
    ]
    if (version === 2) return v2Chains.includes(chainId as number)
    if (isV3Like(version)) return !!routerV3Gen(version)[chainId as number]
    // V4 has no indexer: pools and quotes are read on-chain (hooks/v4).
    return false
  }, [chainId, version])

  return {
    isTest,
    isBeta,
    enableGraphQL,
    version,
    appVersion,
    isDisabled,
    switchVersion: dispatchSwitchVersion,
  }
}
