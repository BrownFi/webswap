/** "Private" tag of a V4 pool whose deposits are restricted — the same tag the pool list shows. */
export function V4PrivateBadge() {
  return (
    <span
      className="px-2 py-0.5 rounded"
      style={{ background: '#2F2823', color: '#D8A072', fontFamily: 'Inter', fontWeight: 500, fontSize: '13px' }}
      data-testid="v4-private-badge"
    >
      Private
    </span>
  )
}
