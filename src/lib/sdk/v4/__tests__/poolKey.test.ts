import { describe, expect, it } from 'vitest'
import { encodeAbiParameters, keccak256, type Address } from 'viem'
import { DYNAMIC_FEE_FLAG, sortCurrencies, v4PoolId, v4PoolKey, v4SwapDirection } from '../poolKey'

// OP Mainnet RC1 tokens. WETH (0x42…) sorts ABOVE USDC (0x0b…).
const WETH: Address = '0x4200000000000000000000000000000000000006'
const USDC: Address = '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85'
const CORE: Address = '0x8612c39F6c59630fBcD47fF2bA219420b4BDEA88'
// A made-up token that sorts below both, and one above both.
const LOW: Address = '0x0000000000000000000000000000000000000001'
const HIGH: Address = '0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF'

describe('sortCurrencies — BFV4PoolKey.key: (token0, token1) = base < quote ? (base, quote) : (quote, base)', () => {
  it('orders by numeric address, whichever is base', () => {
    expect(sortCurrencies(WETH, USDC)).toEqual([USDC, WETH])
    expect(sortCurrencies(USDC, WETH)).toEqual([USDC, WETH])
    expect(sortCurrencies(LOW, HIGH)).toEqual([LOW, HIGH])
  })

  it('compares numerically, not as case-sensitive strings', () => {
    // As strings 'B…' < 'a…' (uppercase sorts first) — numerically 0xa… < 0xB….
    const a = '0xa000000000000000000000000000000000000000' as Address
    const b = '0xB000000000000000000000000000000000000000' as Address
    expect(sortCurrencies(b, a).map((x) => x.toLowerCase())).toEqual([a.toLowerCase(), b.toLowerCase()])
    expect(sortCurrencies(WETH.toLowerCase() as Address, USDC)).toEqual([USDC, WETH])
  })

  it('rejects a pool of one token', () => {
    expect(() => sortCurrencies(WETH, WETH.toLowerCase() as Address)).toThrow()
  })
})

describe('v4SwapDirection', () => {
  // The RC1 pool: base = WETH, quote = USDC, so quote is currency0 and base is currency1.
  const wethUsdc = { base: WETH, quote: USDC }

  it('base above quote: selling base is oneForZero, selling quote is zeroForOne', () => {
    expect(v4SwapDirection(wethUsdc, WETH)).toEqual({ zeroForOne: false, tokenIn: WETH, tokenOut: USDC, baseIn: true })
    expect(v4SwapDirection(wethUsdc, USDC)).toEqual({ zeroForOne: true, tokenIn: USDC, tokenOut: WETH, baseIn: false })
  })

  it('base below quote: the flag flips', () => {
    const pool = { base: LOW, quote: WETH }
    expect(v4SwapDirection(pool, LOW)).toMatchObject({ zeroForOne: true, tokenOut: WETH, baseIn: true })
    expect(v4SwapDirection(pool, WETH)).toMatchObject({ zeroForOne: false, tokenOut: LOW, baseIn: false })
  })

  it('is zeroForOne exactly when tokenIn is the lower address — for every pairing', () => {
    const tokens = [LOW, USDC, WETH, HIGH]
    for (const base of tokens) {
      for (const quote of tokens) {
        if (base === quote) continue
        for (const tokenIn of [base, quote]) {
          const tokenOut = tokenIn === base ? quote : base
          expect(v4SwapDirection({ base, quote }, tokenIn).zeroForOne).toBe(BigInt(tokenIn) < BigInt(tokenOut))
        }
      }
    }
  })

  it('agrees with the contracts: Core sells base when zeroForOne == (quote < base)', () => {
    // BFV4Core.beforeSwap: `bool sell = s.zeroForOne == (ps.quote < ps.base)`, and when
    // `sell` the trader pays QUOTE and receives base. So paying quote ⇔ sell.
    for (const pool of [
      wethUsdc,
      { base: USDC, quote: WETH },
      { base: LOW, quote: HIGH },
      { base: HIGH, quote: LOW },
    ]) {
      for (const tokenIn of [pool.base, pool.quote]) {
        const { zeroForOne, baseIn } = v4SwapDirection(pool, tokenIn)
        const sell = zeroForOne === BigInt(pool.quote) < BigInt(pool.base)
        expect(sell).toBe(!baseIn)
      }
    }
  })

  it('accepts any address casing and rejects a foreign token', () => {
    expect(v4SwapDirection(wethUsdc, USDC.toLowerCase() as Address).zeroForOne).toBe(true)
    expect(() => v4SwapDirection(wethUsdc, HIGH)).toThrow(/not a token of this pool/)
  })
})

describe('v4PoolKey / v4PoolId', () => {
  it('builds the key the Router builds: sorted currencies, dynamic fee, Core as hook', () => {
    expect(v4PoolKey(CORE, WETH, USDC, 1)).toEqual({
      currency0: USDC,
      currency1: WETH,
      fee: 0x800000,
      tickSpacing: 1,
      hooks: CORE,
    })
    expect(DYNAMIC_FEE_FLAG).toBe(8388608)
    expect(v4PoolKey(CORE, USDC, WETH, 1)).toEqual(v4PoolKey(CORE, WETH, USDC, 1))
  })

  it('hashes the key as five ABI words, like v4-core PoolId', () => {
    const key = v4PoolKey(CORE, WETH, USDC, 7)
    const word = (hex: string) => hex.replace(/^0x/, '').toLowerCase().padStart(64, '0')
    const manual = keccak256(`0x${word(USDC)}${word(WETH)}${word('800000')}${word('7')}${word(CORE)}`)
    expect(v4PoolId(key)).toBe(manual)
    expect(v4PoolId(v4PoolKey(CORE, WETH, USDC, 8))).not.toBe(manual)
    // Same bytes viem produces for the tuple form.
    expect(
      keccak256(
        encodeAbiParameters(
          [
            {
              type: 'tuple',
              components: [
                { type: 'address' },
                { type: 'address' },
                { type: 'uint24' },
                { type: 'int24' },
                { type: 'address' },
              ],
            },
          ],
          [[key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]],
        ),
      ),
    ).toBe(manual)
  })
})
