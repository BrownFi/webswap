import type { ReactNode } from 'react'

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
