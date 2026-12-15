import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { ETHER, Token, TokenAmount } from '@brownfi/sdk'
import type { Address, Hex } from 'viem'
import { V4RevertError, type V4Pool } from 'lib/sdk/v4'
import { isBrownFiSource } from 'services/aggregators/types'
import { Field } from 'state/swap/actions'

const ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const env = vi.hoisted(() => ({
  chainId: 10 as number,
  pools: undefined as unknown,
  poolsError: false,
  quote: { data: undefined as unknown, isError: false, error: null as unknown, dataUpdatedAt: 0, errorUpdatedAt: 0 },
  useV4Pools: vi.fn(),
  useV4Quote: vi.fn(),
}))
vi.mock('hooks', () => ({ useActiveWeb3React: () => ({ chainId: env.chainId, account: ACCOUNT }) }))
// The 300 ms debounce is not what is under test.
vi.mock('hooks/useDebounce', () => ({ default: <T,>(value: T) => value }))
vi.mock('hooks/useV4', async (original) => ({
  ...(await original<typeof import('hooks/useV4')>()),
  useV4Pools: env.useV4Pools,
  useV4Quote: env.useV4Quote,
  useV4UsdPrices: (_chainId: number | undefined, pool: unknown) =>
    pool ? { baseUsd: 2000, quoteUsd: 1 } : { baseUsd: undefined, quoteUsd: undefined },
  useV4SendTransaction: () => vi.fn(),
}))

import type { V4Quote } from './useV4'
import {
  V4_NO_POOL_MESSAGE,
  V4_WRAP_FIRST_MESSAGE,
  buildV4Route,
  formatV4ExecutionPrice,
  formatV4ImpactPercent,
  unavailableV4Route,
  useV4SwapRoute,
  v4ImpactSeverity,
  v4SwapInputError,
} from './useV4SwapRoute'

const WETH = new Token(10, '0x4200000000000000000000000000000000000006', 18, 'WETH')
const USDC = new Token(10, '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85', 6, 'USDC')
const DAI = new Token(10, '0xDA10009cBd5D07dd0CeCc66161FC93D7c9000da1', 18, 'DAI')
const ROUTER = '0x00000000000000000000000000000000000000aa' as Address
const NAMED = `0x${'ab'.repeat(32)}` as Hex
const DEEP = `0x${'cd'.repeat(32)}` as Hex

const pool = (id: Hex, over: Partial<V4Pool> = {}) =>
  ({
    id,
    base: WETH.address,
    quote: USDC.address,
    baseDecimals: 18,
    quoteDecimals: 6,
    seeded: true,
    reserveBase: 10n,
    oracleId: `0x${'0c'.repeat(32)}`,
    params: { fee: 300_000 },
    ...over,
  }) as unknown as V4Pool

const update = { updateData: ['0xaa11'] as Hex[], fee: 7n, feedIds: [], prices: [] } as unknown as V4Quote['update']
/** Sell 1 WETH for 1,990 USDC against an oracle price of 2,000: 0.5 % worse. */
const sellQuote: V4Quote = {
  zeroForOne: true,
  tokenIn: WETH.address as Address,
  tokenOut: USDC.address as Address,
  baseIn: true,
  amountIn: 10n ** 18n,
  amountOut: 1_990_000_000n,
  update,
}

describe('buildV4Route', () => {
  it('exact in: the output is the estimate and carries the slippage bound', () => {
    const route = buildV4Route({ pool: pool(NAMED), quote: sellQuote, exactIn: true, tokenIn: WETH, tokenOut: USDC, slippageBps: 50, router: ROUTER, referencePrice: 2000 })
    expect(route.source).toBe('brownfi-v4')
    expect(route.sourceName).toBe('BrownFi V4')
    expect(isBrownFiSource(route.source)).toBe(true)
    expect(route.unavailable).toBeUndefined()
    expect(route.nativeTrade).toBeUndefined()
    expect(route.aggregatorQuote).toBeUndefined()
    expect(route.amountOut.toString()).toBe('1990000000')
    // 1,990 USDC less 0.5 %
    expect(route.amountOutMin.toString()).toBe('1980050000')
    const v4 = route.v4!
    expect(v4.router).toBe(ROUTER)
    expect(v4.pool.id).toBe(NAMED)
    expect(v4.inputAmount.token).toBe(WETH)
    expect(v4.inputAmount.raw.toString()).toBe((10n ** 18n).toString())
    expect(v4.outputAmount.token).toBe(USDC)
    expect(v4.limit.token).toBe(USDC)
    expect(v4.limit.raw.toString()).toBe('1980050000')
    // The Router pulls exactly the typed input.
    expect(v4.maxSpend).toBe(v4.inputAmount)
    expect(v4.priceImpact).toBeCloseTo(0.005, 10)
  })

  it('exact out: the output is exact and the input carries the bound (maximum sold = what to approve)', () => {
    const route = buildV4Route({ pool: pool(NAMED), quote: sellQuote, exactIn: false, tokenIn: WETH, tokenOut: USDC, slippageBps: 100, router: ROUTER, referencePrice: 2000 })
    expect(route.amountOut.toString()).toBe('1990000000')
    expect(route.amountOutMin.toString()).toBe('1990000000')
    const v4 = route.v4!
    expect(v4.limit.token).toBe(WETH)
    // 1 WETH plus 1 %
    expect(v4.limit.raw.toString()).toBe((101n * 10n ** 16n).toString())
    expect(v4.maxSpend).toBe(v4.limit)
  })

  it('has no price impact without an oracle reference price, and shows "-" for it', () => {
    const route = buildV4Route({ pool: pool(NAMED), quote: sellQuote, exactIn: true, tokenIn: WETH, tokenOut: USDC, slippageBps: 50, router: ROUTER, referencePrice: undefined })
    expect(route.v4!.priceImpact).toBeUndefined()
    expect(formatV4ImpactPercent(route.v4!.priceImpact)).toBe('-')
    expect(v4ImpactSeverity(route.v4!.priceImpact)).toBe(0)
  })

  it('an unavailable row keeps the source and the reason, with no amounts', () => {
    const route = unavailableV4Route('No pool')
    expect(route).toMatchObject({ source: 'brownfi-v4', sourceName: 'BrownFi V4', unavailable: { reason: 'No pool' } })
    expect(route.amountOut.isZero()).toBe(true)
    expect(route.v4).toBeUndefined()
  })
})

describe('V4 price impact display and guard', () => {
  it('formats the impact', () => {
    expect(formatV4ImpactPercent(0.00004)).toBe('< 0.01%')
    expect(formatV4ImpactPercent(0.0123)).toBe('1.23%')
    // Better than the oracle price is not a negative impact.
    expect(formatV4ImpactPercent(-0.01)).toBe('< 0.01%')
  })

  it('formats the execution price both ways, and "-" when an amount is zero', () => {
    const amounts = { inputAmount: new TokenAmount(WETH, (10n ** 18n).toString()), outputAmount: new TokenAmount(USDC, '1990000000') }
    expect(formatV4ExecutionPrice(amounts, false, 'WETH', 'USDC')).toBe('1990 USDC / WETH')
    expect(formatV4ExecutionPrice(amounts, true, 'WETH', 'USDC')).toBe('0.000502513 WETH / USDC')
    expect(formatV4ExecutionPrice({ ...amounts, outputAmount: new TokenAmount(USDC, '0') }, false, 'WETH', 'USDC')).toBe('-')
  })

  it('warns from 5 % and blocks (outside expert mode) above 15 %', () => {
    expect(v4ImpactSeverity(0.004)).toBe(0)
    expect(v4ImpactSeverity(0.05)).toBe(2)
    expect(v4ImpactSeverity(0.051)).toBe(3)
    expect(v4ImpactSeverity(0.15)).toBe(3)
    expect(v4ImpactSeverity(0.151)).toBe(4)
  })
})

describe('v4SwapInputError', () => {
  const ok = { hasCurrencies: true, nativeSide: false, hasAmount: true, noPool: false, quoteFailed: false, insufficientBalance: false, inputSymbol: 'WETH' }

  it('is undefined when nothing blocks the swap', () => {
    expect(v4SwapInputError(ok)).toBeUndefined()
  })

  it('reports blockers in the order the user has to fix them', () => {
    const all = { ...ok, hasCurrencies: false, nativeSide: true, hasAmount: false, noPool: true, quoteFailed: true, insufficientBalance: true }
    expect(v4SwapInputError(all)).toBe('Select a token')
    expect(v4SwapInputError({ ...all, hasCurrencies: true })).toBe('Wrap ETH to WETH to swap on V4')
    expect(v4SwapInputError({ ...all, hasCurrencies: true, nativeSide: false })).toBe('Enter an amount')
    expect(v4SwapInputError({ ...all, hasCurrencies: true, nativeSide: false, hasAmount: true })).toBe('No V4 pool for this pair')
    expect(v4SwapInputError({ ...ok, quoteFailed: true, insufficientBalance: true })).toBe('Quote unavailable')
    expect(v4SwapInputError({ ...ok, insufficientBalance: true })).toBe('Insufficient WETH balance')
  })

  it("names the contract's revert reason for a failed quote", () => {
    const error = new V4RevertError('Slippage', undefined)
    expect(v4SwapInputError({ ...ok, quoteFailed: true, quoteError: error })).toBe('Price moved past your slippage')
    // An error that is not a V4 revert (RPC failure) has no label.
    expect(v4SwapInputError({ ...ok, quoteFailed: true, quoteError: new Error('timeout') })).toBe('Quote unavailable')
  })
})

describe('useV4SwapRoute', () => {
  const render = (search: string, over: Partial<Parameters<typeof useV4SwapRoute>[0]> = {}) => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[`/swap${search}`]}>{children}</MemoryRouter>
      </QueryClientProvider>
    )
    return renderHook(
      () =>
        useV4SwapRoute({
          enabled: true,
          isWrap: false,
          inputCurrency: WETH,
          outputCurrency: USDC,
          independentField: Field.INPUT,
          typedValue: '1',
          slippageBps: 50,
          inputBalance: new TokenAmount(WETH, (5n * 10n ** 18n).toString()),
          ...over,
        }),
      { wrapper },
    ).result.current
  }
  const quotedPool = () => env.useV4Quote.mock.calls.at(-1)![0].pool as V4Pool | undefined

  beforeEach(() => {
    env.chainId = 10
    env.pools = [pool(NAMED, { reserveBase: 1n }), pool(DEEP, { reserveBase: 99n })]
    env.poolsError = false
    env.quote = { data: sellQuote, isError: false, error: null, dataUpdatedAt: 1234, errorUpdatedAt: 0 }
    env.useV4Pools.mockReset().mockImplementation((chainId: number | undefined) => ({
      data: chainId === undefined ? undefined : env.pools,
      isLoading: false,
      isError: env.poolsError,
    }))
    env.useV4Quote.mockReset().mockImplementation((args: { pool: unknown; chainId: number | undefined }) =>
      args.pool && args.chainId !== undefined
        ? { ...env.quote, refetch: vi.fn() }
        : { data: undefined, isError: false, error: null, dataUpdatedAt: 0, errorUpdatedAt: 0, refetch: vi.fn() },
    )
  })

  it('quotes the pool named in the URL, in both swap directions', () => {
    const sell = render(`?chain=10&pool=${NAMED}`)
    expect(quotedPool()?.id).toBe(NAMED)
    expect(env.useV4Quote.mock.calls.at(-1)![0]).toMatchObject({ chainId: 10, tokenIn: WETH.address, amount: 10n ** 18n, exactIn: true })
    expect(sell.source.route?.v4?.pool.id).toBe(NAMED)
    expect(sell.source.isLoading).toBe(false)
    expect(sell.source.fetchedAt).toBe(1234)
    expect(sell.inputError).toBeUndefined()
    expect(sell.inputUsd).toBe(2000)
    expect(sell.outputUsd).toBe(1)

    // Flipped: still the same pair, so still the named pool. Exact out quotes the typed output.
    render(`?chain=10&pool=${NAMED}`, { inputCurrency: USDC, outputCurrency: WETH, independentField: Field.OUTPUT })
    expect(quotedPool()?.id).toBe(NAMED)
    expect(env.useV4Quote.mock.calls.at(-1)![0]).toMatchObject({ tokenIn: USDC.address, amount: 10n ** 18n, exactIn: false })
  })

  it('uses the pair lookup without a pool in the URL, or once the pair no longer matches it', () => {
    render('')
    expect(quotedPool()?.id).toBe(DEEP)

    const other = render(`?chain=10&pool=${NAMED}`, { outputCurrency: DAI })
    expect(quotedPool()).toBeUndefined()
    expect(other.inputError).toBe(V4_NO_POOL_MESSAGE)
    expect(other.source.route).toMatchObject({ source: 'brownfi-v4', unavailable: { reason: 'No pool' } })
    expect(other.source.isLoading).toBe(false)
  })

  it('refuses ETH against another token without quoting, and stays out of an ETH/WETH wrap', () => {
    const native = render('', { inputCurrency: ETHER })
    expect(quotedPool()).toBeUndefined()
    expect(native.inputError).toBe(V4_WRAP_FIRST_MESSAGE)
    expect(native.source.route).toBeNull()
    expect(native.source.isLoading).toBe(false)

    const wrap = render('', { inputCurrency: ETHER, outputCurrency: WETH, isWrap: true })
    expect(quotedPool()).toBeUndefined()
    expect(wrap.inputError).toBeUndefined()
    expect(wrap.source.route).toBeNull()
  })

  it('is loading while the pool list or the quote is pending, with no error yet', () => {
    env.quote = { data: undefined, isError: false, error: null, dataUpdatedAt: 0, errorUpdatedAt: 0 }
    const quoting = render('')
    expect(quoting.source).toMatchObject({ isLoading: true, route: null, fetchedAt: 0 })
    expect(quoting.inputError).toBeUndefined()

    env.pools = undefined
    const listing = render('')
    expect(listing.source.isLoading).toBe(true)
    expect(listing.inputError).toBeUndefined()
  })

  it("shows the pool's revert reason when the quote fails, and a plain failure when the pool list does", () => {
    env.quote = { data: undefined, isError: true, error: new V4RevertError('Slippage', undefined), dataUpdatedAt: 0, errorUpdatedAt: 99 }
    const failed = render('')
    expect(failed.inputError).toBe('Price moved past your slippage')
    expect(failed.source.route?.unavailable?.reason).toBe('Price moved past your slippage')
    expect(failed.source.isLoading).toBe(false)

    env.pools = undefined
    env.poolsError = true
    const noList = render('')
    expect(noList.inputError).toBe('Quote unavailable')
    expect(noList.source.isLoading).toBe(false)
  })

  it('checks the balance against what the swap can spend', () => {
    // Exact in: the typed amount, before any quote.
    env.quote = { data: undefined, isError: false, error: null, dataUpdatedAt: 0, errorUpdatedAt: 0 }
    expect(render('', { typedValue: '6' }).inputError).toBe('Insufficient WETH balance')

    // Exact out: the quoted input plus slippage (1 WETH + 0.5 % against a balance of exactly 1 WETH).
    env.quote = { data: sellQuote, isError: false, error: null, dataUpdatedAt: 1, errorUpdatedAt: 0 }
    const exactOut = { independentField: Field.OUTPUT, typedValue: '1990' }
    expect(render('', { ...exactOut, inputBalance: new TokenAmount(WETH, (10n ** 18n).toString()) }).inputError).toBe('Insufficient WETH balance')
    expect(render('', exactOut).inputError).toBeUndefined()
  })

  it('does nothing when the chain is not a V4 chain', () => {
    const off = render(`?chain=10&pool=${NAMED}`, { enabled: false })
    expect(env.useV4Pools).toHaveBeenLastCalledWith(undefined)
    expect(env.useV4Quote.mock.calls.at(-1)![0]).toMatchObject({ chainId: undefined, pool: undefined })
    expect(off).toMatchObject({ inputError: undefined, inputUsd: undefined, outputUsd: undefined })
    expect(off.source).toMatchObject({ route: null, isLoading: false, fetchedAt: 0 })
  })
})
