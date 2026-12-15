import { useState } from 'react'
import { formatUnits, type Address, type Hex } from 'viem'
import { useToast } from 'containers/ToastProvider'
import { useV4Position, useV4SendTransaction } from 'hooks/useV4'
import { buildV4ClaimFeesTx, getV4Deployment } from 'lib/sdk/v4'
import { decodeContractError } from 'utils/decodeContractError'
import { formatNumber, formatPrice } from 'utils/prices'
import { isUserRejection } from 'utils/zapErrors'
import type { PairStatsV4 } from 'utils/v4PairStats'

interface Side {
  symbol: string
  decimals: number
  /** USD price, 0 when unknown. */
  price: number
}

/**
 * V4-only rows of the "Your position" card: LP fees are not auto-compounded into the
 * reserves on V4 — they wait in the Core until the holder claims them — so the card
 * shows what is claimable and offers the claim. Renders nothing while there is
 * nothing to claim and `hideWhenEmpty` is set (an account without a position).
 */
export function V4UnclaimedFees({
  chainId,
  v4,
  account,
  base,
  quote,
  hideWhenEmpty,
}: {
  chainId: number
  v4: PairStatsV4
  account: string
  base: Side
  quote: Side
  hideWhenEmpty?: boolean
}) {
  const deployment = getV4Deployment(chainId)
  const { data: position } = useV4Position(chainId, { id: v4.poolId as Hex, lpToken: v4.lpToken as Address }, account)
  const sendTransaction = useV4SendTransaction()
  const { createToast } = useToast()
  const [claiming, setClaiming] = useState(false)

  const hasFees = !!position && (position.claimableBase > 0n || position.claimableQuote > 0n)
  if (!deployment || (hideWhenEmpty && !hasFees)) return null

  const amount = (raw: bigint | undefined, side: Side) =>
    raw === undefined ? '—' : `${formatNumber(Number(formatUnits(raw, side.decimals)), { maximumFractionDigits: 8 })} ${side.symbol}`
  const usd =
    position && base.price > 0 && quote.price > 0
      ? Number(formatUnits(position.claimableBase, base.decimals)) * base.price +
        Number(formatUnits(position.claimableQuote, quote.decimals)) * quote.price
      : undefined

  const claim = async () => {
    setClaiming(true)
    try {
      await sendTransaction(buildV4ClaimFeesTx(deployment, v4.poolId as Hex), `Claim ${base.symbol}/${quote.symbol} V4 fees`)
    } catch (error) {
      if (!isUserRejection(error)) {
        createToast(decodeContractError(error, 'Claim failed. Please try again.') ?? 'Claim failed.', 'error')
      }
    } finally {
      setClaiming(false)
    }
  }

  const text = { fontFamily: 'Inter', fontSize: '13px' } as const
  return (
    <div data-testid="v4-unclaimed-fees">
      <div style={{ borderTop: '1px solid #2F2823', margin: '12px 0 8px' }} />
      <div className="flex items-start justify-between gap-2" style={text}>
        <span style={{ color: '#978A80' }}>Unclaimed fees</span>
        <span style={{ color: '#FBFBFD', fontWeight: 500, textAlign: 'right' }}>
          <span className="block">{amount(position?.claimableBase, base)}</span>
          <span className="block">{amount(position?.claimableQuote, quote)}</span>
          {usd !== undefined && hasFees && <span className="block" style={{ color: '#978A80' }}>({formatPrice(usd)})</span>}
        </span>
      </div>
      <button
        type="button"
        onClick={claim}
        disabled={!hasFees || claiming}
        data-testid="v4-claim-fees"
        className="inline-flex items-center justify-center w-full"
        style={{
          marginTop: '10px',
          background: 'transparent',
          border: '1px solid #493E35',
          borderRadius: '8px',
          padding: '10px',
          fontFamily: 'Inter',
          fontSize: '14px',
          fontWeight: 500,
          color: '#FBFBFD',
          cursor: hasFees && !claiming ? 'pointer' : 'default',
          opacity: hasFees && !claiming ? 1 : 0.5,
        }}
      >
        {claiming ? 'Claiming…' : 'Claim fees'}
      </button>
    </div>
  )
}
