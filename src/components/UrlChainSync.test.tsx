/**
 * A link that names its chain (?chain=<id>, utils/v4Links.ts) must open on that
 * chain whatever the app had selected: with no wallet the app chain follows the
 * URL; with a wallet on another chain the user is asked to switch first.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

const env = vi.hoisted(() => ({
  search: '',
  activeChainId: 4663,
  isConnected: false,
  dispatch: vi.fn(),
  switchToTarget: vi.fn(),
}))

vi.mock('react-router-dom', () => ({ useLocation: () => ({ search: env.search }) }))
vi.mock('react-redux', () => ({ useDispatch: () => env.dispatch }))
vi.mock('wagmi', () => ({ useAccount: () => ({ isConnected: env.isConnected }) }))
vi.mock('connectors', () => ({
  availableChains: [
    { id: 10, name: 'OP Mainnet' },
    { id: 4663, name: 'Robinhood' },
  ],
}))
vi.mock('hooks', () => ({ useActiveWeb3React: () => ({ chainId: env.activeChainId }) }))
vi.mock('hooks/useChainGuard', () => ({
  useChainGuard: (id?: number) => ({
    matches: id === env.activeChainId,
    targetChainName: id === 10 ? 'OP Mainnet' : 'this chain',
    switchToTarget: env.switchToTarget,
    isSwitching: false,
  }),
}))
vi.mock('pages/AppBody', () => ({ BodyWrapper: (props: Record<string, unknown>) => <div {...props} /> }))
vi.mock('state/chainSlice', () => ({ switchChain: (chain: unknown) => ({ type: 'switchChain', payload: chain }) }))

import { UrlChainSync } from './UrlChainSync'

const POOL = '0x8acdee99da89b66a37d4e11da679c2c7fb940254506ef45462f76e2981a64dbf'
const show = () =>
  render(
    <UrlChainSync>
      <div data-testid="page" />
    </UrlChainSync>,
  )

beforeEach(() => {
  Object.assign(env, { search: '', activeChainId: 4663, isConnected: false })
  env.dispatch.mockClear()
  env.switchToTarget.mockClear()
})

describe('UrlChainSync', () => {
  it('renders the page untouched when the URL names no chain', () => {
    show()
    expect(screen.getByTestId('page')).toBeTruthy()
    expect(env.dispatch).not.toHaveBeenCalled()
  })

  it('renders the page when the URL chain is already the active chain', () => {
    Object.assign(env, { search: `?chain=10&pool=${POOL}`, activeChainId: 10 })
    show()
    expect(screen.getByTestId('page')).toBeTruthy()
    expect(env.dispatch).not.toHaveBeenCalled()
  })

  it('without a wallet, switches the app chain to the URL chain and holds the page until then', () => {
    env.search = `?chain=10&pool=${POOL}`
    show()
    expect(screen.queryByTestId('page')).toBeNull()
    expect(env.dispatch).toHaveBeenCalledWith({ type: 'switchChain', payload: { id: 10, name: 'OP Mainnet' } })
  })

  it('with a wallet on another chain, asks to switch instead of changing anything silently', () => {
    Object.assign(env, { search: `?chain=10&pool=${POOL}`, isConnected: true })
    show()
    expect(screen.queryByTestId('page')).toBeNull()
    expect(env.dispatch).not.toHaveBeenCalled()
    expect(screen.getByTestId('url-chain-mismatch').textContent).toContain('OP Mainnet')
    screen.getByRole('button').click()
    expect(env.switchToTarget).toHaveBeenCalledTimes(1)
  })

  it('ignores a chain the app does not support or a malformed one', () => {
    for (const search of ['?chain=999999', '?chain=abc', '?chain=-10']) {
      env.search = search
      const view = show()
      expect(view.getByTestId('page')).toBeTruthy()
      view.unmount()
    }
    expect(env.dispatch).not.toHaveBeenCalled()
  })
})
