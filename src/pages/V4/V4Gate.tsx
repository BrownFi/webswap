import type { ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { useActiveWeb3React } from 'hooks'
import { useVersion } from 'hooks/useVersion'
import { isV4 } from 'lib/sdk/constants/addresses'
import { BodyWrapper } from 'pages/AppBody'

/**
 * Chooses between the V2/V3 page and its V4 counterpart for one route.
 *
 * The V2/V3 pages are built on the pair/router SDK (pair addresses, CREATE2, V2/V3
 * router ABIs). None of that exists on V4, where a pool is a bytes32 PoolId behind
 * the Core hook — so on a V4 chain (OP Mainnet) the legacy page is never mounted.
 * It is replaced by `v4` (the screen built on lib/sdk/v4), or, for a route V4 does
 * not support, by a short notice saying why (`reason`).
 *
 * On every other chain this renders `children` untouched.
 * The chain is the one in the URL for /pool/:chainId/..., else the active chain.
 */
export function V4Gate({ children, v4, reason }: { children: ReactNode; v4?: ReactNode; reason?: string }) {
  const { chainId: activeChainId } = useActiveWeb3React()
  const { chainId: chainIdParam } = useParams<{ chainId?: string }>()
  const chainId = chainIdParam ? Number(chainIdParam) : activeChainId
  const { version } = useVersion({ chainId })

  if (!isV4(version)) return <>{children}</>
  if (v4) return <>{v4}</>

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
