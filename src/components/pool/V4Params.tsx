import { formatNumberLambda } from 'utils/prices'
import type { PairStatsV4 } from 'utils/v4PairStats'

/** `0x8acdee99…4dbf` — a bytes32 PoolId cut the way addresses are. */
export const shortenPoolId = (id: string) => `${id.slice(0, 6)}...${id.slice(-4)}`

// The V4 counterpart of the Lambda / kB / kQ / FeeSplit + V3ExtraParams strip on the
// pool list rows and the pool detail header. Same inline <span> list, but the items
// are V4's own parameters under their contract names (BFV4Types.Params from
// Lens.getPool), as fractions like the V3 strip — not V3 names V4 does not have.
// The swap fee is left out for the same reason as on V3: it is the green badge
// next to the pair name.
export function V4Params({ v4 }: { v4: PairStatsV4 }) {
  const { params } = v4
  const items: { label: string; value: number }[] = [
    { label: 'Lambda', value: params.lambda },
    { label: 'kBase', value: params.kBase },
    { label: 'kQuote', value: params.kQuote },
    { label: 'nonLpShare', value: v4.nonLpShare },
    { label: 'Compress', value: params.compress },
    { label: 'sellSpread', value: params.sellSpread },
    { label: 'buySpread', value: params.buySpread },
    { label: 'disThreshold', value: params.disThreshold },
    { label: 'ammDisThreshold', value: params.ammDisThreshold },
    { label: 'wLeg1', value: params.wLeg1 },
    { label: 'gamma', value: params.gamma },
  ]
  return (
    <>
      {items.map(({ label, value }) => (
        <span key={label}>
          {label}: {formatNumberLambda(value, { maximumFractionDigits: 6 })}
        </span>
      ))}
      <span>tickSpacing: {v4.tickSpacing}</span>
    </>
  )
}

/** "Private" tag of a pool whose deposits are allow-listed. Sized like the Beta tag next to it. */
export function PrivatePoolTag({ size = 'sm' }: { size?: 'xs' | 'sm' | 'md' }) {
  return (
    <span
      data-testid="v4-private-badge"
      title="Only wallets allowed by the pool curator can add liquidity. Anyone can swap."
      style={{
        background: '#5B4A8A',
        borderRadius: size === 'md' ? '999px' : '6px',
        padding: size === 'md' ? '3px 10px' : size === 'xs' ? '1px 6px' : '2px 8px',
        fontFamily: 'Inter',
        fontSize: size === 'xs' ? '10px' : '11px',
        fontWeight: 500,
        color: '#fff',
        whiteSpace: 'nowrap',
      }}
    >
      Private
    </span>
  )
}
