import { lazy, Suspense, useEffect } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import { useAccount } from 'wagmi'
import { HEMI_CHAIN_ID } from 'connectors'
import 'rc-slider/assets/index.css'
import 'theme/fonts.css'
import 'theme/index.css'
import styled from 'styled-components'
import GoogleAnalyticsReporter from 'components/analytics/GoogleAnalyticsReporter'
import Popups from 'components/Popups'
import { RouteErrorBoundary } from 'components/RouteErrorBoundary'

import DarkModeQueryParamReader from 'theme/DarkModeQueryParamReader'
import {
  RedirectDuplicateTokenIds,
  RedirectOldAddLiquidityPathStructure,
  RedirectToAddLiquidity,
} from './AddLiquidity/redirects'
import { RedirectOldRemoveLiquidityPathStructure } from './RemoveLiquidity/redirects'
const Swap = lazy(() => import('./Swap'))
import { OpenClaimAddressModalAndRedirectToSwap, RedirectPathToSwapOnly, RedirectToSwap } from './Swap/redirects'
import StaticScreen from 'containers/StaticScreen'
import { V4Gate } from './V4/V4Gate'

const Pool = lazy(() => import('./Pool'))
const PoolFinder = lazy(() => import('./PoolFinder'))
const AddLiquidity = lazy(() => import('./AddLiquidity'))
const RemoveLiquidity = lazy(() => import('./RemoveLiquidity'))
const PoolDetail = lazy(() => import('./Pool/Detail'))
const Portfolio = lazy(() => import('./Portfolio'))
const Dashboard = lazy(() => import('./Dashboard'))
const Settings = lazy(() => import('./Admin'))
const ClmmApp = lazy(() => import('@clmm/ClmmApp'))
// V4 screens (OP Mainnet). Lazy, so chains without V4 never download them.
const V4Swap = lazy(() => import('./V4/Swap'))
const V4Pools = lazy(() => import('./V4/Pools'))
const V4PoolDetail = lazy(() => import('./V4/PoolDetail'))
const V4AddLiquidity = lazy(() => import('./V4/AddLiquidity'))
const V4RemoveLiquidity = lazy(() => import('./V4/RemoveLiquidity'))

const BodyWrapper = styled.div<{ $clmm?: boolean }>`
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  padding-top: 120px;
  align-items: center;
  flex: 1;
  z-index: 1;

  ${({ theme }) => theme.mediaWidth.upToLarge`
    padding: 16px 12px;
    padding-top: 120px;
    padding-bottom: 40px;
  `};

  ${({ theme }) => theme.mediaWidth.upToMedium`
    padding-bottom: 100px;
  `};

  ${({ theme }) => theme.mediaWidth.upToSmall`
    padding: 8px 8px;
    padding-top: 100px;
    padding-bottom: 100px;
  `};

  ${({ $clmm }) => $clmm && `min-width: 0;`}
`

function ChainRouteSync() {
  const { chainId, isConnected } = useAccount()
  const navigate = useNavigate()
  const onClmm = useLocation().pathname.startsWith('/clamm')

  useEffect(() => {
    // CLAMM serves ONLY Hemi — leave it when the wallet lands on another chain.
    // The reverse is no longer forced: Hemi hosts BOTH BrownFi V3 (webswap routes)
    // and CLAMM, and the chain dropdown picks the product via its two Hemi rows.
    if (isConnected && chainId && chainId !== HEMI_CHAIN_ID && onClmm) navigate('/swap')
  }, [chainId, isConnected, navigate, onClmm])

  return null
}

export default function App() {
  const onClmm = useLocation().pathname.startsWith('/clamm')

  return (
    <Suspense fallback={null}>
      <ChainRouteSync />
      <GoogleAnalyticsReporter />
      <DarkModeQueryParamReader />
      <StaticScreen>
        <BodyWrapper $clmm={onClmm}>
          <Popups />
          <Routes>
            <Route
              path="/clamm/*"
              element={
                <RouteErrorBoundary>
                  <ClmmApp />
                </RouteErrorBoundary>
              }
            />
            <Route path="/" element={<Navigate to="/swap" replace />} />
            <Route path="/home" element={<Navigate to="/swap" replace />} />
            <Route
              path="/swap"
              element={
                <RouteErrorBoundary>
                  <V4Gate v4={<V4Swap />}>
                    <Swap />
                  </V4Gate>
                </RouteErrorBoundary>
              }
            />
            <Route path="/claim" element={<OpenClaimAddressModalAndRedirectToSwap />} />
            <Route path="/swap/:outputCurrency" element={<RedirectToSwap />} />
            <Route path="/send" element={<RedirectPathToSwapOnly />} />
            <Route
              path="/find"
              element={
                <RouteErrorBoundary fallbackPath="/pool">
                  <V4Gate reason="Pool Finder imports V2/V3 pair tokens by address. V4 pools are not pair contracts: every V4 pool, and your position in it, is already listed on the Pools page.">
                    <PoolFinder />
                  </V4Gate>
                </RouteErrorBoundary>
              }
            />
            <Route
              path="/pool"
              element={
                <RouteErrorBoundary>
                  <V4Gate v4={<V4Pools />}>
                    <Pool />
                  </V4Gate>
                </RouteErrorBoundary>
              }
            />
            <Route
              path="/portfolio"
              element={
                <RouteErrorBoundary>
                  <Portfolio />
                </RouteErrorBoundary>
              }
            />
            <Route
              path="/dashboard"
              element={
                <RouteErrorBoundary>
                  <Dashboard />
                </RouteErrorBoundary>
              }
            />
            <Route
              path="/settings"
              element={
                <RouteErrorBoundary>
                  <Settings />
                </RouteErrorBoundary>
              }
            />
            <Route
              path="/pool/:chainId/:pairAddress"
              element={
                <RouteErrorBoundary fallbackPath="/pool">
                  <V4Gate v4={<V4PoolDetail />}>
                    <PoolDetail />
                  </V4Gate>
                </RouteErrorBoundary>
              }
            />
            <Route path="/create" element={<RedirectToAddLiquidity />} />
            <Route
              path="/add"
              element={
                <RouteErrorBoundary fallbackPath="/pool">
                  <V4Gate v4={<V4AddLiquidity />}>
                    <AddLiquidity />
                  </V4Gate>
                </RouteErrorBoundary>
              }
            />
            <Route
              path="/add/:currencyIdA"
              element={
                <V4Gate v4={<V4AddLiquidity />}>
                  <RedirectOldAddLiquidityPathStructure />
                </V4Gate>
              }
            />
            <Route
              path="/add/:currencyIdA/:currencyIdB"
              element={
                <RouteErrorBoundary fallbackPath="/pool">
                  <V4Gate v4={<V4AddLiquidity />}>
                    <RedirectDuplicateTokenIds />
                  </V4Gate>
                </RouteErrorBoundary>
              }
            />
            <Route path="/remove/:tokens" element={<RedirectOldRemoveLiquidityPathStructure />} />
            <Route
              path="/remove/:currencyIdA/:currencyIdB"
              element={
                <RouteErrorBoundary fallbackPath="/pool">
                  <V4Gate v4={<V4RemoveLiquidity />}>
                    <RemoveLiquidity />
                  </V4Gate>
                </RouteErrorBoundary>
              }
            />
            <Route path="*" element={<RedirectPathToSwapOnly />} />
          </Routes>

        </BodyWrapper>
      </StaticScreen>
    </Suspense>
  )
}
