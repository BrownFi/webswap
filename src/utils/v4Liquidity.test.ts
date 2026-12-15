import { describe, expect, it } from 'vitest'
import { Token } from '@brownfi/sdk'
import { V4_DEPOSIT_MODE, type V4DepositAccess, type V4Pool } from 'lib/sdk/v4'
import { parseV4PoolRef } from './v4Links'
import {
  V4_OPEN_SIDE,
  resolveV4Pool,
  v4AddMaxima,
  v4AmountsBySide,
  v4BurnAmounts,
  v4DisplayPair,
  v4KeepSearch,
  v4LiquidityPath,
  v4PoolSides,
  v4PriceText,
  v4SelectTokenPath,
  v4SupplyState,
} from './v4Liquidity'

const WETH = '0x4200000000000000000000000000000000000006'
const USDC = '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85'
const OTHER = '0x1111111111111111111111111111111111111111'
const ID_PUBLIC = `0x${'a'.repeat(64)}`
const ID_PRIVATE = `0x${'b'.repeat(64)}`
const LP = '0x2222222222222222222222222222222222222222'

const pool = (id: string, over: Partial<V4Pool> = {}) =>
  ({ id, base: WETH, quote: USDC, seeded: true, reserveBase: 10n, reserveQuote: 30_000n, lpSupply: 100n, lpToken: LP, ...over }) as V4Pool

// Two pools of the same pair: the public one is deeper, so a pair lookup picks it.
const pools = [pool(ID_PUBLIC, { reserveBase: 50n }), pool(ID_PRIVATE, { reserveBase: 5n })]
const ref = (search: string) => parseV4PoolRef(search)

describe('resolveV4Pool', () => {
  it('uses exactly the pool the URL names, not the deepest pool of the pair', () => {
    const found = resolveV4Pool(pools, { chainId: 10, ref: ref(`?chain=10&pool=${ID_PRIVATE}`), tokenA: WETH, tokenB: USDC })
    expect(found?.id).toBe(ID_PRIVATE)
  })

  it('matches the pool id whatever its letter case, and without tokens in the path', () => {
    const found = resolveV4Pool(pools, { chainId: 10, ref: ref(`?pool=${ID_PRIVATE.toUpperCase().replace('0X', '0x')}`) })
    expect(found?.id).toBe(ID_PRIVATE)
  })

  it('never swaps a named pool for another one: unknown id or another chain resolves to nothing', () => {
    const unknown = `0x${'c'.repeat(64)}`
    expect(resolveV4Pool(pools, { chainId: 10, ref: ref(`?chain=10&pool=${unknown}`), tokenA: WETH, tokenB: USDC })).toBeUndefined()
    expect(resolveV4Pool(pools, { chainId: 10, ref: ref(`?chain=8453&pool=${ID_PRIVATE}`), tokenA: WETH, tokenB: USDC })).toBeUndefined()
  })

  it('falls back to the pair lookup when the URL names no (well-formed) pool', () => {
    expect(resolveV4Pool(pools, { chainId: 10, ref: ref('?chain=10'), tokenA: USDC, tokenB: WETH })?.id).toBe(ID_PUBLIC)
    expect(resolveV4Pool(pools, { chainId: 10, ref: ref('?pool=0x1234'), tokenA: WETH, tokenB: USDC })?.id).toBe(ID_PUBLIC)
    expect(resolveV4Pool(pools, { chainId: 10, ref: ref(''), tokenA: WETH, tokenB: OTHER })).toBeUndefined()
    expect(resolveV4Pool(undefined, { chainId: 10, ref: ref(`?pool=${ID_PUBLIC}`) })).toBeUndefined()
  })
})

describe('v4PoolSides', () => {
  it('keeps the order of the path when it names both pool tokens, else base / quote', () => {
    expect(v4PoolSides(pools[0], USDC.toLowerCase(), WETH)).toEqual({ a: USDC, b: WETH })
    expect(v4PoolSides(pools[0], WETH, USDC)).toEqual({ a: WETH, b: USDC })
    expect(v4PoolSides(pools[0], OTHER, WETH)).toEqual({ a: WETH, b: USDC })
    expect(v4PoolSides(pools[0])).toEqual({ a: WETH, b: USDC })
  })
})

describe('links emitted on a V4 chain', () => {
  const p = pools[1]

  it('keep chain and pool while both tokens belong to the pool, in the given order', () => {
    expect(v4LiquidityPath('add', 10, p, USDC, WETH)).toBe(`/add/${USDC}/${WETH}?chain=10&pool=${ID_PRIVATE}`)
    expect(v4LiquidityPath('remove', 10, p, WETH, USDC)).toBe(`/remove/${WETH}/${USDC}?chain=10&pool=${ID_PRIVATE}`)
  })

  it('drop the pool, but not the chain, once a token is not the pool’s', () => {
    expect(v4LiquidityPath('add', 10, p, WETH, OTHER)).toBe(`/add/${WETH}/${OTHER}?chain=10`)
    expect(v4LiquidityPath('add', 10, p, WETH)).toBe(`/add/${WETH}?chain=10`)
    expect(v4LiquidityPath('add', 10, undefined)).toBe('/add?chain=10')
  })

  it('picking the other side’s token swaps the sides and keeps the pool', () => {
    const args = { chainId: 10, pool: p, a: WETH, b: USDC }
    expect(v4SelectTokenPath({ ...args, field: 'A', picked: USDC })).toBe(`/add/${USDC}/${WETH}?chain=10&pool=${ID_PRIVATE}`)
    expect(v4SelectTokenPath({ ...args, field: 'B', picked: WETH })).toBe(`/add/${USDC}/${WETH}?chain=10&pool=${ID_PRIVATE}`)
  })

  it('picking a token outside the pool leaves the pool behind', () => {
    const args = { chainId: 10, pool: p, a: WETH, b: USDC }
    expect(v4SelectTokenPath({ ...args, field: 'A', picked: OTHER })).toBe(`/add/${OTHER}/${USDC}?chain=10`)
    expect(v4SelectTokenPath({ ...args, field: 'B', picked: OTHER })).toBe(`/add/${WETH}/${OTHER}?chain=10`)
  })

  it('an empty side A defaults to the fallback (WETH) when side B is picked first', () => {
    expect(v4SelectTokenPath({ chainId: 10, pool: undefined, field: 'B', picked: USDC, fallbackA: WETH })).toBe(`/add/${WETH}/${USDC}?chain=10`)
    expect(v4SelectTokenPath({ chainId: 10, pool: undefined, field: 'B', picked: WETH, a: WETH })).toBe(`/add/${WETH}?chain=10`)
  })

  it('carries unrelated query parameters, never a stale chain or pool', () => {
    expect(v4KeepSearch(`/add/${WETH}/${OTHER}?chain=10`, `?chain=10&pool=${ID_PRIVATE}&account=0xabc`)).toBe(
      `/add/${WETH}/${OTHER}?chain=10&account=0xabc`,
    )
    expect(v4KeepSearch('/add?chain=10', '?chain=1')).toBe('/add?chain=10')
    expect(v4KeepSearch('/add', '?account=0xabc')).toBe('/add?account=0xabc')
  })
})

describe('amount mapping', () => {
  it('the typed side is the cap, the other side is left open for the Lens', () => {
    expect(v4AddMaxima(pools[0], WETH.toLowerCase(), 7n)).toEqual({ maxBase: 7n, maxQuote: V4_OPEN_SIDE })
    expect(v4AddMaxima(pools[0], USDC, 7n)).toEqual({ maxBase: V4_OPEN_SIDE, maxQuote: 7n })
  })

  it('no preview without a positive amount on a token of the pool', () => {
    expect(v4AddMaxima(pools[0], WETH, undefined)).toBeUndefined()
    expect(v4AddMaxima(pools[0], WETH, 0n)).toBeUndefined()
    expect(v4AddMaxima(pools[0], OTHER, 7n)).toBeUndefined()
    expect(v4AddMaxima(pools[0], undefined, 7n)).toBeUndefined()
  })

  it('base / quote amounts land on the page’s A / B sides', () => {
    expect(v4AmountsBySide(pools[0], WETH, { base: 1n, quote: 3000n })).toEqual({ a: 1n, b: 3000n })
    expect(v4AmountsBySide(pools[0], USDC.toLowerCase(), { base: 1n, quote: 3000n })).toEqual({ a: 3000n, b: 1n })
  })
})

describe('v4BurnAmounts', () => {
  const p = pool(ID_PUBLIC, { reserveBase: 1_000n, reserveQuote: 3_000_000n, lpSupply: 400n })

  it('a percentage of the position burns that share and pays the pro-rata reserves', () => {
    expect(v4BurnAmounts(p, 200n, { percent: '50' })).toEqual({
      shares: 100n,
      percent: { numerator: 50n, denominator: 100n },
      base: 250n,
      quote: 750_000n,
    })
  })

  it('100% burns the balance exactly; out-of-range or empty input is clamped', () => {
    expect(v4BurnAmounts(p, 199n, { percent: '100' }).shares).toBe(199n)
    expect(v4BurnAmounts(p, 199n, { percent: '250' }).shares).toBe(199n)
    expect(v4BurnAmounts(p, 199n, { percent: '' })).toMatchObject({ shares: 0n, base: 0n, quote: 0n })
    expect(v4BurnAmounts(p, undefined, { percent: '50' })).toMatchObject({ shares: 0n, percent: { numerator: 50n, denominator: 100n } })
  })

  it('an exact LP amount burns that amount, unless it exceeds the balance', () => {
    expect(v4BurnAmounts(p, 200n, { liquidity: 40n })).toEqual({
      shares: 40n,
      percent: { numerator: 40n, denominator: 200n },
      base: 100n,
      quote: 300_000n,
    })
    expect(v4BurnAmounts(p, 200n, { liquidity: 201n }).shares).toBe(0n)
    expect(v4BurnAmounts(p, 200n, { liquidity: undefined }).shares).toBe(0n)
  })
})

describe('v4SupplyState (deposit gate → Supply button)', () => {
  const open: V4DepositAccess = { mode: V4_DEPOSIT_MODE.OPEN, user: true, router: true }
  const preview = { baseIn: 10n, quoteIn: 30n, shares: 5n }
  const base = {
    account: true,
    poolsLoading: false,
    pool: true,
    access: open,
    typed: true,
    preview,
    balances: { base: 100n, quote: 100n },
    symbols: { base: 'WETH', quote: 'USDC' },
  }

  it('is enabled with no error on an open pool with a preview and enough balance', () => {
    expect(v4SupplyState(base)).toEqual({ error: undefined, notice: undefined, pending: false, isPrivate: false })
  })

  it('a private pool the wallet may use is flagged private and still enabled', () => {
    const state = v4SupplyState({ ...base, access: { mode: V4_DEPOSIT_MODE.RESTRICTED, user: true, router: true } })
    expect(state).toMatchObject({ error: undefined, pending: false, isPrivate: true })
  })

  it('blocks a wallet that is not on the private pool’s list, before any amount is typed', () => {
    const state = v4SupplyState({ ...base, typed: false, preview: undefined, access: { mode: V4_DEPOSIT_MODE.RESTRICTED, user: false, router: true } })
    expect(state.error).toBe('Private pool — no access')
    expect(state.notice).toMatch(/not on its list of allowed depositors/)
    expect(state.isPrivate).toBe(true)
  })

  it('blocks everybody while the Router itself is not allowed, even an allowed wallet', () => {
    const state = v4SupplyState({ ...base, access: { mode: V4_DEPOSIT_MODE.RESTRICTED, user: true, router: false } })
    expect(state.error).toBe('Deposits not enabled yet')
    expect(state.notice).toMatch(/has not enabled deposits through the BrownFi router/)
  })

  it('stays disabled without an error while the access check or the preview is loading', () => {
    expect(v4SupplyState({ ...base, access: undefined })).toMatchObject({ error: undefined, pending: true })
    expect(v4SupplyState({ ...base, preview: undefined })).toMatchObject({ error: undefined, pending: true })
    expect(v4SupplyState({ ...base, pool: false, poolsLoading: true })).toMatchObject({ error: undefined, pending: true })
  })

  it('reports the ordinary errors in order', () => {
    expect(v4SupplyState({ ...base, account: false }).error).toBe('Connect Wallet')
    expect(v4SupplyState({ ...base, pool: false }).error).toBe('No V4 pool for this pair')
    expect(v4SupplyState({ ...base, typed: false, preview: undefined }).error).toBe('Enter an amount')
    expect(v4SupplyState({ ...base, preview: undefined, previewError: new Error('rpc') }).error).toBe('Preview unavailable')
    expect(v4SupplyState({ ...base, preview: { ...preview, shares: 0n } }).error).toBe('Amount too small')
    expect(v4SupplyState({ ...base, balances: { base: 9n, quote: 100n } }).error).toBe('Insufficient WETH balance')
    expect(v4SupplyState({ ...base, balances: { base: 100n, quote: 29n } }).error).toBe('Insufficient USDC balance')
    expect(v4SupplyState({ ...base, balances: { base: undefined, quote: undefined } }).error).toBeUndefined()
  })
})

describe('display helpers', () => {
  const weth = new Token(10, WETH, 18, 'WETH', 'Wrapped Ether')
  const usdc = new Token(10, USDC, 6, 'USDC', 'USD Coin')

  it('the display pair carries the pool reserves and its real LP token, whatever the side order', () => {
    const pair = v4DisplayPair(pools[0], usdc, weth)
    expect(pair.version).toBe(4)
    expect(pair.liquidityToken.address).toBe(LP)
    expect(pair.reserveOf(weth).raw.toString()).toBe('50')
    expect(pair.reserveOf(usdc).raw.toString()).toBe('30000')
  })

  it('the price is the oracle’s, and "-" while a price is missing', () => {
    const usd = { baseUsd: 3000, quoteUsd: 1 }
    expect(v4PriceText(pools[0], usd, WETH)).toBe('3000')
    expect(v4PriceText(pools[0], usd, USDC)).toBe('0.000333333')
    expect(v4PriceText(pools[0], { baseUsd: undefined, quoteUsd: 1 }, WETH)).toBe('-')
    expect(v4PriceText(pools[0], usd, OTHER)).toBe('-')
    expect(v4PriceText(pools[0], usd, undefined)).toBe('-')
  })
})
