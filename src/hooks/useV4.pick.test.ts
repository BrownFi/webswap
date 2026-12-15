import { describe, expect, it } from 'vitest'
import type { V4Pool } from 'lib/sdk/v4'
import { pickV4Pool } from './useV4'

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
