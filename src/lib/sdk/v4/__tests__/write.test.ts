import { describe, expect, it, vi } from 'vitest'
import { decodeFunctionData, encodeErrorResult, toFunctionSelector, type Address, type Hex } from 'viem'
import { decodeContractError, decodeContractErrorLabel } from 'utils/decodeContractError'
import {
  V4RevertError,
  V4_DEPLOYMENTS,
  V4_ERROR_REGISTRY,
  buildV4AddLiquidityTx,
  buildV4ClaimFeesTx,
  buildV4RemoveLiquidityTx,
  buildV4SwapTx,
  coreAbi,
  decodeV4OracleDescriptor,
  describeV4Error,
  fetchV4DepositAccess,
  fetchV4PythLatest,
  maxAfterSlippage,
  minAfterSlippage,
  parseV4PythPrices,
  routerAbi,
  v4DepositGate,
  v4ErrorNameOf,
  v4ErrorsAbi,
  v4PoolUsdPrices,
  v4PriceImpact,
  v4RateToPercent,
  v4RemovePreview,
  v4SharesForPercent,
  v4SwapDirection,
  v4SwapLimit,
} from '..'
import { RC1_ORACLE_DESCRIPTOR } from './rc1OracleDescriptor'

const op = V4_DEPLOYMENTS[10]
const POOL = `0x${'ab'.repeat(32)}` as Hex
const USER: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const UPDATE = { updateData: ['0xaa11', '0xbb22'] as Hex[], fee: 2n }
const DEADLINE = 1_800_000_000n

describe('slippage bounds', () => {
  it('rounds a minimum down and a maximum up, so a bound never favours the pool', () => {
    expect(minAfterSlippage(1_000_000n, 50)).toBe(995_000n)
    expect(minAfterSlippage(999n, 50)).toBe(994n) // 994.005 → 994
    expect(maxAfterSlippage(1_000_000n, 50)).toBe(1_005_000n)
    expect(maxAfterSlippage(999n, 50)).toBe(1004n) // 1003.995 → 1004
    expect(minAfterSlippage(123n, 0)).toBe(123n)
    expect(maxAfterSlippage(123n, 0)).toBe(123n)
    expect(minAfterSlippage(123n, 10_000)).toBe(0n)
  })

  it('rejects a slippage that is not whole basis points between 0 and 100 %', () => {
    for (const bad of [-1, 10_001, 0.5, NaN]) expect(() => minAfterSlippage(1n, bad)).toThrow(/slippage/)
  })

  it('swap limit: min output for exact-in, max input for exact-out', () => {
    const amounts = { amountIn: 1_000_000n, amountOut: 2_000_000n, slippageBps: 100 }
    expect(v4SwapLimit({ ...amounts, exactIn: true })).toBe(1_980_000n)
    expect(v4SwapLimit({ ...amounts, exactIn: false })).toBe(1_010_000n)
  })
})

describe('liquidity math', () => {
  const pool = { reserveBase: 10_000n, reserveQuote: 30_000_000n, lpSupply: 1_000n }
  it('removal is a pro-rata cut of the reserves, rounded down', () => {
    expect(v4RemovePreview(pool, 100n)).toEqual({ base: 1_000n, quote: 3_000_000n })
    expect(v4RemovePreview(pool, 333n)).toEqual({ base: 3_330n, quote: 9_990_000n })
    expect(v4RemovePreview({ ...pool, reserveBase: 7n }, 333n).base).toBe(2n) // 2.331 → 2
    expect(v4RemovePreview(pool, 0n)).toEqual({ base: 0n, quote: 0n })
    expect(v4RemovePreview({ ...pool, lpSupply: 0n }, 5n)).toEqual({ base: 0n, quote: 0n })
  })

  it('percent of an LP balance; 100 % is the whole balance, never a rounded one', () => {
    const balance = 1_000_000_000_000_000_003n
    expect(v4SharesForPercent(balance, 100)).toBe(balance)
    expect(v4SharesForPercent(balance, 50)).toBe(balance / 2n)
    expect(v4SharesForPercent(balance, 25)).toBe(balance / 4n)
    expect(v4SharesForPercent(balance, 0)).toBe(0n)
    expect(v4SharesForPercent(balance, 140)).toBe(balance)
  })

  it('rate parameters are scaled by 1e8', () => {
    expect(v4RateToPercent(300_000)).toBe(0.3)
    expect(v4RateToPercent(80_000_000)).toBe(80)
  })
})

describe('price impact against the oracle price', () => {
  const base = { baseDecimals: 18, quoteDecimals: 6, referencePrice: 2000 }
  it('selling base below the oracle price is a positive impact', () => {
    const impact = v4PriceImpact({ ...base, baseIn: true, amountIn: 10n ** 18n, amountOut: 1_980_000_000n })
    expect(impact).toBeCloseTo(0.01, 10)
  })
  it('buying base above the oracle price is a positive impact', () => {
    const impact = v4PriceImpact({ ...base, baseIn: false, amountIn: 2_020_000_000n, amountOut: 10n ** 18n })
    expect(impact).toBeCloseTo(0.01, 10)
  })
  it('is undefined without a reference price or amounts', () => {
    expect(v4PriceImpact({ ...base, referencePrice: undefined, baseIn: true, amountIn: 1n, amountOut: 1n })).toBeUndefined()
    expect(v4PriceImpact({ ...base, baseIn: true, amountIn: 0n, amountOut: 1n })).toBeUndefined()
  })
})

describe('direction mapping', () => {
  // On OP, WETH (0x42…06) is numerically above USDC (0x0b2C…): USDC is currency0.
  const pool = { base: op.tokens.weth, quote: op.tokens.usdc }
  it('zeroForOne is true exactly when the paid token is the lower address', () => {
    expect(v4SwapDirection(pool, op.tokens.usdc)).toMatchObject({ zeroForOne: true, baseIn: false, tokenOut: op.tokens.weth })
    expect(v4SwapDirection(pool, op.tokens.weth)).toMatchObject({ zeroForOne: false, baseIn: true, tokenOut: op.tokens.usdc })
  })
})

describe('swap transactions', () => {
  const args = {
    poolId: POOL,
    zeroForOne: false,
    amountIn: 10n ** 17n,
    amountOut: 135_000_000n,
    slippageBps: 50,
    recipient: USER,
    deadline: DEADLINE,
    update: UPDATE,
  }

  it('exact-in: Router.exactInput with the minimum output, the payloads as bytes[], value = fee', () => {
    const tx = buildV4SwapTx(op, { ...args, exactIn: true })
    expect(tx.to).toBe(op.router)
    expect(tx.value).toBe(2n)
    const decoded = decodeFunctionData({ abi: routerAbi, data: tx.data })
    expect(decoded.functionName).toBe('exactInput')
    expect(decoded.args).toEqual([POOL, false, 10n ** 17n, 134_325_000n, USER, DEADLINE, ['0xaa11', '0xbb22']])
  })

  it('exact-out: Router.exactOutput with the exact output first and the maximum input as the bound', () => {
    const tx = buildV4SwapTx(op, { ...args, exactIn: false })
    const decoded = decodeFunctionData({ abi: routerAbi, data: tx.data })
    expect(decoded.functionName).toBe('exactOutput')
    expect(decoded.args).toEqual([POOL, false, 135_000_000n, 100_500_000_000_000_000n, USER, DEADLINE, ['0xaa11', '0xbb22']])
    expect(tx.value).toBe(2n)
  })

  it('an empty update sends zero value; a fee without payloads is refused before it can revert InvalidPythFee', () => {
    expect(buildV4SwapTx(op, { ...args, exactIn: true, update: { updateData: [], fee: 0n } }).value).toBe(0n)
    expect(() => buildV4SwapTx(op, { ...args, exactIn: true, update: { updateData: [], fee: 1n } })).toThrow(/fee without/)
  })

  it('refuses zero amounts', () => {
    expect(() => buildV4SwapTx(op, { ...args, exactIn: true, amountIn: 0n })).toThrow(/positive/)
  })
})

describe('liquidity transactions', () => {
  it('add: Router.addLiquidity with both maxima, min shares after slippage, value = fee', () => {
    const tx = buildV4AddLiquidityTx(op, {
      poolId: POOL,
      maxBase: 10n ** 18n,
      maxQuote: 1_366_000_000n,
      expectedShares: 2_000_000n,
      slippageBps: 100,
      recipient: USER,
      deadline: DEADLINE,
      update: UPDATE,
    })
    expect(tx.to).toBe(op.router)
    expect(tx.value).toBe(UPDATE.fee)
    const decoded = decodeFunctionData({ abi: routerAbi, data: tx.data })
    expect(decoded.functionName).toBe('addLiquidity')
    expect(decoded.args).toEqual([POOL, 10n ** 18n, 1_366_000_000n, 1_980_000n, USER, DEADLINE, UPDATE.updateData])
  })

  it('remove: Core.removeLiquidity directly — no update, no value, minima after slippage', () => {
    const tx = buildV4RemoveLiquidityTx(op, {
      poolId: POOL,
      shares: 500n,
      expectedBase: 1_000_000n,
      expectedQuote: 2_000_000n,
      slippageBps: 50,
      deadline: DEADLINE,
    })
    expect(tx.to).toBe(op.core)
    expect(tx.value).toBe(0n)
    const decoded = decodeFunctionData({ abi: coreAbi, data: tx.data })
    expect(decoded.functionName).toBe('removeLiquidity')
    expect(decoded.args).toEqual([POOL, 500n, 995_000n, 1_990_000n, DEADLINE])
    expect(() => buildV4RemoveLiquidityTx(op, { poolId: POOL, shares: 0n, expectedBase: 0n, expectedQuote: 0n, slippageBps: 0, deadline: DEADLINE })).toThrow()
  })

  it('claim: Core.claimFees(id), no value', () => {
    const tx = buildV4ClaimFeesTx(op, POOL)
    expect(tx).toMatchObject({ to: op.core, value: 0n })
    expect(decodeFunctionData({ abi: coreAbi, data: tx.data })).toMatchObject({ functionName: 'claimFees', args: [POOL] })
  })
})

describe('deposit access on a private pool', () => {
  it('needs the user AND the Router; says which one is missing', () => {
    expect(v4DepositGate({ mode: 0, user: true, router: true })).toEqual({ allowed: true })
    expect(v4DepositGate({ mode: 1, user: true, router: true }).allowed).toBe(true)
    expect(v4DepositGate({ mode: 1, user: false, router: true })).toMatchObject({ allowed: false, blockedBy: 'user' })
    expect(v4DepositGate({ mode: 1, user: true, router: false })).toMatchObject({ allowed: false, blockedBy: 'router' })
    // Router missing is reported first: no user can deposit until the curator fixes it.
    expect(v4DepositGate({ mode: 1, user: false, router: false })).toMatchObject({ allowed: false, blockedBy: 'router' })
    expect(v4DepositGate({ mode: 1, user: false, router: true }).message).toMatch(/private pool/i)
  })

  it('never allows before the answer is known', () => {
    expect(v4DepositGate(undefined).allowed).toBe(false)
    expect(v4DepositGate({ mode: 1, user: undefined, router: true }).allowed).toBe(false)
  })

  it('reads depositMode and canDeposit for the user and the Router from Config', async () => {
    const readContract = vi.fn(async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
      if (functionName === 'depositMode') return 1
      return args[1] === op.router
    })
    const access = await fetchV4DepositAccess({ readContract } as any, op, POOL, USER)
    expect(access).toEqual({ mode: 1, router: true, user: false })
    for (const call of readContract.mock.calls) expect((call[0] as any).address).toBe(op.config)
    expect(await fetchV4DepositAccess({ readContract } as any, op, POOL, undefined)).toEqual({ mode: 1, router: true, user: undefined })
  })
})

describe('V4 errors in the user’s words', () => {
  const payload = (errorName: string, args?: readonly unknown[]) =>
    encodeErrorResult({ abi: v4ErrorsAbi, errorName, args } as any)
  /** A hook revert as it reaches the caller: wrapped by the Uniswap v4 PoolManager. */
  const wrapped = (inner: Hex) => payload('WrappedError', [op.core, '0x575e24b4', inner, '0x'])

  it('has a message for every error the task lists', () => {
    for (const name of [
      'InvalidPythFee', 'InvalidAmount', 'InvalidRecipient', 'InvalidSwapDelta', 'Reentrant',
      'Expired', 'Slippage', 'AccessDenied', 'UnknownPool', 'LiquidityChangedAfterSwap',
      'StaleFeed', 'FeedQuorumNotMet', 'DiscrepancyTooHigh',
    ]) {
      expect(V4_ERROR_REGISTRY[name], name).toBeDefined()
      expect(describeV4Error({ data: payload(name) }), name).toBe(`${V4_ERROR_REGISTRY[name].label}. ${V4_ERROR_REGISTRY[name].hint}`)
    }
  })

  it('unwraps WrappedError to the hook’s own error', () => {
    expect(v4ErrorNameOf({ data: wrapped(payload('StaleFeed')) })).toBe('StaleFeed')
    expect(describeV4Error({ cause: { data: wrapped(payload('GammaWall')) } })).toMatch(/exceeds pool capacity/)
  })

  it('reads the reason from a simulation error and from ethers/viem error shapes', () => {
    expect(describeV4Error(new V4RevertError('Slippage', undefined))).toMatch(/slippage/i)
    expect(v4ErrorNameOf({ error: { data: payload('AccessDenied') } })).toBe('AccessDenied')
    expect(v4ErrorNameOf({ error: { data: { data: payload('InvalidPythFee') } } })).toBe('InvalidPythFee')
    expect(v4ErrorNameOf({ message: 'network down' })).toBeUndefined()
    expect(describeV4Error(undefined)).toBeUndefined()
  })

  it('decodeContractError maps V4 reverts and keeps the selectors the V2/V3 screens already map', () => {
    expect(decodeContractError({ data: payload('InvalidPythFee') })).toMatch(/^Price update fee changed\./)
    expect(decodeContractError({ data: wrapped(payload('DiscrepancyTooHigh')) })).toMatch(/^Price sources disagree\./)
    expect(decodeContractError(new V4RevertError('AccessDenied', payload('AccessDenied')))).toMatch(/^Private pool/)
    expect(decodeContractErrorLabel({ data: payload('Slippage') })).toBe('Price moved past your slippage')
    // Expired() has the same selector as the V3 router's error: the existing entry still wins.
    expect(toFunctionSelector('Expired()')).toBe('0x203d82d8')
    expect(decodeContractError({ data: payload('Expired') })).toBe('Transaction expired. Transaction took too long. Try again with a fresh quote.')
    // A string revert (require(..., "…")) is not a V4 error and stays with the V2/V3 registry.
    const errorString = '0x08c379a0' + '20'.padStart(64, '0') + '02'.padStart(64, '0') + '4142'.padEnd(64, '0')
    expect(v4ErrorNameOf({ data: errorString })).toBeUndefined()
    // A V3 string revert is untouched.
    expect(decodeContractError({ reason: 'BrownFiV3: EXPIRED' })).toMatch(/^Transaction expired\. Transaction took too long\. Refresh/)
    // User rejection still returns undefined.
    expect(decodeContractError({ code: 4001, message: 'User rejected the request.' })).toBeUndefined()
  })
})

describe('USD prices from the price proxy', () => {
  const ETH = op.pythFeedIds['ETH/USD']
  const USDC = op.pythFeedIds['USDC/USD']
  const parsed = [
    { id: ETH.slice(2), price: { price: '136448168587', expo: -8 } },
    { id: USDC.slice(2).toUpperCase(), price: { price: '99975000', expo: -8 } },
    { id: 'dead', price: { price: '0', expo: -8 } },
  ]

  it('parses price × 10^expo per lowercase feed id and drops unusable entries', () => {
    const prices = parseV4PythPrices(parsed)
    expect(prices[ETH]).toBeCloseTo(1364.48168587, 8)
    expect(prices[USDC]).toBeCloseTo(0.99975, 8)
    expect(Object.keys(prices)).toHaveLength(2)
    expect(parseV4PythPrices(undefined)).toEqual({})
  })

  it('the RC1 WETH/USDC oracle prices both tokens in USD (feed mode 2)', () => {
    const config = decodeV4OracleDescriptor(RC1_ORACLE_DESCRIPTOR)
    expect(v4PoolUsdPrices(config, parseV4PythPrices(parsed))).toEqual({
      baseUsd: expect.closeTo(1364.48168587, 8),
      quoteUsd: expect.closeTo(0.99975, 8),
    })
    expect(v4PoolUsdPrices(config, {})).toEqual({ baseUsd: undefined, quoteUsd: undefined })
  })

  it('a pair-mode feed prices base through the quote', () => {
    const config = decodeV4OracleDescriptor(RC1_ORACLE_DESCRIPTOR)
    const pairMode = { ...config, sources: config.sources.map((s, i) => (i === 0 ? { ...s, feed: { ...s.feed, mode: 1 } } : s)) }
    const usd = v4PoolUsdPrices(pairMode as any, { [ETH]: 1365, [USDC]: 0.5 })
    expect(usd).toEqual({ baseUsd: 682.5, quoteUsd: 0.5 })
  })

  it('fetchV4PythLatest returns the payloads together with their prices', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ binary: { data: ['aa'] }, parsed }) })
    const latest = await fetchV4PythLatest(10, [ETH, USDC], fetcher as unknown as typeof fetch)
    expect(latest.updateData).toEqual(['0xaa'])
    expect(latest.prices[ETH]).toBeCloseTo(1364.48168587, 8)
  })
})
