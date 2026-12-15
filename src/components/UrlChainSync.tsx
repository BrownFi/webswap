import { useEffect, type ReactNode } from 'react'
import { useDispatch } from 'react-redux'
import { useLocation } from 'react-router-dom'
import { useAccount } from 'wagmi'
import { availableChains } from 'connectors'
import { useActiveWeb3React } from 'hooks'
import { useChainGuard } from 'hooks/useChainGuard'
import { BodyWrapper } from 'pages/AppBody'
import { switchChain } from 'state/chainSlice'
import { parseV4PoolRef } from 'utils/v4Links'

/**
 * Makes a screen that works on the app's selected chain (swap, add, remove) follow
 * the chain named in its URL (`?chain=<id>`, see utils/v4Links.ts), so a reloaded,
 * shared or new-tab link restores the same pool whatever chain was selected before.
 *
 * - No `chain` in the URL, or it already is the active chain: renders `children`.
 * - No wallet connected: the app's selected chain is switched to the URL chain
 *   (what picking it in the network selector does), then `children` render.
 * - Wallet connected on another chain: the wallet decides the active chain, so the
 *   user is asked to switch — the same "Switch to {chain}" step the pool detail
 *   page uses. `children` are not mounted meanwhile: they would resolve the URL's
 *   tokens and pool on the wrong chain.
 */
export function UrlChainSync({ children }: { children: ReactNode }) {
  const { search } = useLocation()
  const { chainId: urlChainId } = parseV4PoolRef(search)
  const { chainId: activeChainId } = useActiveWeb3React()
  const { isConnected } = useAccount()
  const dispatch = useDispatch()
  const target = urlChainId === undefined ? undefined : availableChains.find((c) => c.id === urlChainId)
  const mismatch = !!target && target.id !== activeChainId
  const guard = useChainGuard(target?.id)

  useEffect(() => {
    if (mismatch && !isConnected && target) dispatch(switchChain(JSON.parse(JSON.stringify(target))))
  }, [mismatch, isConnected, target, dispatch])

  if (!mismatch) return <>{children}</>
  // Not connected: the effect above switches the app chain; render nothing for that one frame.
  if (!isConnected) return null

  return (
    <BodyWrapper data-testid="url-chain-mismatch">
      <div style={{ fontFamily: 'Inter, sans-serif', padding: '24px 8px', textAlign: 'center' }}>
        <div style={{ color: '#FBFBFD', fontSize: '20px', fontWeight: 600, lineHeight: '30px' }}>
          This link is for {guard.targetChainName}
        </div>
        <p style={{ color: '#B8ADA4', fontSize: '14px', lineHeight: '22px', margin: '12px auto 20px', maxWidth: '440px' }}>
          Your wallet is on another network. Switch to {guard.targetChainName} to open this pool.
        </p>
        <button
          type="button"
          onClick={() => void guard.switchToTarget()}
          disabled={guard.isSwitching}
          style={{
            background: '#985C2A',
            border: 'none',
            borderRadius: '8px',
            padding: '10px 20px',
            fontFamily: 'Inter',
            fontSize: '14px',
            fontWeight: 500,
            color: '#FFFFFF',
            cursor: guard.isSwitching ? 'wait' : 'pointer',
            opacity: guard.isSwitching ? 0.7 : 1,
          }}
        >
          Switch to {guard.targetChainName}
        </button>
      </div>
    </BodyWrapper>
  )
}
