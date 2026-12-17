import { ChainId, Pair, Token, TokenAmount, JSBI } from '@brownfi/sdk'
import { useQuery } from '@tanstack/react-query'
import beraIcon from 'assets/images/w-bera.png'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Settings } from 'react-feather'
import { Address, checksumAddress } from 'viem'

import { CurrencyLogo } from 'components/CurrencyLogo'
import { DoubleCurrencyLogo, DoubleCurrencySymbol } from 'components/DoubleLogo'
import { shouldReverseDisplay } from 'utils/pair'
import { useChainGuard } from 'hooks/useChainGuard'
import { V3ExtraParams } from 'components/pool/V3ExtraParams'
import { PoolCapTags } from 'components/pool/PoolCapTags'
import { isMainnet } from 'connectors'
import { useActiveWeb3React } from 'hooks'
import { useDevStats } from 'hooks/useDevStats'
import { useV3PoolOnChain } from 'hooks/useV3PoolsOnChain'
import { useOracleThresholds } from 'hooks/useOracleThresholds'
import { useVersion } from 'hooks/useVersion'
import { v3UseIndexer as v3UseIndexerFn, isV3Like, isV4, versionLabel, slugToVersion, VERSION } from 'lib/sdk/constants/addresses'
import { useV4PairStats } from 'hooks/useV4PairStats'
import { PrivatePoolTag, V4Params, shortenPoolId } from 'components/pool/V4Params'
import { v4AddPath, v4SwapPath } from 'utils/v4Links'
import { v4LinkTarget, v4PairFromStats } from 'utils/v4PairStats'
import { graphqlFetcher } from 'utils/graphql'
import { PoolBalanceChart } from 'components/pool/PoolBalanceChart'
import { PoolSpreadChart } from 'components/pool/PoolSpreadChart'
import { aprToApy, formatNumber, formatNumberLambda, formatPrice, formatCompactPrice } from 'utils/prices'
import { getEtherscanLink, getTokenMetadataOverride, getTokenSymbol, shortenAddress } from 'utils'
import { unwrappedToken } from 'utils/wrappedCurrency'
import { currencyId } from 'utils/currencyId'
import { PairStats, usePoolStats, computeV3FeeApr } from 'components/PositionCard/usePoolStats'
import QuestionHelper from 'components/QuestionHelper'
import { getRestakers } from 'constants/restakers'
import { competitorBestReference, getCompetitor, competitorLookupKey, CompetitorPairData } from 'services/competitors'
import { useVietnamSwapRestriction } from 'hooks/useVietnamSwapRestriction'

const PairChartTV = lazy(() =>
  import('components/pool/PairChartTV').then((m) => ({ default: m.PairChartTV })),
)

const formatFeeApy = (value: number | undefined): string => {
  if (!value) return '--'
  if (value > 10_000) return '>10k%'
  return `${formatNumberLambda(value, { maximumFractionDigits: 2 })}%`
}

const YourPositionCard = lazy(() =>
  import('components/pool/YourPositionCard').then((m) => ({ default: m.YourPositionCard })),
)
const PairSettingsModal = lazy(() =>
  import('components/PositionCard/PairSettingsModal').then((m) => ({ default: m.PairSettingsModal })),
)
const V4PoolSettingsModal = lazy(() =>
  import('components/PositionCard/V4PoolSettingsModal').then((m) => ({ default: m.V4PoolSettingsModal })),
)

const GET_PAIR = `
  query PairDetail($id: ID!) {
    pair(id: $id) {
      id
      fee
      protocolFee
      feeDay
      totalSupply
      reserve0
      reserve1
      tvl
      apr
      volumeDay
      volume7Day
      updatedAt
      lambda
      k
      token0 { id decimals name price priceFeedId symbol totalSupply }
      token1 { id decimals name price priceFeedId symbol totalSupply }
    }
  }
`

// V3 indexer schema: feeSplit instead of protocolFee, kB+kQ instead of k,
// plus spread/skew/blend config and a uniV2 reference price. Aliased to V2
// field names client-side so the rest of this page stays version-agnostic.
// Used only when v3UseIndexer is true; on-chain hook covers the other case.
const GET_PAIR_V3 = `
  query PairDetailV3($id: ID!) {
    pair(id: $id) {
      id
      fee
      feeSplit
      feeDay
      totalSupply
      reserve0
      reserve1
      tvl
      apr
      volumeDay
      volume7Day
      updatedAt
      lambda
      kB
      kQ
      compress
      sSell
      sBuy
      fixS
      disThreshold
      sBound
      pythWeight
      gamma
      uniV2Price
      lpPrice
      createdAt
      quoteTokenIndex
      token0 { id decimals name price priceFeedId symbol totalSupply }
      token1 { id decimals name price priceFeedId symbol totalSupply }
    }
  }
`

// The detail-page pair row is exactly the shared PairStats shape (V2 + V3
// fields, token0/token1). Alias rather than re-declaring it.
type PairRaw = PairStats


export default function PoolDetail() {
  const { pairAddress, chainId: chainIdParam } = useParams<{ pairAddress: string; chainId: string }>()
  const chainId = Number(chainIdParam)
  const [searchParams] = useSearchParams()
  // The version is resolved by useVersion for the chain IN THE URL: V4 on OP, V3
  // wherever V3 is deployed, V2 only on chains that never got V3.
  const { version } = useVersion({ chainId })
  // BrownFi V2 is archived — its indexer is gone, and this page is built from
  // indexer data. Two ways to land on a V2 pool: an old `?v=v2` link (Portfolio and
  // the pool list used to write them), or any pool on a V2-only chain. Neither is
  // looked up: a V2 pair address means nothing to the V3 indexer, so the honest
  // answer is the archived notice below rather than "Pool not found".
  const archivedV2 = !isV4(version) && (slugToVersion(searchParams.get('v')) === VERSION.V2 || !isV3Like(version))
  // Per-chain V3 indexer toggle. See constants/addresses.ts. Keyed on the
  // resolved version so each version picks its own indexer.
  const v3UseIndexer = v3UseIndexerFn(chainId, version)

  // V3 → indexer or on-chain depending on v3UseIndexer (constants/addresses.ts).
  // Same single-flag pattern as the pool list. V2 is archived: never queried.
  const { data: pairRes, isLoading } = useQuery<{ pair: PairRaw | null }>({
    queryKey: ['pairDetail', chainId, pairAddress, version],
    queryFn: () =>
      graphqlFetcher({
        operationName: isV3Like(version) ? 'PairDetailV3' : 'PairDetail',
        query: isV3Like(version) ? GET_PAIR_V3 : GET_PAIR,
        variables: { chainId, version, id: pairAddress?.toLowerCase() },
      }),
    enabled: !!pairAddress && !!chainId && !archivedV2 && isV3Like(version) && v3UseIndexer,
    staleTime: 60_000,
  })

  const { data: onChainPool, isLoading: isOnChainLoading } = useV3PoolOnChain(
    chainId,
    version,
    pairAddress,
    !archivedV2 && isV3Like(version) && !v3UseIndexer,
  )

  // BrownFi V4: the `:pairAddress` segment is the bytes32 PoolId and there is no
  // indexer — the pool is read on-chain for the chain IN THE URL and adapted to the
  // same PairStats row, so everything below renders exactly as for a V3 pool.
  const v4 = isV4(version)
  const { data: v4Pool, isLoading: isV4Loading } = useV4PairStats(chainId, pairAddress, v4)

  const pairRaw = useMemo(() => {
    if (v4) return v4Pool ?? null
    if (isV3Like(version) && !v3UseIndexer) {
      // V3 on-chain path. Project PairStats onto PairRaw — chart/history
      // fields stay undefined, which downstream components handle.
      if (!onChainPool) return null
      return { ...onChainPool, protocolFee: 0, k: undefined } as unknown as PairRaw
    }
    const p = pairRes?.pair
    if (!p) return null
    if (!isV3Like(version)) return p
    return { ...p, protocolFee: p.protocolFee ?? p.feeSplit ?? 0, k: p.k ?? p.kB }
  }, [pairRes, onChainPool, v4Pool, v4, version])
  const pair = useMemo(() => {
    if (!pairRaw || !chainId) return null
    if (pairRaw.v4) {
      return v4PairFromStats(pairRaw, chainId, (address, symbol) => ({
        symbol: getTokenMetadataOverride(chainId as ChainId, address)?.symbol ?? symbol,
        name: getTokenMetadataOverride(chainId as ChainId, address)?.name,
      }))
    }
    const t0 = pairRaw.token0
    const t1 = pairRaw.token1
    const token0Address = checksumAddress(t0!.id as Address)
    const token1Address = checksumAddress(t1!.id as Address)
    const token0Metadata = getTokenMetadataOverride(chainId as ChainId, token0Address)
    const token1Metadata = getTokenMetadataOverride(chainId as ChainId, token1Address)
    const built = new Pair(
      new TokenAmount(
        new Token(
          chainId,
          token0Address,
          t0!.decimals,
          token0Metadata?.symbol ?? t0?.symbol,
          token0Metadata?.name ?? t0?.name,
        ),
        JSBI.BigInt(Math.round(pairRaw.reserve0 * 10 ** t0!.decimals)),
      ),
      new TokenAmount(
        new Token(
          chainId,
          token1Address,
          t1!.decimals,
          token1Metadata?.symbol ?? t1?.symbol,
          token1Metadata?.name ?? t1?.name,
        ),
        JSBI.BigInt(Math.round(pairRaw.reserve1 * 10 ** t1!.decimals)),
      ),
      version,
    )
    // V3 uses a factory registry rather than CREATE2, so SDK-computed
    // liquidityToken address is wrong. Override with the real pair address
    // so balanceOf reads hit the right contract.
    if (isV3Like(version) && pairAddress) {
      ;(built as any).liquidityToken = new Token(chainId, checksumAddress(pairAddress as Address), 18, 'BF-V3', 'BrownFi V3')
    }
    return built
  }, [pairRaw, chainId, version, pairAddress])

  return (
    <div className="w-full" style={{ maxWidth: '1280px', padding: '0 8px' }}>
      <Link to="/pool" style={{ color: '#978A80', fontFamily: 'Inter', fontSize: '14px', textDecoration: 'none' }}>
        ← Back to pools
      </Link>

      {archivedV2 && (
        <div style={{ padding: '80px 0', textAlign: 'center', color: '#978A80', fontFamily: 'Inter', lineHeight: 1.6 }}>
          <div style={{ color: '#FBFBFD', fontSize: '18px', fontWeight: 600, marginBottom: 8 }}>BrownFi V2 is archived</div>
          This is a V2 pool. V2 pools are no longer listed or routed, and their stats and charts are no longer available.
          <br />
          Still holding V2 LP tokens? They can be withdrawn at any time from{' '}
          <Link to="/portfolio" style={{ color: '#D8A072' }}>
            Portfolio
          </Link>
          .
        </div>
      )}

      {!archivedV2 && (v4 ? isV4Loading : isLoading || (isV3Like(version) && !v3UseIndexer && isOnChainLoading)) && (
        <PoolDetailSkeleton />
      )}

      {!archivedV2 && !(v4 ? isV4Loading : isLoading || (isV3Like(version) && !v3UseIndexer && isOnChainLoading)) && !pair && (
        <div style={{ padding: '80px 0', textAlign: 'center', color: '#978A80', fontFamily: 'Inter' }}>
          Pool not found.
        </div>
      )}

      {!archivedV2 && pair && pairRaw && pairAddress && (
        <PoolDetailInner pair={pair} pairRaw={pairRaw} pairAddress={pairAddress} chainId={chainId} />
      )}
    </div>
  )
}

function PoolDetailInner({
  pair,
  pairRaw,
  pairAddress,
  chainId,
}: {
  pair: Pair
  pairRaw: PairRaw
  pairAddress: string
  chainId: number
}) {
  const { chainId: walletChainId, account } = useActiveWeb3React()
  const { version, isBeta } = useVersion({ chainId, pair })
  const { loading: geoLoading, restricted: swapRestricted } = useVietnamSwapRestriction()
  const hideSwapButton = geoLoading || swapRestricted
  const navigate = useNavigate()
  const location = useLocation()

  // Auto-scroll to the "Pool balances" stat (reserve split) in the stats card on
  // mobile when arriving from the pool list (per Paven — land under the navbar,
  // straight on the pool balances). The list row nav sets
  // `state.scrollToPoolBalance`; we scroll once the stats card has rendered, then
  // clear the flag so a refresh doesn't re-scroll. Desktop is left untouched.
  const poolBalanceRef = useRef<HTMLDivElement>(null)
  const didScrollToBalanceRef = useRef(false)
  useEffect(() => {
    if (didScrollToBalanceRef.current) return
    if (!(location.state as { scrollToPoolBalance?: boolean } | null)?.scrollToPoolBalance) return
    if (typeof window === 'undefined' || window.innerWidth >= 1024) return // lg breakpoint → desktop, skip
    const el = poolBalanceRef.current
    if (!el) return // stats card not mounted yet (waits for data)
    didScrollToBalanceRef.current = true
    // Defer a frame so layout settles before scrolling.
    requestAnimationFrame(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }))
    navigate(location.pathname + location.search, { replace: true, state: {} })
  }, [location, pair, navigate])

  // Chain match check for the action buttons (Add Liquidity, Swap). When
  // wallet ≠ pool chain, the buttons morph to "Switch to {chain}" and call
  // the wallet switch on click, then proceed to the action after success.
  const { matches: walletMatchesPool, targetChainName, switchToTarget, isSwitching } = useChainGuard(chainId)

  // Detect wallet chain CHANGE (not initial mismatch). If user actively
  // switches to a chain that doesn't match this pool, send them to /pool
  // so they can browse pools on the new chain.
  const prevWalletChainRef = useRef(walletChainId)
  useEffect(() => {
    const prev = prevWalletChainRef.current
    prevWalletChainRef.current = walletChainId
    if (prev !== undefined && walletChainId !== undefined && prev !== walletChainId && walletChainId !== chainId) {
      navigate('/pool', { replace: true })
    }
  }, [walletChainId, chainId, navigate])

  const pairStats: PairStats | undefined = pairRaw as unknown as PairStats | undefined
  // BrownFi V4 pool (see PoolDetail above). What differs from a V3 pool on this page:
  // links name the pool by chain + PoolId, the explorer link goes to the Core that
  // holds the pool, the parameter strip lists V4's own parameters, and the
  // indexer-only figures (volume, fees, revenue, APR, charts) have no source.
  const v4 = pairRaw.v4
  const v3Layout = isV3Like(version) || !!v4
  const poolExplorerAddress = v4 ? v4.core : pair.liquidityToken.address
  const poolExplorerLabel = v4 ? `Pool ${shortenPoolId(v4.poolId)}` : `Pair ${shortenAddress(pair.liquidityToken.address)}`
  const poolExplorerTitle = v4
    ? `Pool ${v4.poolId} — view the BrownFi V4 Core ${v4.core} on explorer`
    : `View pair contract ${pair.liquidityToken.address} on explorer`
  // "--" for a figure only an indexer can know.
  const indexed = (value: string) => (v4 ? '--' : value)

  const { tradingFee, volume24h, feeAPR, bgtAPR, merklCampaignApr } = usePoolStats({
    pair,
    pairStats,
    enableFetchDetail: true,
  })

  const devStats = useDevStats({ pair, pairStats, enabled: !isMainnet })
  const [showSettings, setShowSettings] = useState(false)

  // Competitor comparison — chain-specific (Kodiak on Bera, Project X on
  // HyperEVM). Reuses the same cached query as the pool list, then looks up this
  // pair by its token addresses (order-independent).
  const competitor = getCompetitor(chainId)
  const showCompetitor = !!competitor
  const { data: competitorPairMap } = useQuery<Record<string, CompetitorPairData>>({
    queryKey: [competitor?.queryKey ?? 'competitorPairMap'],
    queryFn: () => competitor!.fetch(),
    enabled: showCompetitor,
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
  })
  const competitorData =
    showCompetitor && pairRaw?.token0?.id && pairRaw?.token1?.id
      ? competitorPairMap?.[competitorLookupKey(chainId, pairRaw.token0.id, pairRaw.token1.id)]
      : undefined
  const competitorReference = competitorData ? competitorBestReference(competitorData) : undefined
  const competitorReferencesForDisplay = competitorData && competitorReference ? [competitorReference] : []
  const competitorFees = competitorReferencesForDisplay.length
    ? competitorReferencesForDisplay
      .map((reference) => reference.isDynamicFee ? 'Dynamic' : `${formatNumberLambda(reference.feeTier / 10000, { maximumFractionDigits: 3 })}%`)
      .join(' / ')
    : '--'
  const competitorTvls = competitorReferencesForDisplay.length
    ? competitorReferencesForDisplay.map((reference, index) => (
      <span key={`${reference.version}-${index}`}>
        {index > 0 && ' / '}
        {formatCompactPrice(reference.tvlUSD)}
        {reference.version === 'V4' && <span style={{ fontSize: '11px', color: '#978A80', marginLeft: '3px' }}>(V4)</span>}
      </span>
    ))
    : '--'
  const competitorVolumes = competitorReferencesForDisplay.length
    ? competitorReferencesForDisplay.map((reference) => formatCompactPrice(reference.vol24hUSD)).join(' / ')
    : '--'
  const competitorFees24h = competitorReferencesForDisplay.length
    ? competitorReferencesForDisplay.map((reference) => reference.isDynamicFee ? '--' : formatCompactPrice(reference.fees24hUSD)).join(' / ')
    : '--'

  // Ratio/APR columns divide by TVL, so a near-empty pool produces absurd
  // values (6,606,088% / 2,378,191,932%). Below a $30 TVL floor they're
  // meaningless — zero them so the cards render their "--" default. (Matches
  // the pool-list behavior in PositionCard.)
  const ratiosMeaningful = Number(pairRaw?.tvl) >= 30
  // Annual Return = V3-only LP-vs-UniV2 outperformance since creation (green/red);
  // V2 lacks the inputs → 0/'--' (the metric is hidden on V2). Mirrors the list.
  const annualReturn = !ratiosMeaningful ? 0 : computeV3FeeApr(pairRaw, chainId)
  // Fee APY = indexer APR converted to APY (n=360 compounding), V2 + V3.
  const feeAprDisplay = ratiosMeaningful ? aprToApy(feeAPR ?? 0) : 0
  // Robinhood gauge pools route 7% of fees to protocol revenue. The indexer's
  // feeSplit=1 marks the gauge state, not a 100% revenue share.
  const isRobinhoodGauge = chainId === ChainId.ROBINHOOD_MAINNET && Number(pairRaw?.feeSplit ?? pairRaw?.protocolFee ?? 0) === 1
  const revenue24h = Number(pairRaw?.feeDay ?? 0) * (isRobinhoodGauge ? 0.07 : Number(pairRaw?.protocolFee ?? 0))
  const incentiveApr = (bgtAPR || 0) + (merklCampaignApr || 0)
  // Berachain hardfork moved rewards from BGT → native BERA, so the incentive shows
  // BERA branding (the `bgtAPR` data field name is kept — it's the same reward APR).
  const incentiveIcon = bgtAPR ? beraIcon : null
  const restakers = getRestakers(chainId, pair.liquidityToken.address)
  const isBgt = bgtAPR > 0
  const incentiveLabel = isBgt ? 'BERA APR' : 'Incentive APR'

  const currency0 = unwrappedToken(pair.token0)
  const currency1 = unwrappedToken(pair.token1)

  const symbol0 = (getTokenSymbol(currency0, chainId) ?? '?')
  const symbol1 = (getTokenSymbol(currency1, chainId) ?? '?')

  // USD value breakdown for the pool balance bar
  const reserve0Num = Number(pair.reserve0.toSignificant(8)) || 0
  const reserve1Num = Number(pair.reserve1.toSignificant(8)) || 0
  const price0 = Number(pairRaw.token0?.price) || 0
  const price1 = Number(pairRaw.token1?.price) || 0
  const value0 = reserve0Num * price0
  const value1 = reserve1Num * price1

  // Oracle liquidity thresholds (min TVL) + TWAP window, read live from the
  // OracleGateway. V3-only; quote/base picked by quoteTokenIndex for the display units.
  const { data: oracleThresholds } = useOracleThresholds(chainId, pairAddress, isV3Like(version))
  const oracleQuoteIsToken0 = pairRaw.quoteTokenIndex === 0
  const oracleQuoteSymbol = oracleQuoteIsToken0 ? symbol0 : symbol1
  const oracleBaseSymbol = oracleQuoteIsToken0 ? symbol1 : symbol0
  // "min / actual" one-liner, token units only. Actual omitted when it couldn't be read.
  const fmtMinActual = (min: number, actual: number | null, sym: string): string => {
    const tok = (v: number) => `${formatCompactPrice(v, { style: 'decimal' })} ${sym}`
    return actual == null ? tok(min) : `${tok(min)} / ${tok(actual)}`
  }
  const oracleDirectPools = useMemo(() => {
    if (oracleThresholds?.minTvlDirect == null) return []
    if (oracleThresholds.directPools.length) return oracleThresholds.directPools
    return [{ address: '', actual: oracleThresholds.actualDirect, twapWindow: 0, kind: 'unknown' }]
  }, [oracleThresholds])
  const totalValue = value0 + value1
  const pct0 = totalValue > 0 ? (value0 / totalValue) * 100 : 50
  const pct1 = 100 - pct0

  // Pool balances panel renders in base/quote order so the bar + labels
  // stay consistent with the page title. V3 uses the indexer's authoritative
  // quoteTokenIndex; V2 / unknown fall back to the symbol whitelist. The sym/cur/
  // reserve/pct flip together to keep each row internally correct. Color, however,
  // follows BASE/QUOTE (not the raw token): the BASE (left) is ALWAYS gold, the
  // QUOTE (right) ALWAYS blue — consistent across every pool, regardless of isReversed.
  const isReversed = shouldReverseDisplay(currency0, currency1, chainId, pairRaw.quoteTokenIndex)
  const balanceL = isReversed
    ? { sym: symbol1, cur: currency1, reserve: pair.reserve1, pct: pct1, color: '#D8A072' }
    : { sym: symbol0, cur: currency0, reserve: pair.reserve0, pct: pct0, color: '#D8A072' }
  const balanceR = isReversed
    ? { sym: symbol0, cur: currency0, reserve: pair.reserve0, pct: pct0, color: '#6FB3E6' }
    : { sym: symbol1, cur: currency1, reserve: pair.reserve1, pct: pct1, color: '#6FB3E6' }

  return (
        <>
        {/* Mobile-only section: pair title + dev stats + rate, always on top */}
        <div className="lg:hidden flex flex-col gap-3 mt-4 mb-2">
          <div className="flex items-center gap-2 flex-wrap">
            <DoubleCurrencyLogo currency0={currency0} currency1={currency1} chainId={chainId} size={26} margin quoteTokenIndex={pairRaw.quoteTokenIndex} />
            <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '20px', color: '#FBFBFD' }}>
              <DoubleCurrencySymbol currency0={currency0} currency1={currency1} chainId={chainId} quoteTokenIndex={pairRaw.quoteTokenIndex} />
            </span>
            <span
              style={{
                background: '#2F2823',
                border: '1px solid #493E35',
                borderRadius: '999px',
                padding: '3px 8px',
                fontFamily: 'Inter',
                fontSize: '11px',
                fontWeight: 500,
                color: '#FBFBFD',
              }}
            >
              {versionLabel(version)}
            </span>
            <span
              style={{
                background: '#2F2823',
                border: '1px solid #493E35',
                borderRadius: '999px',
                padding: '3px 8px',
                fontFamily: 'Inter',
                fontSize: '11px',
                fontWeight: 500,
                color: '#83CF84',
              }}
            >
              Fee {formatNumberLambda(tradingFee, { minimumFractionDigits: 1, maximumFractionDigits: 3 })}%
            </span>
            {isBeta && (
              <span style={{ background: '#f97316', borderRadius: '6px', padding: '2px 8px', fontSize: '11px', color: '#fff' }}>
                Beta
              </span>
            )}
            <PoolCapTags chainId={chainId} poolAddress={pair.liquidityToken.address} kB={pairStats?.kB} kQ={pairStats?.kQ} size="sm" />
            {v4?.isPrivate && <PrivatePoolTag size="sm" />}
            <a
              href={getEtherscanLink(chainId, poolExplorerAddress, 'address')}
              target="_blank"
              rel="noreferrer"
              className="hover:underline inline-flex items-center gap-1 ml-auto"
              style={{ fontFamily: 'Inter', fontSize: '12px', color: '#978A80' }}
              title={poolExplorerTitle}
            >
              {/* Address text hidden on mobile — icon-only carries the link */}
              <span className="hidden sm:inline">{poolExplorerLabel}</span>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                <polyline points="15 3 21 3 21 9" />
                <line x1="10" y1="14" x2="21" y2="3" />
              </svg>
            </a>
          </div>

          {!isMainnet && (
            <div
              className="flex flex-wrap items-center gap-x-3 gap-y-1"
              style={{ fontFamily: 'Inter', fontSize: '12px', color: '#8A7D66' }}
            >
              {v4 && <V4Params v4={v4} />}
              {devStats.lambda !== undefined && (
                <span>Lambda: {formatNumberLambda(devStats.lambda, { maximumFractionDigits: 4 })}</span>
              )}
              {devStats.kappa !== undefined && (
                <span>
                  {isV3Like(version) ? 'kB' : 'Kappa'}: {formatNumberLambda(devStats.kappa, { maximumFractionDigits: 4 })}
                </span>
              )}
              {isV3Like(version) && devStats.kQ !== undefined && (
                <span>kQ: {formatNumberLambda(devStats.kQ, { maximumFractionDigits: 4 })}</span>
              )}
              {(isV3Like(version) ? devStats.feeSplit : devStats.protocolFee) !== undefined && (
                <span>
                  {isV3Like(version) ? 'FeeSplit' : 'ProtocolFee'}:{' '}
                  {formatNumberLambda(isV3Like(version) ? devStats.feeSplit : devStats.protocolFee, { maximumFractionDigits: 4 })}
                </span>
              )}
              {isV3Like(version) && <V3ExtraParams devStats={devStats} />}
              {account && (
                <Settings
                  size="14"
                  className="cursor-pointer"
                  style={{ color: '#c4943a' }}
                  onClick={() => setShowSettings(true)}
                />
              )}
            </div>
          )}

        </div>

        <div className="grid grid-cols-1 lg:grid-cols-[1fr_390px] gap-6 mt-4">
          {/* Left column */}
          <div className="flex flex-col gap-5 order-2 lg:order-1">
            {/* Cross-chain action affordance now lives ON the action buttons
                themselves — they morph to "Switch to {chain}" when wallet ≠
                pool chain. A standalone banner here was redundant. */}
            {/* Header — shown on desktop only; mobile header is above the grid */}
            <div className="hidden lg:flex items-center gap-3 flex-wrap">
              <DoubleCurrencyLogo currency0={currency0} currency1={currency1} chainId={chainId} size={44} quoteTokenIndex={pairRaw.quoteTokenIndex} />
              <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '28px', color: '#FBFBFD' }}>
                <DoubleCurrencySymbol currency0={currency0} currency1={currency1} chainId={chainId} quoteTokenIndex={pairRaw.quoteTokenIndex} />
              </span>
              <span
                style={{
                  background: '#2F2823',
                  border: '1px solid #493E35',
                  borderRadius: '999px',
                  padding: '4px 10px',
                  fontFamily: 'Inter',
                  fontSize: '12px',
                  fontWeight: 500,
                  color: '#FBFBFD',
                }}
              >
                {versionLabel(version)}
              </span>
              <span
                style={{
                  background: '#2F2823',
                  border: '1px solid #493E35',
                  borderRadius: '999px',
                  padding: '4px 10px',
                  fontFamily: 'Inter',
                  fontSize: '12px',
                  fontWeight: 500,
                  color: '#83CF84',
                }}
              >
                Fee {formatNumberLambda(tradingFee, { minimumFractionDigits: 1, maximumFractionDigits: 3 })}%
              </span>
              {isBeta && (
                <span
                  style={{
                    background: '#985C2A',
                    border: '1px solid #B47140',
                    borderRadius: '999px',
                    padding: '3px 10px',
                    fontFamily: 'Inter',
                    fontSize: '11px',
                    fontWeight: 500,
                    color: '#FBFBFD',
                    letterSpacing: '0.04em',
                  }}
                >
                  Beta
                </span>
              )}
              <PoolCapTags chainId={chainId} poolAddress={pair.liquidityToken.address} kB={pairStats?.kB} kQ={pairStats?.kQ} size="md" />
              {v4?.isPrivate && <PrivatePoolTag size="md" />}
              <a
                href={getEtherscanLink(chainId, poolExplorerAddress, 'address')}
                target="_blank"
                rel="noreferrer"
                className="hover:underline inline-flex items-center gap-1"
                style={{ fontFamily: 'Inter', fontSize: '13px', color: '#978A80', marginLeft: 'auto' }}
                title={poolExplorerTitle}
              >
                {poolExplorerLabel}
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                  <polyline points="15 3 21 3 21 9" />
                  <line x1="10" y1="14" x2="21" y2="3" />
                </svg>
              </a>
            </div>

            {/* Dev stats — non-mainnet only (above the rate) — desktop only */}
            {!isMainnet && (
              <div
                className="hidden lg:flex flex-wrap items-center gap-x-3 gap-y-1"
                style={{ fontFamily: 'Inter', fontSize: '12px', color: '#8A7D66' }}
              >
                {v4 && <V4Params v4={v4} />}
                {devStats.lambda !== undefined && (
                  <span>Lambda: {formatNumberLambda(devStats.lambda, { maximumFractionDigits: 4 })}</span>
                )}
                {devStats.kappa !== undefined && (
                  <span>
                    {isV3Like(version) ? 'kB' : 'Kappa'}: {formatNumberLambda(devStats.kappa, { maximumFractionDigits: 4 })}
                  </span>
                )}
                {isV3Like(version) && devStats.kQ !== undefined && (
                  <span>kQ: {formatNumberLambda(devStats.kQ, { maximumFractionDigits: 4 })}</span>
                )}
                {(isV3Like(version) ? devStats.feeSplit : devStats.protocolFee) !== undefined && (
                  <span>
                    {isV3Like(version) ? 'FeeSplit' : 'ProtocolFee'}:{' '}
                    {formatNumberLambda(isV3Like(version) ? devStats.feeSplit : devStats.protocolFee, { maximumFractionDigits: 4 })}
                  </span>
                )}
                {isV3Like(version) && <V3ExtraParams devStats={devStats} />}
                {account && (
                  <Settings
                    size="14"
                    className="cursor-pointer"
                    style={{ color: '#c4943a' }}
                    onClick={() => setShowSettings(true)}
                  />
                )}
              </div>
            )}

            {showSettings && (
              <Suspense fallback={null}>
                {v4 ? (
                  <V4PoolSettingsModal
                    isOpen={showSettings}
                    onDismiss={() => setShowSettings(false)}
                    chainId={pair.chainId}
                    poolId={v4.poolId}
                    pairLabel={`${balanceL.sym}/${balanceR.sym}`}
                  />
                ) : (
                  <PairSettingsModal
                    isOpen={showSettings}
                    onDismiss={() => setShowSettings(false)}
                    pair={pair}
                    currentValues={devStats}
                    quoteTokenIndex={pairRaw.quoteTokenIndex}
                  />
                )}
              </Suspense>
            )}

            {/* Chart */}
            <Suspense fallback={<div style={{ height: 380, background: '#1E1915', borderRadius: '12px' }} />}>
              <PairChartTV pair={pair} reversed={isReversed} />
            </Suspense>

            {/* Your position — mobile only, above activity */}
            <div className="lg:hidden">
              <Suspense fallback={<div style={{ height: 120, background: '#1E1915', border: '1px solid #2F2823', borderRadius: '12px' }} />}>
                <YourPositionCard pair={pair} pairStats={pairStats} />
              </Suspense>
            </div>

            {/* Pool analytics charts (balance/imbalance + oracle spread) — beta/dev
                ONLY (hidden on mainnet per product) AND V3-only: both read V3-only
                pairHour/DayData fields (oracle, config, buy/sell volume) that the V2
                indexer doesn't have (it 500s), so they'd error on V2 pools. */}
            {!isMainnet && v3Layout && (
              <>
                {/* Pool balance / imbalance over time — pool-wide (reserve × price per hourly/daily bucket), lightweight-charts (TradingView) */}
                <PoolBalanceChart
                  pairAddress={pairAddress}
                  chainId={chainId}
                  version={version}
                  symbol0={symbol0}
                  symbol1={symbol1}
                  reversed={isReversed}
                  quoteTokenIndex={pairRaw.quoteTokenIndex}
                  token0FeedId={pairRaw.token0?.priceFeedId}
                  token1FeedId={pairRaw.token1?.priceFeedId}
                />

                {/* Oracle spread (oSpread) over time — (pythPrice0/pythPrice1 − ammPriceRel) / adjPriceRel at each bucket's last swap */}
                <PoolSpreadChart
                  pairAddress={pairAddress}
                  chainId={chainId}
                  version={version}
                  reversed={isReversed}
                  symbol0={symbol0}
                  symbol1={symbol1}
                  token0FeedId={pairRaw.token0?.priceFeedId}
                  token1FeedId={pairRaw.token1?.priceFeedId}
                />
              </>
            )}
          </div>

          {/* Right sidebar */}
          <div className="flex flex-col gap-4 order-1 lg:order-2">
            {/* Primary actions — thin button strip, no surrounding card. Two
                inline buttons side-by-side so they stay above the fold without
                eating vertical space. */}
            <div className={`hidden lg:grid ${hideSwapButton ? 'grid-cols-1' : 'grid-cols-2'} gap-2`}>
              {/* Swap + Add Liquidity action buttons. Both are click-handlers
                  (not raw Links) so we can branch on wallet chain match:
                  if matches → navigate; if not → trigger wallet switch and
                  navigate on success. Mirrors Uniswap's multi-chain pattern. */}
              {!hideSwapButton && <button
                type="button"
                onClick={async () => {
                  // A V4 link names its chain (?chain=): the target screen follows the
                  // URL itself (components/UrlChainSync), so there is nothing to switch here.
                  if (!walletMatchesPool && !v4) {
                    await switchToTarget()
                    // Don't navigate after the switch — the user may have
                    // rejected. They can re-click; matches will be true now
                    // if accepted, falling through to the navigate branch.
                    return
                  }
                  navigate(v4 ? v4SwapPath(chainId, v4LinkTarget(v4)) : `/swap?inputCurrency=${currencyId(currency0)}&outputCurrency=${currencyId(currency1)}`)
                }}
                disabled={isSwitching}
                className="inline-flex items-center justify-center"
                style={{
                  background: 'transparent',
                  border: '1px solid #493E35',
                  borderRadius: '8px',
                  padding: '10px',
                  fontFamily: 'Inter',
                  fontSize: '14px',
                  fontWeight: 500,
                  color: '#FBFBFD',
                  cursor: isSwitching ? 'wait' : 'pointer',
                  opacity: isSwitching ? 0.7 : 1,
                }}
              >
                {walletMatchesPool || v4 ? 'Swap' : `Switch to ${targetChainName}`}
              </button>}
              <button
                type="button"
                onClick={async () => {
                  if (!walletMatchesPool && !v4) {
                    await switchToTarget()
                    return
                  }
                  navigate(v4 ? v4AddPath(chainId, v4LinkTarget(v4)) : `/add/${currencyId(currency0)}/${currencyId(currency1)}`)
                }}
                disabled={isSwitching}
                className="inline-flex items-center justify-center"
                style={{
                  background: '#985C2A',
                  border: 'none',
                  borderRadius: '8px',
                  padding: '10px',
                  fontFamily: 'Inter',
                  fontSize: '14px',
                  fontWeight: 500,
                  color: '#FFFFFF',
                  cursor: isSwitching ? 'wait' : 'pointer',
                  opacity: isSwitching ? 0.7 : 1,
                }}
              >
                {walletMatchesPool || v4 ? '+ Add liquidity' : `Switch to ${targetChainName}`}
              </button>
            </div>

            {/* Your position — collapsible; sits above Stats so a return
                visitor sees their state above the fold. */}
            <div className="hidden lg:block">
              <Suspense fallback={<div style={{ height: 120, background: '#1E1915', border: '1px solid #2F2823', borderRadius: '12px' }} />}>
                <YourPositionCard pair={pair} pairStats={pairStats} />
              </Suspense>
            </div>

            {/* APR/APY + Stats — combined into one card (beta only). APR/APY section on
                top (Annual Return / Fee APY / Incentive), a full-bleed divider,
                then the Stats section (pool balances, TVL, volume, fees, and the
                competitor comparison). bera keeps them as two separate cards. */}
            <div className="px-4 py-3.5 lg:px-5 lg:py-4" style={{ background: '#1E1915', border: '1px solid #2F2823', borderRadius: '12px' }}>
              <div style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '14px', color: '#FBFBFD', marginBottom: '10px' }}>
                APR-APY
              </div>

              {/* Mobile: inline rows. */}
              <div className="flex flex-col gap-2 lg:hidden">
                {v3Layout && <StatInline label="Annual Return" value={(annualReturn ? `${formatNumberLambda(annualReturn, { maximumFractionDigits: 2 })}%` : '--')} valueColor={annualReturn >= 0 ? '#83CF84' : '#E04848'} />}
                {!isMainnet && <StatInline label="Fee APY" value={formatFeeApy(feeAprDisplay)} valueColor="#83CF84" />}
                {incentiveApr > 0 && (
                  <div>
                    <StatInline label={incentiveLabel} value={`+${formatNumberLambda(incentiveApr, { maximumFractionDigits: 2 })}%`} valueColor="#83CF84" />
                    {restakers.length > 0 && (
                      <div className="inline-flex items-center gap-x-3 gap-y-1 flex-wrap" style={{ marginTop: '4px' }}>
                        <span style={{ fontFamily: 'Inter', fontSize: '12px', color: '#978A80' }}>Stake on</span>
                        {restakers.map((r) => (
                          <a
                            key={r.vaultAddress}
                            href={r.stakePageUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 hover:opacity-80"
                            style={{
                              fontFamily: 'Inter',
                              fontSize: '12px',
                              fontWeight: 500,
                              color: '#D8A072',
                              textDecoration: 'underline',
                            }}
                          >
                            {r.iconUrl && <img src={r.iconUrl} alt="" style={{ width: 14, height: 14, borderRadius: 4 }} />}
                            {r.platform}
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Desktop: inline label/value rows — one line each. */}
              <div className="hidden lg:block">
                {v3Layout && (
                  <div className="mb-2 lg:mb-2.5 flex items-center justify-between">
                    <span className="text-[11px] lg:text-[12px]" style={{ fontFamily: 'Inter', fontWeight: 500, color: '#978A80' }}>
                      Annual Return
                    </span>
                    <span className="text-[14px] lg:text-[16px]" style={{ fontFamily: 'Inter', fontWeight: 700, color: annualReturn >= 0 ? '#83CF84' : '#E04848' }}>
                      {(annualReturn ? `${formatNumberLambda(annualReturn, { maximumFractionDigits: 2 })}%` : '--')}
                    </span>
                  </div>
                )}
                {!isMainnet && (
                  <div className="mb-2 lg:mb-2.5 flex items-center justify-between">
                    <span className="text-[11px] lg:text-[12px]" style={{ fontFamily: 'Inter', fontWeight: 500, color: '#978A80' }}>
                      Fee APY
                    </span>
                    <span className="text-[14px] lg:text-[16px]" style={{ fontFamily: 'Inter', fontWeight: 700, color: '#83CF84' }}>
                      {formatFeeApy(feeAprDisplay)}
                    </span>
                  </div>
                )}
                {incentiveApr > 0 && (
                  <div className="mb-2 lg:mb-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] lg:text-[12px] inline-flex items-center gap-1.5 flex-wrap" style={{ fontFamily: 'Inter', fontWeight: 500, color: '#978A80' }}>
                        {incentiveLabel}
                        {incentiveIcon && <img src={incentiveIcon} alt="BERA" style={{ width: '14px', height: '14px', borderRadius: '50%' }} />}
                        {isBgt && <QuestionHelper text="Stake your LP token on a restaker vault to earn BERA." />}
                      </span>
                      <span className="text-[14px] lg:text-[16px]" style={{ fontFamily: 'Inter', fontWeight: 700, color: '#83CF84' }}>
                        +{formatNumberLambda(incentiveApr, { maximumFractionDigits: 2 })}%
                      </span>
                    </div>
                    {restakers.length > 0 && (
                      <div className="inline-flex items-center gap-x-3 gap-y-1 flex-wrap" style={{ marginTop: '6px' }}>
                        <span style={{ fontFamily: 'Inter', fontSize: '12px', color: '#978A80' }}>Stake on</span>
                        {restakers.map((r) => (
                          <a
                            key={r.vaultAddress}
                            href={r.stakePageUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 hover:opacity-80"
                            style={{
                              fontFamily: 'Inter',
                              fontSize: '12px',
                              fontWeight: 500,
                              color: '#D8A072',
                              textDecoration: 'underline',
                            }}
                          >
                            {r.iconUrl && <img src={r.iconUrl} alt="" style={{ width: 14, height: 14, borderRadius: 4 }} />}
                            {r.platform}
                          </a>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '14px', color: '#FBFBFD', marginTop: '16px', marginBottom: '10px' }}>
                Stats
              </div>

              {/* scrollMarginTop clears the fixed mobile navbar (~78px, HeaderWrapper
                  in StaticScreen) plus a small gap so the auto-scroll from the pool
                  list lands "Pool balances" just under the navbar, not behind it. */}
              <div ref={poolBalanceRef} style={{ scrollMarginTop: 90 }}>
              <StatRow label="Pool balances">
                <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'Inter', fontSize: '13px', color: '#FBFBFD', marginTop: '4px' }}>
                  <span className="inline-flex items-center gap-1.5">
                    <CurrencyLogo currency={balanceL.cur} size="16px" />
                    {formatNumber(Number(balanceL.reserve.toSignificant(6)), { maximumFractionDigits: 2 })} {balanceL.sym}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    {formatNumber(Number(balanceR.reserve.toSignificant(6)), { maximumFractionDigits: 2 })} {balanceR.sym}
                    <CurrencyLogo currency={balanceR.cur} size="16px" />
                  </span>
                </div>
                {totalValue > 0 && (
                  <div style={{ marginTop: '8px' }}>
                    <div
                      style={{
                        display: 'flex',
                        height: '6px',
                        borderRadius: '3px',
                        overflow: 'hidden',
                        background: '#2F2823',
                      }}
                    >
                      <div style={{ width: `${balanceL.pct}%`, background: balanceL.color }} />
                      <div style={{ width: `${balanceR.pct}%`, background: balanceR.color }} />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: 'Inter', fontSize: '11px', color: '#978A80', marginTop: '4px' }}>
                      <span>{balanceL.pct.toFixed(2)}%</span>
                      <span>{balanceR.pct.toFixed(2)}%</span>
                    </div>
                  </div>
                )}
              </StatRow>
              </div>

              {showCompetitor && competitor ? (
                // BrownFi vs competitor comparison: two value columns per metric.
                <div>
                   <div style={{ display: 'grid', gridTemplateColumns: '0.75fr 1fr 1.5fr', columnGap: '8px', marginBottom: '10px' }}>
                    <span />
                    <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '12px', color: '#F4A340', textAlign: 'right' }}>BrownFi</span>
                    <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '12px', color: '#978A80', textAlign: 'right' }}>{competitor.name}</span>
                  </div>
                   <StatCompareRow label="Fee" ours={`${formatNumberLambda(tradingFee, { minimumFractionDigits: 1, maximumFractionDigits: 3 })}%`} kodiak={competitorFees} />
                   <StatCompareRow
                     label="TVL"
                     ours={formatPrice(pairRaw?.tvl ?? 0)}
                     kodiak={competitorTvls}
                   />
                    <StatCompareRow label="24H volume" ours={indexed(formatCompactPrice(volume24h ?? 0))} kodiak={competitorVolumes} />
                   <StatCompareRow
                     label="24H fees/TVL"
                     ours={indexed(feesTvlPct((pairRaw?.feeDay ?? 0) as number, (pairRaw?.tvl ?? 0) as number))}
                     kodiak={competitorReferencesForDisplay.length
                      ? competitorReferencesForDisplay.map((reference) => reference.isDynamicFee ? '--' : feesTvlPct(reference.fees24hUSD, reference.tvlUSD)).join(' / ')
                       : '--'}
                   />
                   <StatCompareRow label="24H fees" ours={indexed(formatPrice((pairRaw?.feeDay ?? 0) as number))} kodiak={competitorFees24h} />
                  <StatCompareRow label="24H revenue" ours={indexed(formatPrice(revenue24h))} kodiak="--" />
                </div>
              ) : (
                <>
                  {/* Mobile: one row per stat, label + value inline. Desktop: stacked. */}
                  <div className="flex flex-col gap-2 lg:hidden">
                    <StatInline label="TVL" value={formatPrice(pairRaw?.tvl ?? 0)} />
                    <StatInline label="24H volume" value={indexed(formatPrice(volume24h ?? 0))} />
                     <StatInline label="24H fees/TVL" value={ratiosMeaningful ? indexed(feesTvlPct((pairRaw?.feeDay ?? 0) as number, (pairRaw?.tvl ?? 0) as number)) : '--'} />
                    <StatInline label="24H fees (Auto-compound)" value={indexed(formatPrice((pairRaw?.feeDay ?? 0) as number))} />
                    <StatInline label="24H revenue" value={indexed(formatPrice(revenue24h))} />
                  </div>
                  <div className="hidden lg:block">
                    <StatRow label="TVL" value={formatPrice(pairRaw?.tvl ?? 0)} />
                    <StatRow label="24H volume" value={indexed(formatPrice(volume24h ?? 0))} />
                     <StatRow label="24H fees/TVL" value={ratiosMeaningful ? indexed(feesTvlPct((pairRaw?.feeDay ?? 0) as number, (pairRaw?.tvl ?? 0) as number)) : '--'} />
                    <StatRow label="24H fees (Auto-compound)" value={indexed(formatPrice((pairRaw?.feeDay ?? 0) as number))} />
                    <StatRow label="24H revenue" value={indexed(formatPrice(revenue24h))} />
                  </div>
                </>
              )}

              {/* Oracle sub-section — SAME card, below Stats (per Paven). Min-TVL
                  thresholds + TWAP window, read live from the OracleGateway. Only when
                  the pair has oracle config. */}
              {oracleThresholds &&
                (oracleThresholds.minTvlDirect != null ||
                  oracleThresholds.minTvlPath != null ||
                  oracleThresholds.twapWindows.length > 0) && (
                  <>
                    {/* Heading desktop-only — hidden on mobile to save space (rows'
                        own labels are self-explanatory). */}
                    <div
                      className="hidden lg:flex items-center gap-1.5 lg:mt-4 lg:mb-2.5"
                      style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '14px', color: '#FBFBFD' }}
                    >
                      Oracle
                      <QuestionHelper text="Direct and two-hop oracle liquidity are shown in their respective token units. A path only qualifies when its actual liquidity meets the minimum threshold. Values are read live on-chain." />
                    </div>
                    {/* Mobile: compact inline rows (token only, no ≈USD), tight spacing.
                        mt-2 keeps a gap from the stats rows above since the heading is hidden. */}
                    <div className="flex flex-col gap-1 lg:hidden mt-2">
                      {oracleThresholds.minTvlDirect != null &&
                        oracleDirectPools.map((pool, index) => (
                          <StatInline
                            key={pool.address || 'direct'}
                            small
                            label={`Direct min / actual${oracleDirectPools.length > 1 ? ` #${index + 1}` : ''} (${pool.kind === 'v4-adapter' ? 'V4' : pool.kind === 'v3' ? 'V3' : 'Unknown'})${pool.actual != null ? (pool.actual >= oracleThresholds.minTvlDirect! ? ' · active' : ' · below threshold') : ''}`}
                            value={fmtMinActual(oracleThresholds.minTvlDirect!, pool.actual, oracleQuoteSymbol)}
                          />
                        ))}
                      {oracleThresholds.minTvlPath != null && (
                        (oracleThresholds.actualPaths.length > 0 ? oracleThresholds.actualPaths : [oracleThresholds.actualPath]).map((actual, index, paths) => (
                          <StatInline
                            key={`path-${index}`}
                            small
                            label={`Path min / actual${paths.length > 1 ? ` #${index + 1}` : ''}${actual != null ? (actual >= oracleThresholds.minTvlPath! ? ' · active' : ' · below threshold') : ''}`}
                            value={fmtMinActual(oracleThresholds.minTvlPath!, actual, oracleBaseSymbol)}
                          />
                        ))
                      )}
                      {oracleThresholds.twapWindows.length > 0 && (
                        <StatInline small label="TWAP window" value={`${oracleThresholds.twapWindows.join(' / ')}s`} />
                      )}
                    </div>
                    <div className="hidden lg:block">
                      {oracleThresholds.minTvlDirect != null &&
                        oracleDirectPools.map((pool, index) => (
                          <StatRow
                            key={pool.address || 'direct'}
                            small
                            label={`Direct min / actual${oracleDirectPools.length > 1 ? ` #${index + 1}` : ''} (${pool.kind === 'v4-adapter' ? 'V4' : pool.kind === 'v3' ? 'V3' : 'Unknown'})${pool.actual != null ? (pool.actual >= oracleThresholds.minTvlDirect! ? ' · active' : ' · below threshold') : ''}`}
                            value={fmtMinActual(oracleThresholds.minTvlDirect!, pool.actual, oracleQuoteSymbol)}
                          />
                        ))}
                      {oracleThresholds.minTvlPath != null && (
                        (oracleThresholds.actualPaths.length > 0 ? oracleThresholds.actualPaths : [oracleThresholds.actualPath]).map((actual, index, paths) => (
                          <StatRow
                            key={`path-${index}`}
                            small
                            label={`Path min / actual${paths.length > 1 ? ` #${index + 1}` : ''}${actual != null ? (actual >= oracleThresholds.minTvlPath! ? ' · active' : ' · below threshold') : ''}`}
                            value={fmtMinActual(oracleThresholds.minTvlPath!, actual, oracleBaseSymbol)}
                          />
                        ))
                      )}
                      {oracleThresholds.twapWindows.length > 0 && (
                        <StatRow small label="TWAP window" value={`${oracleThresholds.twapWindows.join(' / ')}s`} />
                      )}
                    </div>
                  </>
                )}
            </div>

            {/* Your position used to render here at the bottom of the rail —
                now pinned to the top (above Stats / APR cards) so it's visible
                above the fold on 14" laptops. */}
          </div>
    </div>
    </>
  )
}

function StatRow({
  label,
  value,
  children,
  small,
}: {
  label: string
  value?: string
  children?: React.ReactNode
  small?: boolean
}) {
  return (
    <div className="mb-2 lg:mb-2.5">
      <div className="text-[11px] lg:text-[12px]" style={{ fontFamily: 'Inter', fontWeight: 500, color: '#978A80' }}>{label}</div>
      {value !== undefined && (
        <div className={small ? 'text-[12px] lg:text-[13px]' : 'text-[14px] lg:text-[16px]'} style={{ fontFamily: 'Inter', fontWeight: 700, color: '#FBFBFD', marginTop: '2px' }}>
          {value}
        </div>
      )}
      {children}
    </div>
  )
}

// 24h fee yield = 24h fees / TVL, as a %. The daily return LPs earn on their
// liquidity — shown for both BrownFi and the reference DEX so they're comparable
// even when TVL differs. '--' when TVL is 0 (ratio undefined).
function feesTvlPct(fees: number, tvl: number): string {
  return tvl > 0 ? `${formatNumberLambda((fees / tvl) * 100, { maximumFractionDigits: 3 })}%` : '--'
}

function StatCompareRow({ label, ours, kodiak }: { label: string; ours: string; kodiak: ReactNode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '0.75fr 1fr 1.5fr', columnGap: '8px', alignItems: 'baseline', marginBottom: '12px' }}>
      <span style={{ fontFamily: 'Inter', fontWeight: 500, fontSize: '12px', color: '#978A80' }}>{label}</span>
      <span style={{ fontFamily: 'Inter', fontWeight: 700, fontSize: '13px', color: '#FBFBFD', textAlign: 'right' }}>{ours}</span>
      <span style={{ fontFamily: 'Inter', fontWeight: 700, fontSize: '13px', color: '#FBFBFD', textAlign: 'right' }}>{kodiak}</span>
    </div>
  )
}

function StatInline({ label, value, valueColor, small }: { label: string; value: string; valueColor?: string; small?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span style={{ fontFamily: 'Inter', fontWeight: 500, fontSize: small ? '11px' : '12px', color: '#978A80', flexShrink: 0 }}>
        {label}
      </span>
      <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: small ? '11px' : '14px', color: valueColor ?? '#FBFBFD', textAlign: 'right' }}>
        {value}
      </span>
    </div>
  )
}

function SkeletonBar({ w, h, rounded = 'rounded' }: { w: number | string; h: number; rounded?: string }) {
  return (
    <div
      className={`animate-pulse ${rounded}`}
      style={{
        background: '#493E35',
        height: h,
        width: typeof w === 'number' ? `${w}px` : w,
      }}
    />
  )
}

function PoolDetailSkeleton() {
  const Card = ({ children }: { children?: React.ReactNode }) => (
    <div style={{ background: '#1E1915', border: '1px solid #2F2823', borderRadius: '12px', padding: '20px' }}>
      {children}
    </div>
  )

  return (
    <>
      {/* Mobile-only top block: header + dev stats + rate */}
      <div className="lg:hidden flex flex-col gap-3 mt-4 mb-2">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="animate-pulse rounded-full" style={{ background: '#493E35', width: 36, height: 36 }} />
          <SkeletonBar w={140} h={22} />
          <SkeletonBar w={36} h={18} rounded="rounded-full" />
          <SkeletonBar w={44} h={18} rounded="rounded-full" />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <SkeletonBar w={80} h={14} />
          <SkeletonBar w={80} h={14} />
          <SkeletonBar w={80} h={14} />
          <SkeletonBar w={110} h={14} />
        </div>
        <SkeletonBar w={220} h={36} rounded="rounded-[8px]" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_390px] gap-6 mt-4">
        {/* Left column */}
        <div className="flex flex-col gap-5 order-2 lg:order-1">
          {/* Desktop-only header */}
          <div className="hidden lg:flex items-center gap-3 flex-wrap">
            <div className="animate-pulse rounded-full" style={{ background: '#493E35', width: 44, height: 44 }} />
            <SkeletonBar w={180} h={32} />
            <SkeletonBar w={42} h={24} rounded="rounded-full" />
            <SkeletonBar w={54} h={24} rounded="rounded-full" />
          </div>

          {/* Desktop-only dev stats + rate */}
          <div className="hidden lg:flex flex-wrap items-center gap-3">
            <SkeletonBar w={90} h={14} />
            <SkeletonBar w={90} h={14} />
            <SkeletonBar w={90} h={14} />
            <SkeletonBar w={120} h={14} />
          </div>
          <div className="hidden lg:block"><SkeletonBar w={240} h={36} rounded="rounded-[8px]" /></div>

          {/* Chart card — matches real structure (range selector + chart + legend) */}
          <div className="p-[12px] sm:p-[16px]" style={{ background: '#1E1915', border: '1px solid #2F2823', borderRadius: '12px' }}>
            <div className="flex items-center justify-end mb-3">
              <SkeletonBar w={180} h={30} rounded="rounded-[8px]" />
            </div>
            <div className="h-[260px] sm:h-[320px] lg:h-[400px] animate-pulse rounded" style={{ background: '#2F2823' }} />
            <div className="flex flex-wrap items-center justify-center gap-4 mt-3">
              <SkeletonBar w={80} h={14} />
              <SkeletonBar w={100} h={14} />
              <SkeletonBar w={90} h={14} />
              <SkeletonBar w={100} h={14} />
              <SkeletonBar w={90} h={14} />
            </div>
          </div>
        </div>

        {/* Right sidebar */}
        <div className="flex flex-col gap-4 order-1 lg:order-2">
          <Card>
            <div className="mb-2"><SkeletonBar w={80} h={14} /></div>
            <SkeletonBar w={140} h={36} />
          </Card>
          <Card>
            <div className="mb-4"><SkeletonBar w={60} h={18} /></div>
            <div className="flex flex-col gap-3 mb-4">
              <div className="flex justify-between"><SkeletonBar w="45%" h={16} /><SkeletonBar w="45%" h={16} /></div>
              <SkeletonBar w="100%" h={6} rounded="rounded-full" />
              <div className="flex justify-between"><SkeletonBar w={60} h={14} /><SkeletonBar w={60} h={14} /></div>
            </div>
            <div className="flex flex-col gap-3">
              <div><SkeletonBar w={60} h={14} /><div className="mt-1"><SkeletonBar w={100} h={22} /></div></div>
              <div><SkeletonBar w={80} h={14} /><div className="mt-1"><SkeletonBar w={100} h={22} /></div></div>
              <div><SkeletonBar w={70} h={14} /><div className="mt-1"><SkeletonBar w={100} h={22} /></div></div>
            </div>
          </Card>
          {/* Your position (desktop sidebar) */}
          <div className="hidden lg:block">
            <Card>
              <div className="mb-4"><SkeletonBar w={100} h={18} /></div>
              <div className="flex flex-col gap-3">
                <SkeletonBar w="100%" h={16} />
                <SkeletonBar w="100%" h={16} />
                <SkeletonBar w="100%" h={16} />
                <SkeletonBar w="100%" h={36} rounded="rounded-[8px]" />
              </div>
            </Card>
          </div>
        </div>

        {/* Your position (mobile — matches loaded state position below the chart) */}
        <div className="lg:hidden order-3">
          <Card>
            <div className="mb-4"><SkeletonBar w={100} h={18} /></div>
            <div className="flex flex-col gap-3">
              <SkeletonBar w="100%" h={16} />
              <SkeletonBar w="100%" h={16} />
              <SkeletonBar w="100%" h={16} />
              <SkeletonBar w="100%" h={36} rounded="rounded-[8px]" />
            </div>
          </Card>
        </div>
      </div>
    </>
  )
}
