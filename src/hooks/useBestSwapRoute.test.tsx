import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { BigNumber } from '@ethersproject/bignumber'
import { Token } from '@brownfi/sdk'

const env = vi.hoisted(() => ({
  version: 4 as number,
  selected: 'auto' as string,
  kyberQuote: vi.fn(),
  getAggregatorsFor: vi.fn(),
}))
vi.mock('hooks', () => ({ useActiveWeb3React: () => ({ chainId: 10, account: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266' }) }))
vi.mock('hooks/useVersion', () => ({ useVersion: () => ({ version: env.version }) }))
vi.mock('state/user/hooks', () => ({ useSelectedAggregator: () => [env.selected, vi.fn()] }))
vi.mock('services/aggregators', () => ({ getAggregatorsFor: env.getAggregatorsFor }))

import { useBestSwapRoute, type UnifiedRoute } from './useBestSwapRoute'
import type { V4RouteSource } from './useV4SwapRoute'
import { unavailableV4Route } from './useV4SwapRoute'

const WETH = new Token(10, '0x4200000000000000000000000000000000000006', 18, 'WETH')
const USDC = new Token(10, '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', 6, 'USDC')
const v4Route: UnifiedRoute = {
  source: 'brownfi-v4',
  sourceName: 'BrownFi V4',
  amountOut: BigNumber.from(1990),
  amountOutMin: BigNumber.from(1980),
}
const source = (over: Partial<V4RouteSource> = {}): V4RouteSource => ({
  route: v4Route,
  isLoading: false,
  refetch: vi.fn(),
  fetchedAt: 1234,
  refreshIntervalMs: 15_000,
  ...over,
})

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
)
const render = (v4: V4RouteSource | undefined) =>
  renderHook(
    () =>
      useBestSwapRoute({
        v2Trade: undefined,
        v3Trade: undefined,
        tokenIn: WETH,
        tokenOut: USDC,
        amountIn: BigNumber.from(10).pow(18),
        account: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
        slippageBps: 50,
        deadline: 1,
        v4,
      }),
    { wrapper },
  )

describe('useBestSwapRoute', () => {
  beforeEach(() => {
    env.version = 4
    env.selected = 'auto'
    env.kyberQuote.mockReset().mockResolvedValue({
      aggregatorId: 'kyber',
      amountOut: BigNumber.from(2000),
      amountOutMin: BigNumber.from(1990),
      routerAddress: '0x00000000000000000000000000000000000000bb',
      routeSummary: {},
      validUntil: Math.floor(Date.now() / 1000) + 60,
    })
    // Like the real Kyber adapter: supported by chain alone, whatever the version.
    env.getAggregatorsFor.mockReset().mockReturnValue([{ id: 'kyber', name: 'Kyber', quote: env.kyberQuote }])
  })

  it('on a V4 chain the V4 pool is the only source: no aggregator is looked up or quoted', async () => {
    const refetch = vi.fn()
    const { result } = render(source({ refetch }))
    expect(result.current.candidates).toEqual([v4Route])
    expect(result.current.best).toBe(v4Route)
    expect(result.current).toMatchObject({ isLoading: false, isStale: false, lastFetchedAt: 1234, refreshIntervalMs: 15_000 })
    result.current.refetchAll()
    expect(refetch).toHaveBeenCalledTimes(1)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(env.getAggregatorsFor).not.toHaveBeenCalled()
    expect(env.kyberQuote).not.toHaveBeenCalled()
  })

  it('on a V4 chain an aggregator pinned on another chain does not apply', () => {
    env.selected = 'kyber'
    expect(render(source()).result.current.best).toBe(v4Route)
  })

  it('on a V4 chain an unavailable V4 route is listed but never chosen; loading follows the V4 quote', () => {
    const noPool = unavailableV4Route('No pool')
    const { result } = render(source({ route: noPool }))
    expect(result.current.candidates).toEqual([noPool])
    expect(result.current.best).toBeNull()

    const pending = render(source({ route: null, isLoading: true })).result.current
    expect(pending).toMatchObject({ best: null, candidates: [], isLoading: true })
    expect(render(undefined).result.current).toMatchObject({ best: null, candidates: [], isLoading: false })
  })

  it('off V4 the aggregators are quoted as before and a V4 source is ignored', async () => {
    env.version = 3
    const { result } = render(source())
    await waitFor(() => expect(result.current.best?.source).toBe('kyber'))
    expect(env.kyberQuote).toHaveBeenCalledTimes(1)
    expect(result.current.candidates.map((c) => c.source)).toEqual(['kyber'])
  })
})
