import type { ReactNode } from 'react'
import { useParams } from 'react-router-dom'
import { useActiveWeb3React } from 'hooks'
import { useVersion } from 'hooks/useVersion'
import { isV4 } from 'lib/sdk/constants/addresses'
import { BodyWrapper } from 'pages/AppBody'

/**
 * Keeps the V2/V3 pages off V4.
 *
 * Swap, Pool, Pool detail, Add, Remove and Pool Finder are built on the pair/router
 * SDK (pair addresses, CREATE2, V2/V3 router ABIs). None of that exists on V4, where a
 * pool is a bytes32 PoolId behind the Core hook, so on a V4 chain (OP Mainnet) they
 * would resolve empty router/factory addresses and fail in many small ways. Until the
 * V4 screens are built on the read layer in lib/sdk/v4, those routes render this
 * notice instead of mounting the legacy page.
 *
 * The chain is the one in the URL for /pool/:chainId/..., else the active chain.
 */
export function V4Gate({ children }: { children: ReactNode }) {
  const { chainId: activeChainId } = useActiveWeb3React()
  const { chainId: chainIdParam } = useParams<{ chainId?: string }>()
  const chainId = chainIdParam ? Number(chainIdParam) : activeChainId
  const { version } = useVersion({ chainId })

  if (!isV4(version)) return <>{children}</>

  return (
    <BodyWrapper data-testid="v4-coming-soon">
      <div style={{ fontFamily: 'Inter, sans-serif', padding: '24px 8px', textAlign: 'center' }}>
        <div style={{ color: '#FBFBFD', fontSize: '20px', fontWeight: 600, lineHeight: '30px' }}>
          BrownFi V4 is coming to OP Mainnet
        </div>
        <p style={{ color: '#B8ADA4', fontSize: '14px', lineHeight: '22px', margin: '12px auto 0', maxWidth: '440px' }}>
          The V4 contracts are deployed here as a trial. Swap and liquidity for V4 are not available in the app yet.
          Switch to another network to use BrownFi V2 and V3.
        </p>
      </div>
    </BodyWrapper>
  )
}
