import { describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Address, Hex } from 'viem'

const sdk = vi.hoisted(() => ({
  fetchV4Pools: vi.fn(),
  fetchV4PoolPythUpdate: vi.fn(),
  quoteV4ExactInput: vi.fn(),
  quoteV4ExactOutput: vi.fn(),
}))
vi.mock('lib/sdk/rpc', () => ({ createReadClient: () => ({}) }))
vi.mock('lib/sdk/v4', async (original) => ({ ...(await original<typeof import('lib/sdk/v4')>()), ...sdk }))

import { useV4MaxExactOut, useV4Pools, useV4PythUpdate, useV4Quote } from './useV4'

const WETH: Address = '0x4200000000000000000000000000000000000006'
const USDC: Address = '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85'
const pool = { id: `0x${'11'.repeat(32)}` as Hex, base: WETH, quote: USDC, oracleId: `0x${'0c'.repeat(32)}` as Hex }
const update = { updateData: ['0xaa11'] as Hex[], fee: 0n, feedIds: [] }

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    {children}
  </QueryClientProvider>
)

describe('V4 hooks', () => {
  it('stay idle on a chain without V4, and with nothing selected', () => {
    for (const chainId of [8453, undefined]) {
      const { result } = renderHook(
        () => ({
          pools: useV4Pools(chainId),
          update: useV4PythUpdate(chainId, pool.oracleId),
          quote: useV4Quote({ chainId, pool, tokenIn: WETH, amount: 1n, exactIn: true }),
          max: useV4MaxExactOut({ chainId, pool, tokenIn: WETH }),
        }),
        { wrapper },
      )
      for (const query of Object.values(result.current)) expect(query.fetchStatus).toBe('idle')
    }
    const { result } = renderHook(() => useV4Quote({ chainId: 10, pool, tokenIn: WETH, amount: 0n, exactIn: true }), {
      wrapper,
    })
    expect(result.current.fetchStatus).toBe('idle')
    expect(sdk.fetchV4Pools).not.toHaveBeenCalled()
  })

  it('useV4Pools returns the pools of a V4 chain', async () => {
    sdk.fetchV4Pools.mockResolvedValue([pool])
    const { result } = renderHook(() => useV4Pools(10), { wrapper })
    await waitFor(() => expect(result.current.data).toEqual([pool]))
  })

  it('useV4Quote quotes with the fresh update and returns it for the transaction', async () => {
    sdk.fetchV4PoolPythUpdate.mockResolvedValue(update)
    sdk.quoteV4ExactInput.mockResolvedValue(2_500n)
    const { result } = renderHook(
      () => useV4Quote({ chainId: 10, pool, tokenIn: WETH, amount: 1_000n, exactIn: true }),
      { wrapper },
    )
    await waitFor(() => expect(result.current.data).toBeDefined())
    // Paying WETH (base, the higher address) on WETH/USDC is oneForZero.
    expect(result.current.data).toEqual({
      zeroForOne: false,
      tokenIn: WETH,
      tokenOut: USDC,
      baseIn: true,
      amountIn: 1_000n,
      amountOut: 2_500n,
      update,
    })
    expect(sdk.quoteV4ExactInput.mock.calls[0][2]).toEqual({
      poolId: pool.id,
      zeroForOne: false,
      amountIn: 1_000n,
      update,
    })
  })

  it('useV4Quote exact-out asks for the input amount', async () => {
    sdk.fetchV4PoolPythUpdate.mockResolvedValue(update)
    sdk.quoteV4ExactOutput.mockResolvedValue(40n)
    const { result } = renderHook(() => useV4Quote({ chainId: 10, pool, tokenIn: USDC, amount: 7n, exactIn: false }), {
      wrapper,
    })
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(result.current.data).toMatchObject({
      zeroForOne: true,
      tokenIn: USDC,
      tokenOut: WETH,
      amountIn: 40n,
      amountOut: 7n,
    })
  })
})
