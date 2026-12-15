import { describe, expect, it } from 'vitest'
import { v4LinkTarget, v4PairFromStats, v4PoolToPairStats } from './v4PairStats'

const WETH = '0x4200000000000000000000000000000000000006'
const USDC = '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85'
const CORE = '0x8612c39F6c59630fBcD47fF2bA219420b4BDEA88'
const LP = '0x1111111111111111111111111111111111111111'
const ID = '0x8acdee99da89b66a37d4e11da679c2c7fb940254506ef45462f76e2981a64dbf' as const

// WETH (0x42…) sorts AFTER USDC (0x0b…): token0 = USDC (quote), token1 = WETH (base).
const pool = {
  id: ID,
  base: WETH,
  quote: USDC,
  currency0: USDC,
  lpToken: LP,
  curator: '0x2222222222222222222222222222222222222222',
  baseDecimals: 18,
  quoteDecimals: 6,
  tickSpacing: 1,
  nonLpShare: 10_000_000,
  reserveBase: 10_000000000000000000n,
  reserveQuote: 15_000_000000n,
  lpSupply: 30_000_000000000000000000n,
  params: {
    kBase: 100_000,
    kQuote: 200_000,
    lambda: 0,
    fee: 300_000,
    compress: 30_000_000,
    sellSpread: 200_000,
    buySpread: 100_000,
    gamma: 80_000_000,
    disThreshold: 10_000_000,
    ammDisThreshold: 100_000,
    wLeg1: 70_000_000,
  },
} as const

const extras = {
  tokens: {
    [WETH.toLowerCase()]: { symbol: 'WETH', name: 'Wrapped Ether', totalSupply: 1000 },
    [USDC.toLowerCase()]: { symbol: 'USDC', name: 'USD Coin', totalSupply: 5000 },
  },
  usd: { baseUsd: 1500, quoteUsd: 1 },
  isPrivate: true,
}

describe('v4PoolToPairStats', () => {
  const stats = v4PoolToPairStats(pool, CORE, extras, 1_700_000_000)

  it('orders tokens by address and marks which one is the quote', () => {
    expect(stats.token0?.id).toBe(USDC.toLowerCase())
    expect(stats.token1?.id).toBe(WETH.toLowerCase())
    expect(stats.quoteTokenIndex).toBe(0)
    expect(stats.reserve0).toBe(15_000)
    expect(stats.reserve1).toBe(10)
    expect(stats.token0?.symbol).toBe('USDC')
    expect(stats.token1?.decimals).toBe(18)
  })

  it('marks token0 as base when the base sorts first', () => {
    const flipped = v4PoolToPairStats({ ...pool, base: USDC, quote: WETH, baseDecimals: 6, quoteDecimals: 18, reserveBase: pool.reserveQuote, reserveQuote: pool.reserveBase }, CORE, {
      ...extras,
      usd: { baseUsd: 1, quoteUsd: 1500 },
    })
    expect(flipped.quoteTokenIndex).toBe(1)
    expect(flipped.token0?.id).toBe(USDC.toLowerCase())
    expect(flipped.reserve0).toBe(15_000)
    expect(flipped.tvl).toBe(30_000)
  })

  it('values the reserves at the oracle prices and converts rates to fractions', () => {
    expect(stats.tvl).toBe(10 * 1500 + 15_000 * 1)
    expect(stats.fee).toBeCloseTo(0.003)
    expect(stats.totalSupply).toBe(30_000)
    expect(stats.kB).toBeCloseTo(0.001)
    expect(stats.kQ).toBeCloseTo(0.002)
    expect(stats.updatedAt).toBe(1_700_000_000)
  })

  it('carries the V4 identity and parameters under their contract names', () => {
    expect(stats.id).toBe(ID)
    expect(stats.v4).toMatchObject({ poolId: ID, lpToken: LP, core: CORE, base: WETH, quote: USDC, isPrivate: true, tickSpacing: 1 })
    expect(stats.v4?.nonLpShare).toBeCloseTo(0.1)
    expect(stats.v4?.params).toMatchObject({ sellSpread: 0.002, buySpread: 0.001, gamma: 0.8, wLeg1: 0.7, ammDisThreshold: 0.001 })
    // V3-only names are not invented for a V4 row.
    for (const key of ['feeSplit', 'sSell', 'sBuy', 'pythWeight', 'fixS', 'sBound'] as const) {
      expect(stats[key]).toBeUndefined()
    }
    expect(v4LinkTarget(stats.v4!)).toEqual({ id: ID, base: WETH, quote: USDC })
  })

  it('leaves indexer-only figures at 0 (shown as "--"), never estimated', () => {
    expect([stats.volumeDay, stats.volume7Day, stats.feeDay, stats.apr]).toEqual([0, 0, 0, 0])
    expect(stats.lpPrice).toBeUndefined()
    expect(stats.uniV2Price).toBeUndefined()
  })

  it('degrades without extras: unknown symbols, unpriced reserves, unknown access', () => {
    const bare = v4PoolToPairStats(pool, CORE)
    expect(bare.token0?.symbol).toBe('???')
    expect(bare.tvl).toBe(0)
    expect(bare.v4?.isPrivate).toBeUndefined()
    const halfPriced = v4PoolToPairStats(pool, CORE, { usd: { quoteUsd: 1 } })
    expect(halfPriced.tvl).toBe(15_000)
  })
})

describe('v4PairFromStats', () => {
  const stats = v4PoolToPairStats(pool, CORE, extras)

  it('builds a version-4 Pair whose liquidity token is the real LP token', () => {
    const pair = v4PairFromStats(stats, 10)
    expect(pair.version).toBe(4)
    expect(pair.chainId).toBe(10)
    expect(pair.liquidityToken.address).toBe(LP)
    expect(pair.token0.address).toBe(USDC)
    expect(pair.token1.symbol).toBe('WETH')
    expect(pair.reserve0.toExact()).toBe('15000')
    expect(pair.reserve1.toExact()).toBe('10')
  })

  it('applies a symbol override', () => {
    const pair = v4PairFromStats(stats, 10, (address, symbol) => ({ symbol: address === USDC ? 'USDC.n' : symbol }))
    expect(pair.token0.symbol).toBe('USDC.n')
    expect(pair.token1.symbol).toBe('WETH')
  })
})
