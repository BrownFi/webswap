import type { CSSProperties, ReactNode } from 'react'

const rowText: CSSProperties = { fontFamily: 'Inter', fontWeight: 500, fontSize: '14px', color: '#C4B89A' }

/** One "label … value" line, in the style of the swap details panel. */
export function DetailRow({ label, children, testId }: { label: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <div className="flex justify-between items-center gap-3" data-testid={testId}>
      <span style={rowText}>{label}</span>
      <span style={{ ...rowText, textAlign: 'right' }}>{children}</span>
    </div>
  )
}

/** The white 16px line used inside the pool stat / position panels. */
export function StatRow({ label, children, testId }: { label: ReactNode; children: ReactNode; testId?: string }) {
  const style: CSSProperties = { fontFamily: 'Inter', fontWeight: 500, fontSize: '16px', color: 'white' }
  return (
    <div className="flex flex-wrap justify-between items-center gap-1" data-testid={testId}>
      <span style={style}>{label}</span>
      <span className="text-[14px] sm:text-[16px]" style={{ ...style, fontSize: undefined, textAlign: 'right' }}>
        {children}
      </span>
    </div>
  )
}

/** Amber inline notice (private pool, missing pool, wrap hint). */
export function V4Notice({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div
      data-testid={testId}
      style={{
        padding: '10px 12px',
        borderRadius: 8,
        background: 'rgba(216, 160, 114, 0.08)',
        border: '1px solid rgba(216, 160, 114, 0.30)',
        fontFamily: 'Inter',
        fontSize: 13,
        fontWeight: 500,
        lineHeight: '20px',
        color: '#D8A072',
      }}
    >
      {children}
    </div>
  )
}
