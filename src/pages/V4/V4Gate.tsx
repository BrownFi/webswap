import type { ReactNode } from 'react'
import { useActiveWeb3React } from 'hooks'
import { useVersion } from 'hooks/useVersion'
import { isV4 } from 'lib/sdk/constants/addresses'
import { BodyWrapper } from 'pages/AppBody'

/**
 * Guards a route that has no meaning on a V4 chain (OP Mainnet).
 *
 * Swap, pools, pool detail, add and remove run on the shared V2/V3 pages, which
 * take V4 data through adapters. What is left here is a screen built on something
 * V4 does not have — Pool Finder imports pair contracts by address — so on a V4
 * chain it is replaced by a short notice saying why (`reason`).
 *
 * On every other chain this renders `children` untouched.
 */
export function V4Gate({ children, reason }: { children: ReactNode; reason?: string }) {
  const { chainId } = useActiveWeb3React()
  const { version } = useVersion({ chainId })

  if (!isV4(version)) return <>{children}</>

  return (
    <BodyWrapper data-testid="v4-unsupported">
      <div style={{ fontFamily: 'Inter, sans-serif', padding: '24px 8px', textAlign: 'center' }}>
        <div style={{ color: '#FBFBFD', fontSize: '20px', fontWeight: 600, lineHeight: '30px' }}>
          Not available on BrownFi V4
        </div>
        <p style={{ color: '#B8ADA4', fontSize: '14px', lineHeight: '22px', margin: '12px auto 0', maxWidth: '440px' }}>
          {reason ?? 'This screen works with BrownFi V2 and V3 pools only. Switch to another network to use it.'}
        </p>
      </div>
    </BodyWrapper>
  )
}
