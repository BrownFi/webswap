import { describe, expect, it } from 'vitest'
import { isV4PoolId, parseV4PoolRef, v4AddPath, v4PoolDetailPath, v4RemovePath, v4SwapPath } from './v4Links'

const pool = {
  id: '0x8acdee99da89b66a37d4e11da679c2c7fb940254506ef45462f76e2981a64dbf',
  base: '0x4200000000000000000000000000000000000006',
  quote: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
}

describe('V4 link builders', () => {
  it('pool detail carries chain, pool id and the version slug', () => {
    expect(v4PoolDetailPath(10, pool.id)).toBe(`/pool/10/${pool.id}?v=v4`)
  })

  it('add and remove keep the tokens in the path and name chain + pool in the query', () => {
    expect(v4AddPath(10, pool)).toBe(`/add/${pool.base}/${pool.quote}?chain=10&pool=${pool.id}`)
    expect(v4RemovePath(10, pool)).toBe(`/remove/${pool.base}/${pool.quote}?chain=10&pool=${pool.id}`)
  })

  it('swap lands on the pool tokens and names chain + pool', () => {
    expect(v4SwapPath(10, pool)).toBe(
      `/swap?inputCurrency=${pool.base}&outputCurrency=${pool.quote}&chain=10&pool=${pool.id}`,
    )
  })

  it('every built link parses back to the same chain and pool', () => {
    for (const path of [v4AddPath(10, pool), v4RemovePath(10, pool), v4SwapPath(10, pool)]) {
      expect(parseV4PoolRef(path.slice(path.indexOf('?')))).toEqual({ chainId: 10, poolId: pool.id })
    }
  })
})

describe('parseV4PoolRef', () => {
  it('returns nothing for a link without chain or pool', () => {
    expect(parseV4PoolRef('')).toEqual({ chainId: undefined, poolId: undefined })
    expect(parseV4PoolRef('?account=0xabc')).toEqual({ chainId: undefined, poolId: undefined })
  })

  it('accepts a URLSearchParams and keeps unrelated params out of the way', () => {
    const params = new URLSearchParams(`account=0xabc&chain=10&pool=${pool.id}`)
    expect(parseV4PoolRef(params)).toEqual({ chainId: 10, poolId: pool.id })
  })

  it('drops a malformed chain', () => {
    for (const chain of ['abc', '-1', '0', '1.5', '']) {
      expect(parseV4PoolRef(`?chain=${chain}&pool=${pool.id}`).chainId).toBeUndefined()
    }
  })

  it('drops a malformed pool id (a pair address is not a pool id)', () => {
    for (const bad of [pool.base, '0x123', pool.id.slice(2), `${pool.id}00`, 'zz']) {
      expect(parseV4PoolRef(`?chain=10&pool=${bad}`).poolId).toBeUndefined()
      expect(isV4PoolId(bad)).toBe(false)
    }
    expect(isV4PoolId(pool.id)).toBe(true)
    expect(isV4PoolId(null)).toBe(false)
  })
})
