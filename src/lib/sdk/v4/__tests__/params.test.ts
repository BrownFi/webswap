import { decodeFunctionData } from 'viem'
import { describe, expect, it } from 'vitest'
import { coreAbi } from '../abis'
import { deployment10 } from '../generated/deployment10'
import {
  buildV4SetParamsTx,
  v4ParamFromRaw,
  v4ParamToRaw,
  v4ParamsChanged,
  validateV4Params,
  type V4ParamBounds,
  type V4RawParams,
} from '../params'

// Live OP Mainnet Config.bounds (2026-12-17).
const BOUNDS: V4ParamBounds = {
  minK: 10_000,
  maxK: 200_000_000,
  minFee: 10_000,
  maxFee: 50_000_000,
  minGamma: 1,
  maxDisThreshold: 10_000_000,
  maxStep: 100_000_000,
  minInterval: 0n,
}

// The real OP pool 0x8acdee99…4dbf.
const POOL: V4RawParams = {
  kBase: 100_000_000,
  kQuote: 100_000_000,
  lambda: 0,
  fee: 300_000,
  compress: 30_000_000,
  sellSpread: 200_000,
  buySpread: 200_000,
  gamma: 80_000_000,
  disThreshold: 10_000_000,
  ammDisThreshold: 100_000,
  wLeg1: 70_000_000,
}

describe('v4ParamToRaw / v4ParamFromRaw', () => {
  it('converts fractions and percents exactly (no float drift)', () => {
    expect(v4ParamToRaw('0.29', 'rate')).toBe(29_000_000n)
    expect(v4ParamToRaw('1', 'rate')).toBe(100_000_000n)
    expect(v4ParamToRaw('.002', 'rate')).toBe(200_000n)
    expect(v4ParamToRaw('0.3', 'percent')).toBe(300_000n)
    expect(v4ParamToRaw('0.00000001', 'rate')).toBe(1n)
    expect(v4ParamToRaw('0.100000000', 'rate')).toBe(10_000_000n)
  })

  it('rejects junk and sub-unit precision', () => {
    for (const bad of ['', '.', '-1', '1e3', 'abc', '1.2.3']) expect(v4ParamToRaw(bad, 'rate')).toBeNull()
    expect(v4ParamToRaw('0.000000001', 'rate')).toBeNull()
    expect(v4ParamToRaw('0.0000001', 'percent')).toBeNull()
  })

  it('round-trips the real pool', () => {
    expect(v4ParamFromRaw(POOL.fee, 'percent')).toBe('0.3')
    expect(v4ParamFromRaw(POOL.compress, 'rate')).toBe('0.3')
    expect(v4ParamFromRaw(POOL.kBase, 'rate')).toBe('1')
    expect(v4ParamFromRaw(0, 'rate')).toBe('0')
    for (const [k, v] of Object.entries(POOL)) {
      const unit = k === 'fee' ? 'percent' : 'rate'
      expect(v4ParamToRaw(v4ParamFromRaw(v, unit), unit)).toBe(BigInt(v))
    }
  })
})

describe('validateV4Params', () => {
  const ctx = { bounds: BOUNDS, audited: false }

  it('accepts the live pool as-is', () => {
    expect(validateV4Params(POOL, POOL, ctx)).toEqual({})
  })

  it('enforces Config bounds per field', () => {
    const e = validateV4Params({ ...POOL, kBase: 5_000, fee: 60_000_000, gamma: 0, disThreshold: 20_000_000 }, undefined, ctx)
    expect(e.kBase).toMatch(/between 0.0001 and 2/)
    expect(e.fee).toMatch(/between 0.01% and 50%/)
    expect(e.gamma).toMatch(/between/)
    expect(e.disThreshold).toMatch(/between 0.00000001 and 0.1/)
  })

  it('enforces 2·lambda <= min(kBase, kQuote)', () => {
    expect(validateV4Params({ ...POOL, lambda: 50_000_001 }, undefined, ctx).lambda).toMatch(/half/)
    expect(validateV4Params({ ...POOL, lambda: 50_000_000 }, undefined, ctx).lambda).toBeUndefined()
  })

  it('enforces compress >= 1 - wLeg1 while the oracle readers are unaudited', () => {
    const next = { ...POOL, compress: 20_000_000 } // < 0.3
    expect(validateV4Params(next, undefined, ctx).compress).toMatch(/at least 1 − wLeg1 = 0.3/)
    expect(validateV4Params(next, undefined, { ...ctx, audited: true }).compress).toBeUndefined()
  })

  it('enforces the compress·disThreshold + buySpread < 1 rule', () => {
    expect(validateV4Params({ ...POOL, buySpread: 99_000_000 }, undefined, ctx).form).toMatch(/below 1/)
  })

  it('limits each update to maxStep of the current value', () => {
    const tight = { ...ctx, bounds: { ...BOUNDS, maxStep: 10_000_000 } } // 10 %
    expect(validateV4Params({ ...POOL, fee: 330_000 }, POOL, tight).fee).toBeUndefined()
    expect(validateV4Params({ ...POOL, fee: 330_001 }, POOL, tight).fee).toMatch(/at most 0.03%/)
    // A zero parameter (lambda) may jump freely.
    expect(validateV4Params({ ...POOL, lambda: 1_000_000 }, POOL, tight).lambda).toBeUndefined()
    // Live maxStep = 100 %: doubling the fee is allowed, tripling is not.
    expect(validateV4Params({ ...POOL, fee: 600_000 }, POOL, ctx).fee).toBeUndefined()
    expect(validateV4Params({ ...POOL, fee: 900_000 }, POOL, ctx).fee).toMatch(/at most/)
  })

  it('waits out minInterval since the last update', () => {
    const c = { ...ctx, bounds: { ...BOUNDS, minInterval: 3600n }, lastParamUpdate: 1_000n, now: 2_000n }
    expect(validateV4Params(POOL, POOL, c).form).toMatch(/2600s/)
    expect(validateV4Params(POOL, POOL, { ...c, now: 4_600n }).form).toBeUndefined()
  })

  it('detects whether anything changed', () => {
    expect(v4ParamsChanged(POOL, { ...POOL })).toBe(false)
    expect(v4ParamsChanged(POOL, { ...POOL, wLeg1: 1 })).toBe(true)
  })
})

describe('buildV4SetParamsTx', () => {
  it('encodes Core.setParams(id, params) to the Core', () => {
    const id = '0x8acdee99da89b66a37d4e11da679c2c7fb940254506ef45462f76e2981a64dbf'
    const tx = buildV4SetParamsTx(deployment10 as never, id, POOL)
    expect(tx.to).toBe(deployment10.core)
    expect(tx.value).toBe(0n)
    const decoded = decodeFunctionData({ abi: coreAbi, data: tx.data })
    expect(decoded.functionName).toBe('setParams')
    expect(decoded.args?.[0]).toBe(id)
    expect(decoded.args?.[1]).toEqual(POOL)
  })
})
