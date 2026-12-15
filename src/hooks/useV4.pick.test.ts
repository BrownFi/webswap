import { describe, expect, it } from 'vitest'
import type { V4Pool } from 'lib/sdk/v4'
import { pickV4Pool, selectV4SwapPool } from './useV4'

const WETH = '0x4200000000000000000000000000000000000006'
const USDC = '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85'
const OTHER = '0x1111111111111111111111111111111111111111'
const pool = (id: string, over: Partial<V4Pool> = {}) =>
  ({ id, base: WETH, quote: USDC, seeded: true, reserveBase: 10n, ...over }) as V4Pool

describe('pickV4Pool', () => {
  it('finds the pool for a token pair in either order, ignoring address case', () => {
    const pools = [pool('0xa')]
    expect(pickV4Pool(pools, WETH, USDC)?.id).toBe('0xa')
    expect(pickV4Pool(pools, USDC.toLowerCase(), WETH)?.id).toBe('0xa')
    expect(pickV4Pool(pools, WETH, OTHER)).toBeUndefined()
    expect(pickV4Pool(pools, WETH, undefined)).toBeUndefined()
    expect(pickV4Pool(undefined, WETH, USDC)).toBeUndefined()
  })

  it('prefers the seeded pool with the deepest base reserve when a pair has several', () => {
    const pools = [pool('0xsmall', { reserveBase: 5n }), pool('0xdeep', { reserveBase: 50n }), pool('0xempty', { seeded: false, reserveBase: 999n })]
    expect(pickV4Pool(pools, WETH, USDC)?.id).toBe('0xdeep')
  })
})

describe('selectV4SwapPool', () => {
  const NAMED = `0x${'ab'.repeat(32)}`
  // Two pools for the same pair: the pair lookup alone would pick the deep one.
  const pools = [pool(NAMED, { reserveBase: 1n }), pool(`0x${'cd'.repeat(32)}`, { reserveBase: 99n }), pool(`0x${'ef'.repeat(32)}`, { quote: OTHER as V4Pool['quote'] })]

  it('uses the pool named by the link while its tokens are the selected pair, in either order', () => {
    expect(selectV4SwapPool(pools, { chainId: 10, poolId: NAMED }, 10, WETH, USDC)?.id).toBe(NAMED)
    expect(selectV4SwapPool(pools, { chainId: 10, poolId: NAMED.toUpperCase().replace('0X', '0x') }, 10, USDC.toLowerCase(), WETH)?.id).toBe(NAMED)
    // A link without `chain` still names the pool.
    expect(selectV4SwapPool(pools, { poolId: NAMED }, 10, WETH, USDC)?.id).toBe(NAMED)
  })

  it('names an unseeded pool too: the link asked for that pool, not for the deepest one', () => {
    const unseeded = [pool(NAMED, { seeded: false }), pool('0xdeep', { reserveBase: 99n })]
    expect(selectV4SwapPool(unseeded, { chainId: 10, poolId: NAMED }, 10, WETH, USDC)?.id).toBe(NAMED)
  })

  it('falls back to the pair lookup when the link does not apply', () => {
    const deep = `0x${'cd'.repeat(32)}`
    // no link
    expect(selectV4SwapPool(pools, undefined, 10, WETH, USDC)?.id).toBe(deep)
    expect(selectV4SwapPool(pools, { chainId: 10, poolId: undefined }, 10, WETH, USDC)?.id).toBe(deep)
    // link for another chain
    expect(selectV4SwapPool(pools, { chainId: 8453, poolId: NAMED }, 10, WETH, USDC)?.id).toBe(deep)
    // unknown pool id
    expect(selectV4SwapPool(pools, { chainId: 10, poolId: `0x${'00'.repeat(32)}` }, 10, WETH, USDC)?.id).toBe(deep)
    // the user changed a token: the named pool no longer trades the selected pair
    expect(selectV4SwapPool(pools, { chainId: 10, poolId: NAMED }, 10, WETH, OTHER)?.id).toBe(`0x${'ef'.repeat(32)}`)
    expect(selectV4SwapPool(pools, { chainId: 10, poolId: NAMED }, 10, USDC, OTHER)).toBeUndefined()
  })

  it('has no pool before the list loads or before both tokens are chosen', () => {
    expect(selectV4SwapPool(undefined, { chainId: 10, poolId: NAMED }, 10, WETH, USDC)).toBeUndefined()
    expect(selectV4SwapPool(pools, { chainId: 10, poolId: NAMED }, 10, WETH, undefined)).toBeUndefined()
  })
})
