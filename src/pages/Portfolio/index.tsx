import { VERSION, versionLabel, versionToSlug } from 'lib/sdk/constants/addresses'
import { isV3Like } from '@brownfi/sdk'
/**
 * My Portfolio page — ALL-CHAIN view of the connected user's LP positions,
 * with aggregate stats up top and a sortable per-position table below. Closed
 * positions (lp = 0 but historical PnL exists) live in a collapsed section
 * underneath the active list.
 *
 * Data comes from `usePortfolio`, which fans out V3 indexer queries across
 * every indexer chain and merges by descending USD value. BrownFi V2 is archived
 * (no indexer): LP tokens still held there are read on-chain and listed in their
 * own section at the bottom, each with a link to withdraw. Each row carries its
 * chain + version badge so the unified list tells the user where each position
 * lives — no chain-switching needed.
 */
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AutoColumn } from 'components/Column'
import { DoubleCurrencyLogo, DoubleCurrencySymbol } from 'components/DoubleLogo'
import { Currency, ETHER, Token, WETH } from '@brownfi/sdk'
import { Address, checksumAddress } from 'viem'
import { useActiveWeb3React } from 'hooks'
import { availableChains } from 'connectors'
import ConnectWallet from 'components/ConnectWallet'
import { EmptyProposals, PageWrapper, TitleRow } from 'pages/Pool/styleds'
import { TYPE } from 'theme'
import { Flex } from 'components/Rebass'
import { usePortfolio, type PortfolioPosition } from './usePortfolio'
import { useArchivedV2Positions, type ArchivedV2Position } from './useArchivedV2Positions'
import { useChainGuard } from 'hooks/useChainGuard'
import { formatNumber } from 'utils/prices'

const labelStyle = { fontFamily: 'Inter', fontSize: '12px', fontWeight: 500, color: '#978A80' } as const

function fmtUsd(n: number, opts?: { showSign?: boolean }) {
  if (!Number.isFinite(n) || n === 0) return '$0.00'
  const sign = opts?.showSign && n > 0 ? '+' : ''
  const abs = Math.abs(n)
  const formatted =
    abs >= 1_000_000
      ? `$${(abs / 1_000_000).toFixed(2)}M`
      : abs >= 1_000
        ? `$${(abs / 1_000).toFixed(2)}K`
        : abs >= 1
          ? `$${abs.toFixed(2)}`
          : `$${abs.toFixed(4)}`
  return n < 0 ? `-${formatted}` : `${sign}${formatted}`
}

function fmtPct(n: number) {
  if (!Number.isFinite(n)) return '0.00%'
  return `${n >= 0 ? '+' : ''}${(n * 100).toFixed(2)}%`
}

// Pool fee APR straight from the indexer's `apr` field. Two-decimal percent.
// Falls back to a dash when unavailable so empty cells don't read as "0%".
function fmtApr(n: number | string | undefined): string {
  if (n === undefined || n === null) return '—'
  const v = typeof n === 'number' ? n : Number(n)
  if (!Number.isFinite(v) || v === 0) return '—'
  return `${v.toFixed(2)}%`
}

function pnlColor(n: number) {
  if (n > 0) return '#83CF84'
  if (n < 0) return '#FF7A95'
  return '#978A80'
}

// Stats bar mirroring pages/Pool/index.tsx's PoolStatsBar — same chassis
// (dark brown solid card, orange value, white label, grey sub) so the
// Portfolio page reads as a sibling of Pool rather than its own visual
// dialect. First card spans 2 cols on mobile so the primary stat (Total
// Value) gets prominence in the narrow viewport.
//
// `subColor` lets PnL / vs-HODL cards tint their sub text green or red
// without breaking the uniform orange-value language — the value itself
// stays neutral, the sub line carries the sign signal.
function PortfolioStatsBar({
  stats,
  isLoading,
}: {
  stats: {
    label: string
    value: string
    sub?: string
    subColor?: string
  }[]
  isLoading?: boolean
}) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
      {stats.map((stat, index) => (
        <div
          key={`${stat.label}-${index}`}
          className={`relative overflow-hidden flex flex-col gap-[4px] sm:gap-[8px] p-[12px] sm:p-[20px] items-center md:items-start text-center md:text-left ${
            index === 0 ? 'col-span-2 md:col-span-1' : ''
          }`}
          style={{
            background: '#2F2823',
            borderRadius: '12px',
          }}
        >
          {isLoading ? (
            <>
              <div className="animate-pulse rounded h-[16px] sm:h-[20px] w-[60%]" style={{ background: '#493E35' }} />
              <div className="animate-pulse rounded h-[22px] sm:h-[28px] w-[80%]" style={{ background: '#493E35' }} />
              <div className="animate-pulse rounded h-[14px] sm:h-[18px] w-[50%]" style={{ background: '#493E35' }} />
            </>
          ) : (
            <>
              <span className="text-[11px] sm:text-[14px]" style={{ fontFamily: 'Inter', fontWeight: 500, lineHeight: '1.4', color: '#FBFBFD' }}>
                {stat.label}
              </span>
              <span
                className="text-[16px] sm:text-[22px] leading-[22px] sm:leading-[28px]"
                style={{
                  fontFamily: 'Inter',
                  fontWeight: 700,
                  letterSpacing: '-0.02em',
                  color: '#D8A072',
                }}
              >
                {stat.value}
              </span>
              {stat.sub && (
                <span
                  className="text-[10px] sm:text-[13px]"
                  style={{ fontFamily: 'Inter', fontWeight: 400, lineHeight: '1.4', letterSpacing: '-0.02em', color: stat.subColor ?? '#978A80' }}
                >
                  {stat.sub}
                </span>
              )}
            </>
          )}
        </div>
      ))}
    </div>
  )
}

// Version pill rendered next to each position. Distinct from BrownFi's
// V2/V3 toggle elsewhere — this is a read-only badge so the user knows
// which contract surface holds the position.
function VersionBadge({ version }: { version: PortfolioPosition['version'] }) {
  const v3 = version === 'hemi' || isV3Like(version)
  return (
    <span
      style={{
        padding: '2px 6px',
        borderRadius: '6px',
        background: v3 ? 'rgba(196, 148, 58, 0.12)' : 'rgba(151, 138, 128, 0.12)',
        border: `1px solid ${v3 ? 'rgba(196, 148, 58, 0.35)' : 'rgba(151, 138, 128, 0.35)'}`,
        fontFamily: 'Inter',
        fontSize: '10px',
        fontWeight: 600,
        color: v3 ? '#C4943A' : '#CFC7C1',
        letterSpacing: '0.04em',
      }}
    >
         {version === 'hemi' ? 'Hemi' : versionLabel(version)}
    </span>
  )
}

function PositionRow({ position }: { position: PortfolioPosition }) {
  const navigate = useNavigate()
  // chainId is per-position now — the position lives on whichever chain
  // the indexer query returned it from, NOT the currently-active wallet
  // chain. The route below also uses position.chainId so the pool detail
  // page lands on the right network without forcing the user to switch
  // wallets first.
  const positionChainId = position.chainId

  // Look up the chain metadata (icon + name) from connectors. availableChains
  // is the same registry the header chain selector renders from, so the
  // icons stay visually consistent with the rest of the app.
  const chainMeta = useMemo(() => availableChains.find((c) => c.id === positionChainId), [positionChainId])

  // The pair token entities from the indexer are raw shapes — wrap them in
  // SDK Token objects so DoubleCurrencyLogo gets a normalized currency
  // input (it uses currency.symbol + addresses for icon resolution).
  // Unwrap WETH/WBERA/WHYPE/etc. → ETHER so the symbol matches the
  // shouldReverse whitelist (which stores entries like "USDC.e/BERA",
  // not "USDC.e/WBERA"). Without this Portfolio renders wrapped names
  // and the whitelist match fails, so pools that should display as
  // BERA/USDC.e were stuck on USDC.e/BERA.
  const { token0, token1 } = position.pair
  const c0: Currency = useMemo(() => {
    const t = new Token(positionChainId, checksumAddress(token0.id as Address), token0.decimals, token0.symbol, token0.name)
    const weth = WETH[positionChainId]
    return weth && t.equals(weth) ? ETHER : t
  }, [token0, positionChainId])
  const c1: Currency = useMemo(() => {
    const t = new Token(positionChainId, checksumAddress(token1.id as Address), token1.decimals, token1.symbol, token1.name)
    const weth = WETH[positionChainId]
    return weth && t.equals(weth) ? ETHER : t
  }, [token1, positionChainId])

  // Pass version as query param so PoolDetail hits the right indexer.
  // Without this, the detail page falls back to the user's global V2/V3
  // toggle from Redux — clicking a V2 position while Redux is on V3 (or
  // vice versa) would query the wrong indexer and "Pool not found".
  const handleClick = () => {
    if (position.version === 'hemi') return
    navigate(`/pool/${positionChainId}/${position.pair.id}?v=${versionToSlug(position.version)}`)
  }

  const pnlPct = position.basePortfolio > 0 ? position.unrealizedPnL / position.basePortfolio : 0

  // Sub-line under the pair name. We deliberately DON'T show the token-
  // amount breakdown here — the USD Value column already tells the user
  // what the position is worth, and the breakdown adds visual noise for
  // most users. Pool share % gives context that USD value can't ("am I a
  // big or small LP in this pool?") and staying it. Staked-LP indicator
  // is appended only when relevant.
  const totalUserLp = position.lp + position.stakeLP
  const totalSupplyNum = Number(position.pair.totalSupply) || 0
  const sharePct = totalSupplyNum > 0 ? (totalUserLp / totalSupplyNum) * 100 : 0
  const subLineParts: string[] = []
  if (sharePct > 0) subLineParts.push(`${sharePct < 0.01 ? '<0.01' : sharePct.toFixed(2)}% of pool`)
  if (position.stakeLP > 0) subLineParts.push(`${formatNumber(position.stakeLP, { maximumFractionDigits: 4 })} staked`)
  const subLine = subLineParts.join(' · ')

  return (
    <div
      role={position.version === 'hemi' ? undefined : 'button'}
      tabIndex={position.version === 'hemi' ? undefined : 0}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (position.version !== 'hemi' && (e.key === 'Enter' || e.key === ' ')) handleClick()
      }}
      className="flex items-center max-md:flex-wrap max-md:gap-2 cursor-pointer hover:!bg-[#252019]"
      style={{
        padding: '16px',
        gap: '8px',
        minHeight: '60px',
        background: '#1E1915',
        borderRadius: '8px',
        marginBottom: '8px',
        transition: 'background 150ms',
      }}
    >
      <div className="flex items-center gap-3 min-w-0 max-md:w-full" style={{ flex: 2 }}>
        <DoubleCurrencyLogo currency0={c0} currency1={c1} size={32} chainId={positionChainId} />
        <div className="flex flex-col min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span style={{ fontFamily: 'Inter', fontSize: '15px', fontWeight: 600, color: '#FBFBFD' }}>
              <DoubleCurrencySymbol currency0={c0} currency1={c1} chainId={positionChainId} />
            </span>
            <VersionBadge version={position.version} />
            {chainMeta && (
              <span
                title={chainMeta.name}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '4px',
                  padding: '2px 6px',
                  borderRadius: '6px',
                  background: 'rgba(255, 255, 255, 0.06)',
                  border: '1px solid rgba(255, 255, 255, 0.10)',
                }}
              >
                {chainMeta.iconUrl && (
                  <img
                    src={chainMeta.iconUrl as string}
                    alt={chainMeta.name}
                    style={{ width: 12, height: 12, borderRadius: '50%' }}
                  />
                )}
                <span style={{ fontFamily: 'Inter', fontSize: '10px', fontWeight: 600, color: '#CFC7C1', letterSpacing: '0.02em' }}>
                  {chainMeta.name}
                </span>
              </span>
            )}
          </div>
          {/* Sub-line: pool share %. Token amount breakdown intentionally
              omitted — the USD Value column already conveys position size
              and the breakdown adds noise for typical users. */}
          {subLine && (
            <span style={{ ...labelStyle, marginTop: '2px' }}>
              {subLine}
            </span>
          )}
        </div>
      </div>
      <div className="max-md:hidden" style={{ flex: 1, textAlign: 'right' }}>
        <span style={{ fontFamily: 'Inter', fontSize: '15px', fontWeight: 600, color: '#FBFBFD' }}>
          {fmtUsd(position.lpPortfolio)}
        </span>
      </div>
      <div className="max-md:hidden" style={{ flex: 1, textAlign: 'right' }}>
        <span style={{ fontFamily: 'Inter', fontSize: '14px', fontWeight: 500, color: pnlColor(position.unrealizedPnL) }}>
          {fmtUsd(position.unrealizedPnL, { showSign: true })}
        </span>
      </div>
      <div className="max-md:hidden" style={{ flex: 1, textAlign: 'right' }}>
        <span style={{ fontFamily: 'Inter', fontSize: '14px', fontWeight: 500, color: pnlColor(position.unrealizedPnL) }}>
          {fmtPct(pnlPct)}
        </span>
      </div>
      <div className="max-md:hidden" style={{ flex: 1, textAlign: 'right' }}>
        <span style={{ fontFamily: 'Inter', fontSize: '14px', fontWeight: 500, color: '#83CF84' }}>
          {fmtApr(position.pair.apr)}
        </span>
      </div>
    </div>
  )
}

// Compact token amount for the archived rows: enough digits to recognise the
// position, never a rounded-to-zero "0".
function fmtAmount(value: string): string {
  const n = Number(value)
  if (!Number.isFinite(n) || n === 0) return '0'
  if (n < 0.000001) return '<0.000001'
  return formatNumber(n, { maximumFractionDigits: n >= 1 ? 4 : 6 })
}

function ArchivedV2Row({ position }: { position: ArchivedV2Position }) {
  const navigate = useNavigate()
  const { chainId, token0, token1 } = position
  const chainMeta = useMemo(() => availableChains.find((c) => c.id === chainId), [chainId])
  const { matches, targetChainName, switchToTarget, isSwitching } = useChainGuard(chainId)
  const c0 = useMemo(
    () => new Token(chainId, checksumAddress(token0.address as Address), token0.decimals, token0.symbol),
    [chainId, token0],
  )
  const c1 = useMemo(
    () => new Token(chainId, checksumAddress(token1.address as Address), token1.decimals, token1.symbol),
    [chainId, token1],
  )
  const sharePct = position.share * 100

  return (
    <div
      className="flex items-center max-md:flex-wrap max-md:gap-2"
      style={{ padding: '16px', gap: '8px', minHeight: '60px', background: '#1E1915', borderRadius: '8px', marginBottom: '8px' }}
    >
      <div className="flex items-center gap-3 min-w-0 max-md:w-full" style={{ flex: 2 }}>
        <DoubleCurrencyLogo currency0={c0} currency1={c1} size={32} chainId={chainId} />
        <div className="flex flex-col min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span style={{ fontFamily: 'Inter', fontSize: '15px', fontWeight: 600, color: '#FBFBFD' }}>
              {token0.symbol}/{token1.symbol}
            </span>
            <span
              style={{
                padding: '2px 6px',
                borderRadius: '6px',
                border: '1px solid rgba(255, 255, 255, 0.10)',
                fontFamily: 'Inter',
                fontSize: '10px',
                fontWeight: 600,
                color: '#CFC7C1',
                letterSpacing: '0.04em',
              }}
            >
              V2 · Archived
            </span>
            {chainMeta && (
              <span style={{ fontFamily: 'Inter', fontSize: '10px', fontWeight: 600, color: '#CFC7C1', letterSpacing: '0.02em' }}>
                {chainMeta.name}
              </span>
            )}
          </div>
          <span style={{ ...labelStyle, marginTop: '2px' }}>
            {fmtAmount(position.amount0)} {token0.symbol} + {fmtAmount(position.amount1)} {token1.symbol}
            {sharePct > 0 ? ` · ${sharePct < 0.01 ? '<0.01' : sharePct.toFixed(2)}% of pool` : ''}
          </span>
        </div>
      </div>
      <div className="max-md:w-full" style={{ flex: 1, textAlign: 'right' }}>
        <button
          type="button"
          onClick={async () => {
            // The remove page works on the wallet's chain, so get there first.
            if (!matches) {
              await switchToTarget()
              return
            }
            // `?v=v2` is what keeps the remove page on the V2 pair + V2 router.
            navigate(`/remove/${token0.address}/${token1.address}?v=${versionToSlug(VERSION.V2)}`)
          }}
          disabled={isSwitching}
          style={{
            background: '#985C2A',
            border: 'none',
            borderRadius: '8px',
            padding: '8px 14px',
            fontFamily: 'Inter',
            fontSize: '14px',
            fontWeight: 500,
            color: '#FFFFFF',
            cursor: isSwitching ? 'wait' : 'pointer',
            opacity: isSwitching ? 0.7 : 1,
          }}
        >
          {matches ? 'Withdraw' : `Switch to ${targetChainName}`}
        </button>
      </div>
    </div>
  )
}

// BrownFi V2 is archived. This section replaces the V2 rows the indexer used to
// feed: it lists the V2 LP tokens the wallet still holds, read on-chain, so they
// can always be withdrawn. No USD value / PnL / APR — those needed the indexer.
function ArchivedV2Section() {
  const { positions, isLoading, failedChainIds } = useArchivedV2Positions()
  const failedNames = failedChainIds.map((id) => availableChains.find((c) => c.id === id)?.name ?? String(id))

  return (
    <div className="mt-4">
      <div style={{ fontFamily: 'Inter', fontSize: '14px', fontWeight: 600, color: '#FBFBFD', padding: '8px 0 2px' }}>
        BrownFi V2 (archived)
      </div>
      <div style={{ ...labelStyle, fontSize: '13px', lineHeight: '1.5', paddingBottom: '10px', maxWidth: 760 }}>
        V2 is archived: its pools are no longer listed or routed, and value, PnL and history are no longer tracked.
        LP tokens still held in V2 pools are read directly from the chain and can be withdrawn here. LP staked in a
        reward vault is not shown; unstake it first.
      </div>
      {positions.map((p) => (
        <ArchivedV2Row key={`${p.chainId}-${p.pairAddress}`} position={p} />
      ))}
      {isLoading ? (
        <div style={{ ...labelStyle, fontSize: '13px' }}>Checking V2 pools on-chain…</div>
      ) : positions.length === 0 && failedNames.length === 0 ? (
        <div style={{ ...labelStyle, fontSize: '13px' }}>No V2 LP tokens found in this wallet.</div>
      ) : null}
      {failedNames.length > 0 && (
        <div style={{ ...labelStyle, fontSize: '13px', color: '#FF7A95' }}>
          Could not read V2 pools on {failedNames.join(', ')}. Positions there are unknown, not absent; reload to try again.
        </div>
      )}
    </div>
  )
}

function TableHeader() {
  return (
    <div
      className="hidden md:flex items-center"
      style={{
        padding: '8px 16px',
        fontFamily: 'Inter',
        fontWeight: 500,
        fontSize: '14px',
        color: '#978A80',
        gap: '8px',
      }}
    >
      <span style={{ flex: 2 }}>Pool</span>
      <span style={{ flex: 1, textAlign: 'right' }}>Value</span>
      <span style={{ flex: 1, textAlign: 'right' }}>PnL</span>
      <span style={{ flex: 1, textAlign: 'right' }}>ROI</span>
      <span style={{ flex: 1, textAlign: 'right' }}>APR</span>
    </div>
  )
}

export default function Portfolio() {
  const { account } = useActiveWeb3React()
  const { active, small, closed, stats, isLoading, isError } = usePortfolio()
  const [showSmall, setShowSmall] = useState(false)
  const [showClosed, setShowClosed] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')

  // Filter both active + closed buckets by token symbol/name. Same pattern
  // as the Pool list page — case-insensitive substring match. Empty query
  // returns the original lists unchanged. We filter both buckets so a
  // search hit in `closed` still surfaces (user can expand the section to
  // see it).
  const filterByQuery = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return null
    return (p: PortfolioPosition) => {
      const t0 = p.pair.token0
      const t1 = p.pair.token1
      return (
        (t0?.symbol?.toLowerCase() ?? '').includes(q) ||
        (t1?.symbol?.toLowerCase() ?? '').includes(q) ||
        (t0?.name?.toLowerCase() ?? '').includes(q) ||
        (t1?.name?.toLowerCase() ?? '').includes(q)
      )
    }
  }, [searchQuery])
  const activeFiltered = filterByQuery ? active.filter(filterByQuery) : active
  const smallFiltered = filterByQuery ? small.filter(filterByQuery) : small
  const closedFiltered = filterByQuery ? closed.filter(filterByQuery) : closed

  // Hero stats row computed inside the hook; this just renders.
  const heroPnLPct = stats.totalBasePortfolio > 0 ? stats.totalPnL / stats.totalBasePortfolio : 0

  return (
    <PageWrapper>
      <AutoColumn gap="md" justify="center" className="p-[12px] pt-[16px] sm:pt-[24px] lg:p-[24px]">
        <AutoColumn className="gap-4 sm:gap-6" style={{ width: '100%', display: 'flex', flexDirection: 'column' }}>
          <TitleRow padding={'0'}>
            <Flex alignItems="center" className="gap-4">
              <span
                className="text-[24px] sm:text-[36px] leading-[32px] sm:leading-[44px]"
                style={{
                  fontFamily: 'Inter',
                  fontWeight: 600,
                  letterSpacing: '-0.02em',
                  color: '#FBFBFD',
                }}
              >
                My Portfolio
              </span>
            </Flex>
          </TitleRow>

          {!account ? (
            <EmptyProposals style={{ display: 'flex', flexDirection: 'column', gap: 16, alignItems: 'center' }}>
              <TYPE.body color="#978A80" textAlign="center">
                Connect your wallet to view your liquidity positions.
              </TYPE.body>
              {/* ConnectWallet's ButtonPrimary defaults to width:100% via the
                  Base styled component — at page width that produces an
                  awkward stretched button. Wrap in a fixed-width container
                  so the CTA reads as a button, not a banner. */}
              <div style={{ width: 'auto', maxWidth: 240 }}>
                <ConnectWallet />
              </div>
            </EmptyProposals>
          ) : (
            <>
              {/* Hero stats — same chassis as Pool page's PoolStatsBar. The
                  sub-text under Total Value reflects cross-chain aggregation
                  so the user sees both position count AND distinct chains. */}
              <PortfolioStatsBar
                isLoading={isLoading && active.length === 0}
                stats={[
                  {
                    label: 'Total Value',
                    value: fmtUsd(stats.totalValue),
                    sub:
                      stats.activeChainCount > 1
                        ? `${stats.activeCount} positions · ${stats.activeChainCount} chains`
                        : `${stats.activeCount} active`,
                  },
                  {
                    label: 'Total PnL',
                    value: fmtUsd(stats.totalPnL, { showSign: true }),
                    sub: fmtPct(heroPnLPct),
                    subColor: pnlColor(stats.totalPnL),
                  },
                  {
                    label: 'Cost Basis',
                    value: fmtUsd(stats.totalBasePortfolio),
                    sub: 'Total invested',
                  },
                ]}
              />

              {/* Search bar — mirrors Pool list page. Filters both active
                  and closed positions by token symbol/name (case-insensitive
                  substring). Only renders once there's at least one position
                  to filter; pointless on the empty state. */}
              {(active.length > 0 || small.length > 0 || closed.length > 0) && (
                <div className="relative">
                  <input
                    type="text"
                    placeholder="Search token"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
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
              )}

              {isLoading ? (
                <EmptyProposals>
                  <TYPE.body color="#978A80" textAlign="center">
                    Loading positions…
                  </TYPE.body>
                </EmptyProposals>
              ) : isError ? (
                <EmptyProposals>
                  <TYPE.body color="#FF7A95" textAlign="center">
                    Indexer query failed. Try again in a moment.
                  </TYPE.body>
                </EmptyProposals>
              ) : active.length === 0 && small.length === 0 ? (
                <EmptyProposals>
                  <TYPE.body color="#978A80" textAlign="center">
                    You don&apos;t have any active liquidity positions on any supported chain.
                    <br />
                    Open the Pool page to start LPing.
                  </TYPE.body>
                </EmptyProposals>
              ) : active.length > 0 && activeFiltered.length === 0 && smallFiltered.length === 0 ? (
                // Active list is non-empty but the search query filters
                // everything out (of both active + small). Distinct empty state
                // so the user knows it's a search-no-result, not "no positions".
                <EmptyProposals>
                  <TYPE.body color="#978A80" textAlign="center">
                    No active positions match &ldquo;{searchQuery}&rdquo;.
                  </TYPE.body>
                </EmptyProposals>
              ) : activeFiltered.length > 0 ? (
                <>
                  <TableHeader />
                  {activeFiltered.map((p) => (
                    <PositionRow key={p.id} position={p} />
                  ))}
                </>
              ) : null}

              {/* Small positions (< $1) — collapsed by default. Dust bucket so
                  the main list stays uncluttered. Mirrors the Closed section. */}
              {smallFiltered.length > 0 && (
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => setShowSmall((s) => !s)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      padding: '8px 0',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      fontFamily: 'Inter',
                      fontSize: '14px',
                      fontWeight: 500,
                      color: '#978A80',
                    }}
                  >
                    Small positions ({smallFiltered.length}{smallFiltered.length !== small.length ? ` of ${small.length}` : ''})
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 20 20"
                      fill="none"
                      style={{ transform: showSmall ? 'rotate(180deg)' : undefined, transition: 'transform 150ms' }}
                    >
                      <path d="M5 7.5L10 12.5L15 7.5" stroke="#978A80" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                  {showSmall && (
                    <>
                      <TableHeader />
                      {smallFiltered.map((p) => (
                        <PositionRow key={p.id} position={p} />
                      ))}
                    </>
                  )}
                </div>
              )}

              {/* Closed positions — collapsed by default. Useful for users who
                  want to see PnL history from positions they've fully exited. */}
              {closedFiltered.length > 0 && (
                <div className="mt-4">
                  <button
                    type="button"
                    onClick={() => setShowClosed((s) => !s)}
                    style={{
                      background: 'transparent',
                      border: 'none',
                      cursor: 'pointer',
                      padding: '8px 0',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      fontFamily: 'Inter',
                      fontSize: '14px',
                      fontWeight: 500,
                      color: '#978A80',
                    }}
                  >
                    Closed positions ({closedFiltered.length}{closedFiltered.length !== closed.length ? ` of ${closed.length}` : ''})
                    <svg
                      width="14"
                      height="14"
                      viewBox="0 0 20 20"
                      fill="none"
                      style={{ transform: showClosed ? 'rotate(180deg)' : undefined, transition: 'transform 150ms' }}
                    >
                      <path d="M5 7.5L10 12.5L15 7.5" stroke="#978A80" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                  {showClosed && (
                    <>
                      <TableHeader />
                      {closedFiltered.map((p) => (
                        <PositionRow key={p.id} position={p} />
                      ))}
                    </>
                  )}
                </div>
              )}

              <ArchivedV2Section />
            </>
          )}
        </AutoColumn>
      </AutoColumn>
    </PageWrapper>
  )
}
