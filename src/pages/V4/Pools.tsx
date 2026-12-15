import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AutoColumn } from 'components/Column'
import { DoubleCurrencyLogo } from 'components/DoubleLogo'
import { Flex } from 'components/Rebass'
import { useActiveWeb3React } from 'hooks'
import { useV4DepositAccess, useV4Pools, useV4Position, useV4UsdPrices } from 'hooks/useV4'
import { V4_DEPOSIT_MODE, v4RateToPercent, v4RemovePreview, type V4Pool } from 'lib/sdk/v4'
import { EmptyProposals, PageWrapper, TitleRow } from 'pages/Pool/styleds'
import { TYPE } from 'theme'
import { formatPrice } from 'utils/prices'
import { muted, useV4PoolTokens, v4UsdValue } from './helpers'

const cell = { flex: 1, textAlign: 'left' as const, fontFamily: 'Inter', fontWeight: 500, fontSize: '16px', color: '#FBFBFD' }
const actionStyle = {
  background: '#985C2A',
  borderRadius: '8px',
  padding: '8px 14px',
  fontFamily: 'Inter',
  fontWeight: 500,
  fontSize: '14px',
  color: 'white',
}

function PoolRow({ pool, search }: { pool: V4Pool; search: string }) {
  const navigate = useNavigate()
  const { account, chainId } = useActiveWeb3React()
  const { base, quote } = useV4PoolTokens(pool)
  const usd = useV4UsdPrices(chainId, pool)
  const { data: position } = useV4Position(chainId, pool, account)
  const { data: access } = useV4DepositAccess(chainId, pool.id, account)

  const tvl = v4UsdValue(pool, { base: pool.reserveBase, quote: pool.reserveQuote }, usd)
  const mine = position && position.shares > 0n ? v4UsdValue(pool, v4RemovePreview(pool, position.shares), usd) : undefined
  const name = `${base?.symbol ?? '…'}/${quote?.symbol ?? '…'}`
  if (search && !name.toLowerCase().includes(search.toLowerCase())) return null

  const detail = `/pool/${chainId}/${pool.id}`
  const pair = `${pool.base}/${pool.quote}?pool=${pool.id}`
  return (
    <div
      data-testid="v4-pool-row"
      role="link"
      onClick={() => navigate(detail)}
      className="flex items-center max-md:flex-wrap max-md:gap-3 cursor-pointer hover:bg-[#2F2823]"
      style={{ padding: '16px 12px', gap: '8px', border: '1px solid #2F2823', borderRadius: '12px', background: '#120F0D' }}
    >
      <div className="flex items-center gap-2 sm:gap-3 min-w-0 max-md:w-full" style={{ flex: 2 }}>
        <DoubleCurrencyLogo currency0={base} currency1={quote} size={40} />
        <div className="flex flex-col gap-1 min-w-0">
          <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '18px', color: '#FBFBFD' }}>{name}</span>
          <span className="flex items-center gap-2" style={{ fontFamily: 'Inter', fontWeight: 500, fontSize: '13px', color: muted }}>
            V4 · {v4RateToPercent(pool.params.fee)}% fee
            {access?.mode === V4_DEPOSIT_MODE.RESTRICTED && (
              <span className="px-2 py-0.5 rounded" style={{ background: '#2F2823', color: '#D8A072' }} data-testid="v4-private-badge">
                Private
              </span>
            )}
          </span>
        </div>
      </div>
      <span style={cell} data-testid="v4-pool-tvl">
        <span className="md:hidden" style={{ color: muted, fontSize: 13 }}>TVL </span>
        {tvl === undefined ? '-' : formatPrice(tvl)}
      </span>
      {/* No indexer for V4 yet: volume and fee yield are not known, so they are not shown as numbers. */}
      <span style={cell} className="max-md:hidden" title="Needs an indexer, which V4 does not have yet">-</span>
      <span style={cell} className="max-md:hidden" title="Needs an indexer, which V4 does not have yet">-</span>
      <span style={cell} data-testid="v4-pool-position">
        <span className="md:hidden" style={{ color: muted, fontSize: 13 }}>Your position </span>
        {!account ? '-' : position && position.shares > 0n ? (mine === undefined ? 'Yes' : formatPrice(mine)) : '-'}
      </span>
      <span className="flex gap-2 max-md:w-full" style={{ flex: 1.4 }} onClick={(e) => e.stopPropagation()}>
        <Link to={`/add/${pair}`} className="no-underline" style={actionStyle}>
          Add
        </Link>
        {position && position.shares > 0n && (
          <Link to={`/remove/${pair}`} className="no-underline" style={actionStyle}>
            Remove
          </Link>
        )}
      </span>
    </div>
  )
}

/** Pool list on a V4 chain: every pool registered on the Core, read on-chain. */
export default function V4Pools() {
  const { chainId } = useActiveWeb3React()
  const { data: pools, isLoading, isError, refetch } = useV4Pools(chainId)
  const [search, setSearch] = useState('')
  const sorted = useMemo(
    () => [...(pools ?? [])].sort((a, b) => (a.reserveBase === b.reserveBase ? 0 : a.reserveBase > b.reserveBase ? -1 : 1)),
    [pools],
  )

  return (
    <PageWrapper data-testid="v4-pools">
      <AutoColumn gap="md" justify="center" className="p-[12px] pt-[16px] sm:pt-[24px] lg:p-[24px]">
        <AutoColumn className="gap-4 sm:gap-6" style={{ width: '100%', display: 'flex', flexDirection: 'column' }}>
          <TitleRow padding="0">
            <Flex alignItems="center" className="gap-4 flex-wrap">
              <span
                className="text-[24px] sm:text-[36px] leading-[32px] sm:leading-[44px]"
                style={{ fontFamily: 'Inter', fontWeight: 600, letterSpacing: '-0.02em', color: '#FBFBFD' }}
              >
                Liquidity Pools
              </span>
              <span className="px-3 py-1 rounded-md" style={{ background: '#2F2823', color: '#D8A072', fontFamily: 'Inter', fontWeight: 600, fontSize: 14 }}>
                V4
              </span>
            </Flex>
          </TitleRow>

          <div className="relative">
            <input
              type="text"
              placeholder="Search token"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{
                height: '48px',
                background: '#120F0D',
                border: '1px solid #2F2823',
                borderRadius: '8px',
                padding: '12px 16px',
                fontFamily: 'Inter',
                fontWeight: 500,
                fontSize: '16px',
                color: '#FBFBFD',
                outline: 'none',
              }}
              className="placeholder-[#978A80] w-full sm:w-[300px]"
            />
          </div>

          {isLoading ? (
            <div className="animate-pulse rounded" style={{ height: 76, background: '#2F2823' }} data-testid="v4-pools-loading" />
          ) : isError ? (
            <EmptyProposals>
              <TYPE.body color={muted} textAlign="center">
                Could not read the pools from the network.{' '}
                <a role="button" className="underline cursor-pointer" onClick={() => refetch()}>
                  Try again
                </a>
              </TYPE.body>
            </EmptyProposals>
          ) : sorted.length === 0 ? (
            <EmptyProposals data-testid="v4-pools-empty">
              <TYPE.body color={muted} textAlign="center">
                No BrownFi V4 pool exists on this network yet. Pools are created by registered curators and appear here as
                soon as they are registered.
              </TYPE.body>
            </EmptyProposals>
          ) : (
            <>
              <div
                className="hidden md:flex items-center"
                style={{ padding: '8px 12px', fontFamily: 'Inter', fontWeight: 500, fontSize: '13px', color: muted, gap: '8px' }}
              >
                <span style={{ flex: 2 }}>Pool</span>
                <span style={{ flex: 1 }}>TVL</span>
                <span style={{ flex: 1 }}>24h Volume</span>
                <span style={{ flex: 1 }}>Fee APY</span>
                <span style={{ flex: 1 }}>Your position</span>
                <span style={{ flex: 1.4 }} />
              </div>
              <AutoColumn gap="12px">
                {sorted.map((pool) => (
                  <PoolRow key={pool.id} pool={pool} search={search} />
                ))}
              </AutoColumn>
            </>
          )}
        </AutoColumn>
      </AutoColumn>
    </PageWrapper>
  )
}
