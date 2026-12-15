import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ConnectButton } from '@rainbow-me/rainbowkit'
import { Info } from 'react-feather'
import { Link, useParams } from 'react-router-dom'
import { CurrencyLogo } from 'components/CurrencyLogo'
import { DoubleCurrencyLogo } from 'components/DoubleLogo'
import { useActiveWeb3React } from 'hooks'
import { useV4DepositAccess, useV4Pool, useV4Position, useV4SendTransaction, useV4UsdPrices } from 'hooks/useV4'
import { createReadClient } from 'lib/sdk/rpc'
import {
  V4_DEPOSIT_MODE,
  buildV4ClaimFeesTx,
  fetchV4OracleConfig,
  getV4Deployment,
  v4DepositGate,
  v4OracleFeeds,
  v4RateToPercent,
  v4RemovePreview,
} from 'lib/sdk/v4'
import { PageWrapper } from 'pages/Pool/styleds'
import { useToast } from 'containers/ToastProvider'
import { getEtherscanLink, getScanText } from 'utils'
import { decodeContractError } from 'utils/decodeContractError'
import { formatNumber, formatPrice } from 'utils/prices'
import { isUserRejection } from 'utils/zapErrors'
import { formatAmount, muted, panelStyle, panelTitleStyle, short, toNumber, useV4PoolTokens, v4UsdValue } from './helpers'
import { StatRow, V4Notice } from './shared'

const actionStyle = {
  background: '#985C2A',
  borderRadius: '8px',
  padding: '10px 16px',
  height: '44px',
  fontFamily: 'Inter',
  fontWeight: 500,
  fontSize: '14px',
  color: 'white',
  border: 'none',
}

/** Pool page on a V4 chain. The `:pairAddress` segment of the route carries the bytes32 PoolId. */
export default function V4PoolDetail() {
  const { chainId: chainIdParam, pairAddress: poolId } = useParams<{ chainId: string; pairAddress: string }>()
  const { account, chainId: activeChainId } = useActiveWeb3React()
  const chainId = Number(chainIdParam) || activeChainId
  const deployment = getV4Deployment(chainId)
  const { pool, isLoading } = useV4Pool(chainId, poolId)
  const { base, quote } = useV4PoolTokens(pool)
  const usd = useV4UsdPrices(chainId, pool)
  const { data: position } = useV4Position(chainId, pool, account)
  const { data: access } = useV4DepositAccess(chainId, pool?.id, account)
  const { data: oracle } = useQuery({
    queryKey: ['v4', 'oracleConfig', chainId, pool?.oracleId],
    queryFn: () => fetchV4OracleConfig(createReadClient(deployment!.chainId), deployment!, pool!.oracleId),
    enabled: !!deployment && !!pool,
    staleTime: Infinity,
  })
  const sendTransaction = useV4SendTransaction()
  const { createToast } = useToast()
  const [claiming, setClaiming] = useState(false)

  if (!pool) {
    return (
      <PageWrapper data-testid="v4-pool-detail">
        <div className="p-[24px]" style={{ fontFamily: 'Inter', color: muted }}>
          {isLoading ? 'Loading pool…' : 'This BrownFi V4 pool does not exist on this network.'}{' '}
          <Link to="/pool" className="underline" style={{ color: '#D8A072' }}>
            Back to pools
          </Link>
        </div>
      </PageWrapper>
    )
  }

  const baseSymbol = base?.symbol ?? '…'
  const quoteSymbol = quote?.symbol ?? '…'
  const tvl = v4UsdValue(pool, { base: pool.reserveBase, quote: pool.reserveQuote }, usd)
  const lpSupply = toNumber(pool.lpSupply, 18)
  const pooled = position ? v4RemovePreview(pool, position.shares) : undefined
  const positionUsd = pooled ? v4UsdValue(pool, pooled, usd) : undefined
  const sharePercent = position && pool.lpSupply > 0n ? Number((position.shares * 1_000_000n) / pool.lpSupply) / 10_000 : 0
  const claimableUsd = position ? v4UsdValue(pool, { base: position.claimableBase, quote: position.claimableQuote }, usd) : undefined
  const hasFees = !!position && (position.claimableBase > 0n || position.claimableQuote > 0n)
  const oraclePrice = usd.baseUsd && usd.quoteUsd ? usd.baseUsd / usd.quoteUsd : undefined
  const poolPrice =
    pool.reserveBase > 0n ? toNumber(pool.reserveQuote, pool.quoteDecimals) / toNumber(pool.reserveBase, pool.baseDecimals) : undefined
  const feeds = oracle ? v4OracleFeeds(oracle) : undefined
  const gate = v4DepositGate(access)
  const pair = `${pool.base}/${pool.quote}?pool=${pool.id}`
  const percent = (rate: number) => `${v4RateToPercent(rate)}%`

  const claim = async () => {
    if (!deployment) return
    setClaiming(true)
    try {
      await sendTransaction(buildV4ClaimFeesTx(deployment, pool.id), `Claim ${baseSymbol}/${quoteSymbol} V4 fees`)
    } catch (error) {
      if (!isUserRejection(error)) createToast(decodeContractError(error, 'Claim failed. Please try again.') ?? 'Claim failed.', 'error')
    } finally {
      setClaiming(false)
    }
  }

  return (
    <PageWrapper data-testid="v4-pool-detail">
      <div className="p-[12px] pt-[16px] sm:pt-[24px] lg:p-[24px] flex flex-col gap-4 sm:gap-6">
        <div className="flex flex-wrap items-center gap-3">
          <Link to="/pool" className="no-underline" style={{ color: muted, fontFamily: 'Inter', fontSize: 14 }}>
            ← Pools
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <DoubleCurrencyLogo currency0={base} currency1={quote} size={40} />
          <span className="text-[24px] sm:text-[36px]" style={{ fontFamily: 'Inter', fontWeight: 600, letterSpacing: '-0.02em', color: '#FBFBFD' }}>
            {baseSymbol}/{quoteSymbol}
          </span>
          <span className="px-3 py-1 rounded-md" style={{ background: '#2F2823', color: '#D8A072', fontFamily: 'Inter', fontWeight: 600, fontSize: 14 }}>
            V4 · {percent(pool.params.fee)}
          </span>
          {access?.mode === V4_DEPOSIT_MODE.RESTRICTED && (
            <span className="px-3 py-1 rounded-md" style={{ background: '#2F2823', color: '#D8A072', fontFamily: 'Inter', fontWeight: 600, fontSize: 14 }}>
              Private pool
            </span>
          )}
          <a
            href={getEtherscanLink(chainId, pool.lpToken, 'address')}
            target="_blank"
            rel="noreferrer"
            title={`LP token on ${getScanText(chainId)}`}
          >
            <div style={{ width: 32, height: 32, borderRadius: '50%', background: '#2F2823', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Info size="16" style={{ color: '#B8ADA4' }} />
            </div>
          </a>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Pool stats */}
          <div className="p-[16px] sm:p-[24px]" style={panelStyle} data-testid="v4-detail-stats">
            <span className="block mb-4" style={panelTitleStyle}>Pool stats</span>
            <div className="space-y-3">
              <StatRow label="TVL" testId="v4-detail-tvl">{tvl === undefined ? '-' : formatPrice(tvl)}</StatRow>
              {[
                { side: 'base', token: base, symbol: baseSymbol, raw: pool.reserveBase, decimals: pool.baseDecimals, price: usd.baseUsd },
                { side: 'quote', token: quote, symbol: quoteSymbol, raw: pool.reserveQuote, decimals: pool.quoteDecimals, price: usd.quoteUsd },
              ].map(({ side, token, symbol, raw, decimals, price }) => (
                <StatRow
                  key={side}
                  label={
                    <span className="flex items-center gap-2">
                      <CurrencyLogo currency={token} size="20px" />
                      {symbol}
                    </span>
                  }
                >
                  {formatAmount(raw, decimals, 4)}{' '}
                  <span style={{ color: muted }}>({price === undefined ? '-' : formatPrice(price * toNumber(raw, decimals))})</span>
                </StatRow>
              ))}
              <StatRow label="Total LP tokens">{formatNumber(lpSupply, { maximumFractionDigits: 4 })}</StatRow>
              <StatRow label="Price per LP">{tvl === undefined || lpSupply === 0 ? '-' : formatPrice(tvl / lpSupply, { maximumFractionDigits: 6 })}</StatRow>
              <StatRow label="Oracle price" testId="v4-detail-oracle-price">
                {oraclePrice === undefined ? '-' : `1 ${baseSymbol} = ${formatNumber(oraclePrice, { maximumFractionDigits: 6 })} ${quoteSymbol}`}
              </StatRow>
              <StatRow label="Reserve ratio">
                {poolPrice === undefined ? '-' : `1 ${baseSymbol} : ${formatNumber(poolPrice, { maximumFractionDigits: 6 })} ${quoteSymbol}`}
              </StatRow>
              <StatRow label="Volume (24h)"><span title="Needs an indexer">-</span></StatRow>
              <StatRow label="Fee APY"><span title="Needs an indexer">-</span></StatRow>
            </div>
          </div>

          {/* Your position */}
          <div className="p-[16px] sm:p-[24px]" style={panelStyle} data-testid="v4-detail-position">
            <span className="block mb-4" style={panelTitleStyle}>Your position</span>
            {account ? (
              <div className="space-y-3">
                <StatRow label="LP tokens" testId="v4-detail-lp">
                  {position ? formatAmount(position.shares, 18, 4) : '…'}{' '}
                  <span style={{ color: muted }}>({sharePercent === 0 ? '0' : sharePercent < 0.01 ? '< 0.01' : sharePercent.toFixed(2)}%)</span>
                </StatRow>
                <StatRow label={`Pooled ${baseSymbol}`}>{pooled ? formatAmount(pooled.base, pool.baseDecimals, 6) : '-'}</StatRow>
                <StatRow label={`Pooled ${quoteSymbol}`}>{pooled ? formatAmount(pooled.quote, pool.quoteDecimals, 6) : '-'}</StatRow>
                <StatRow label="Position value">{positionUsd === undefined ? '-' : formatPrice(positionUsd)}</StatRow>
                <StatRow label="Unclaimed fees" testId="v4-detail-claimable">
                  {position
                    ? `${formatAmount(position.claimableBase, pool.baseDecimals, 8)} ${baseSymbol} + ${formatAmount(position.claimableQuote, pool.quoteDecimals, 6)} ${quoteSymbol}`
                    : '-'}
                  {claimableUsd !== undefined && hasFees && <span style={{ color: muted }}> ({formatPrice(claimableUsd)})</span>}
                </StatRow>
                {access && !gate.allowed && gate.message && <V4Notice testId="v4-detail-access">{gate.message}</V4Notice>}
                <div className="pt-2 flex flex-wrap gap-3">
                  <Link to={`/add/${pair}`} className="no-underline flex items-center justify-center flex-1" style={actionStyle}>
                    Add
                  </Link>
                  <Link to={`/remove/${pair}`} className="no-underline flex items-center justify-center flex-1" style={actionStyle}>
                    Remove
                  </Link>
                  <button
                    onClick={claim}
                    disabled={!hasFees || claiming}
                    className="flex items-center justify-center flex-1"
                    style={{ ...actionStyle, opacity: hasFees && !claiming ? 1 : 0.5, cursor: hasFees ? 'pointer' : 'default' }}
                    data-testid="v4-detail-claim"
                  >
                    {claiming ? 'Claiming…' : 'Claim fees'}
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', justifyContent: 'center', padding: '32px 0' }}>
                <ConnectButton.Custom>
                  {({ openConnectModal, mounted }) => (
                    <button onClick={openConnectModal} disabled={!mounted} style={{ ...actionStyle, height: 48, fontSize: 16, padding: '12px 24px', cursor: 'pointer' }}>
                      Connect wallet
                    </button>
                  )}
                </ConnectButton.Custom>
              </div>
            )}
          </div>

          {/* Parameters */}
          <div className="p-[16px] sm:p-[24px]" style={panelStyle} data-testid="v4-detail-params">
            <span className="block mb-4" style={panelTitleStyle}>Pool parameters</span>
            <div className="space-y-3">
              <StatRow label="Swap fee">{percent(pool.params.fee)}</StatRow>
              <StatRow label="Non-LP share of fees">{percent(pool.nonLpShare)}</StatRow>
              <StatRow label="Sell / buy spread">{percent(pool.params.sellSpread)} / {percent(pool.params.buySpread)}</StatRow>
              <StatRow label="Kappa (base / quote)">{pool.params.kBase / 1e8} / {pool.params.kQuote / 1e8}</StatRow>
              <StatRow label="Lambda">{pool.params.lambda / 1e8}</StatRow>
              <StatRow label="Gamma (inventory limit)">{percent(pool.params.gamma)}</StatRow>
              <StatRow label="Compress">{percent(pool.params.compress)}</StatRow>
              <StatRow label="Feed / AMM discrepancy limit">{percent(pool.params.disThreshold)} / {percent(pool.params.ammDisThreshold)}</StatRow>
              <StatRow label="Feed weight (leg 1)">{percent(pool.params.wLeg1)}</StatRow>
            </div>
          </div>

          {/* Oracle + identity */}
          <div className="p-[16px] sm:p-[24px]" style={panelStyle} data-testid="v4-detail-oracle">
            <span className="block mb-4" style={panelTitleStyle}>Oracle &amp; access</span>
            <div className="space-y-3">
              <StatRow label="Price feeds">{feeds ? `${feeds.feedIds.length} Pyth feed${feeds.feedIds.length === 1 ? '' : 's'}` : '…'}</StatRow>
              <StatRow label="AMM references">{feeds ? feeds.ammSources.length : '…'}</StatRow>
              <StatRow label="Max price age">{feeds ? `${formatNumber(feeds.maxPriceAge)} s` : '…'}</StatRow>
              <StatRow label="Deposits">
                {access ? (access.mode === V4_DEPOSIT_MODE.RESTRICTED ? 'Allow-listed wallets only' : 'Open to everyone') : '…'}
              </StatRow>
              <StatRow label="Curator">
                <a href={getEtherscanLink(chainId, pool.curator, 'address')} target="_blank" rel="noreferrer" style={{ color: '#D8A072' }}>
                  {short(pool.curator)}
                </a>
              </StatRow>
              <StatRow label="Oracle id"><span title={pool.oracleId}>{short(pool.oracleId)}</span></StatRow>
              <StatRow label="Pool id"><span title={pool.id}>{short(pool.id)}</span></StatRow>
            </div>
          </div>
        </div>

        <div className="p-[16px] sm:p-[24px]" style={{ ...panelStyle, color: muted, fontFamily: 'Inter', fontSize: 14 }} data-testid="v4-detail-charts-empty">
          Price, volume and fee charts need an indexer, which BrownFi V4 does not have yet. Everything above is read live from
          the contracts.
        </div>
      </div>
    </PageWrapper>
  )
}
