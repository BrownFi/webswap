import { describe, expect, it, vi } from 'vitest'
import {
  BaseError,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeFunctionResult,
  toFunctionSelector,
  type Hex,
} from 'viem'
import { lensAbi, multicall3ValueAbi, pythAbi, routerAbi, v4ErrorsAbi } from '../abis'
import { V4_DEPLOYMENTS } from '../addresses'
import {
  V4RevertError,
  decodeV4Revert,
  fetchV4MaxExactOut,
  previewV4AddLiquidity,
  quoteV4ExactInput,
  quoteV4ExactOutput,
} from '../quotes'

const op = V4_DEPLOYMENTS[10]
const POOL = `0x${'11'.repeat(32)}` as Hex
const selector = (signature: string) => toFunctionSelector(signature)
const uint = (value: bigint) => encodeAbiParameters([{ type: 'uint256' }], [value])

/** A hook revert as PoolManager reports it. */
const wrapped = (reason: Hex) =>
  encodeErrorResult({
    abi: v4ErrorsAbi,
    errorName: 'WrappedError',
    args: [
      op.core,
      selector('beforeSwap(address,(address,address,uint24,int24,address),(bool,int256,uint160),bytes)'),
      reason,
      '0x',
    ],
  })

/** What viem throws for a reverted eth_call: the payload sits on a nested cause. */
const revertedCall = (data: Hex) => {
  const inner = Object.assign(new BaseError('execution reverted'), { data })
  return new BaseError('call failed', { cause: inner })
}

describe('decodeV4Revert', () => {
  it('names a plain custom error', () => {
    expect(decodeV4Revert(selector('UnknownPool()'))).toBe('UnknownPool')
    expect(decodeV4Revert(selector('InvalidPythFee()'))).toBe('InvalidPythFee')
    expect(decodeV4Revert(selector('InvalidAmount()'))).toBe('InvalidAmount')
  })

  it('pins the selectors seen on OP Mainnet (2026-12-15 simulation)', () => {
    expect(decodeV4Revert('0xf7139e33')).toBe('UnknownPool')
    expect(decodeV4Revert('0x608007ab')).toBe('InvalidPythFee')
  })

  it('unwraps a hook revert reported through PoolManager', () => {
    expect(decodeV4Revert(wrapped(selector('StaleFeed()')))).toBe('StaleFeed')
    expect(decodeV4Revert(wrapped(selector('GammaWall()')))).toBe('GammaWall')
    expect(decodeV4Revert(wrapped(selector('DiscrepancyTooHigh()')))).toBe('DiscrepancyTooHigh')
    // An inner reason nobody knows still reports the wrapper.
    expect(decodeV4Revert(wrapped('0xdeadbeef'))).toBe('WrappedError')
  })

  it('returns undefined for unknown or empty data', () => {
    expect(decodeV4Revert('0xdeadbeef')).toBeUndefined()
    expect(decodeV4Revert('0x')).toBeUndefined()
    expect(decodeV4Revert(undefined)).toBeUndefined()
  })
})

describe('quotes without an update: a plain eth_call to the Router', () => {
  it('quoteV4ExactInput encodes (id, zeroForOne, amountIn) and decodes amountOut', async () => {
    const client = { call: vi.fn().mockResolvedValue({ data: uint(987n) }) }
    await expect(
      quoteV4ExactInput(client as never, op, { poolId: POOL, zeroForOne: true, amountIn: 1000n }),
    ).resolves.toBe(987n)
    const request = client.call.mock.calls[0][0]
    expect(request.to).toBe(op.router)
    expect(request.value).toBeUndefined()
    expect(decodeFunctionData({ abi: routerAbi, data: request.data })).toEqual({
      functionName: 'quoteExactInput',
      args: [POOL, true, 1000n],
    })
  })

  it('quoteV4ExactOutput and fetchV4MaxExactOut use their own methods', async () => {
    const client = { call: vi.fn().mockResolvedValue({ data: uint(5n) }) }
    await expect(
      quoteV4ExactOutput(client as never, op, { poolId: POOL, zeroForOne: false, amountOut: 42n }),
    ).resolves.toBe(5n)
    await expect(fetchV4MaxExactOut(client as never, op, { poolId: POOL, zeroForOne: false })).resolves.toBe(5n)
    expect(decodeFunctionData({ abi: routerAbi, data: client.call.mock.calls[0][0].data })).toEqual({
      functionName: 'quoteExactOutput',
      args: [POOL, false, 42n],
    })
    expect(decodeFunctionData({ abi: routerAbi, data: client.call.mock.calls[1][0].data })).toEqual({
      functionName: 'maxExactOut',
      args: [POOL, false],
    })
  })

  it('turns a stale-price revert into a V4RevertError that says so', async () => {
    const client = { call: vi.fn().mockRejectedValue(revertedCall(wrapped(selector('StaleFeed()')))) }
    const error = await quoteV4ExactInput(client as never, op, { poolId: POOL, zeroForOne: true, amountIn: 1n }).catch(
      (e) => e,
    )
    expect(error).toBeInstanceOf(V4RevertError)
    expect(error.reason).toBe('StaleFeed')
    expect(error.isStalePrice).toBe(true)
  })

  it('reports other reverts without flagging stale prices, and rethrows transport errors untouched', async () => {
    const reverted = { call: vi.fn().mockRejectedValue(revertedCall(selector('UnknownPool()'))) }
    const error = await quoteV4ExactInput(reverted as never, op, {
      poolId: POOL,
      zeroForOne: true,
      amountIn: 1n,
    }).catch((e) => e)
    expect(error.reason).toBe('UnknownPool')
    expect(error.isStalePrice).toBe(false)

    const down = new Error('fetch failed')
    const offline = { call: vi.fn().mockRejectedValue(down) }
    await expect(
      quoteV4ExactInput(offline as never, op, { poolId: POOL, zeroForOne: true, amountIn: 1n }),
    ).rejects.toBe(down)
  })
})

describe('quotes with an update: push prices, then quote, in one eth_call', () => {
  const update = { updateData: ['0xaa11', '0xbb22'] as Hex[], fee: 3n }
  const results = (pushed: { success: boolean; returnData: Hex }, read: { success: boolean; returnData: Hex }) => ({
    data: encodeFunctionResult({ abi: multicall3ValueAbi, functionName: 'aggregate3Value', result: [pushed, read] }),
  })
  const ok = { success: true, returnData: '0x' as Hex }

  it('calls Multicall3 with [Pyth.updatePriceFeeds{value: fee}, the quote] and funds the sender with the fee', async () => {
    const client = { call: vi.fn().mockResolvedValue(results(ok, { success: true, returnData: uint(777n) })) }
    await expect(
      quoteV4ExactInput(client as never, op, { poolId: POOL, zeroForOne: false, amountIn: 10n, update }),
    ).resolves.toBe(777n)

    const request = client.call.mock.calls[0][0]
    expect(request.to).toBe(op.multicall3)
    expect(request.value).toBe(3n)
    expect(request.stateOverride).toEqual([{ address: request.account, balance: 3n }])

    const [calls] = decodeFunctionData({ abi: multicall3ValueAbi, data: request.data }).args
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ target: op.pyth, value: 3n })
    // The payload reaches Pyth as bytes[], exactly as the Router will forward it.
    expect(decodeFunctionData({ abi: pythAbi, data: calls[0].callData })).toEqual({
      functionName: 'updatePriceFeeds',
      args: [update.updateData],
    })
    expect(calls[1]).toMatchObject({ target: op.router, value: 0n })
    expect(decodeFunctionData({ abi: routerAbi, data: calls[1].callData })).toEqual({
      functionName: 'quoteExactInput',
      args: [POOL, false, 10n],
    })
    // The value sent equals the sum of the inner values (Multicall3 requires it).
    expect(calls.reduce((sum, c) => sum + c.value, 0n)).toBe(request.value)
  })

  it('needs no balance override when Pyth charges nothing (OP Mainnet today)', async () => {
    const client = { call: vi.fn().mockResolvedValue(results(ok, { success: true, returnData: uint(1n) })) }
    await quoteV4ExactInput(client as never, op, {
      poolId: POOL,
      zeroForOne: true,
      amountIn: 1n,
      update: { ...update, fee: 0n },
    })
    expect(client.call.mock.calls[0][0].value).toBe(0n)
    expect(client.call.mock.calls[0][0].stateOverride).toBeUndefined()
  })

  it('falls back to the plain call for an empty update', async () => {
    const client = { call: vi.fn().mockResolvedValue({ data: uint(1n) }) }
    await quoteV4ExactInput(client as never, op, {
      poolId: POOL,
      zeroForOne: true,
      amountIn: 1n,
      update: { updateData: [], fee: 0n },
    })
    expect(client.call.mock.calls[0][0].to).toBe(op.router)
  })

  it('reports a failed quote with its reason, and a rejected payload as PythUpdateFailed', async () => {
    const failedQuote = {
      call: vi.fn().mockResolvedValue(results(ok, { success: false, returnData: selector('UnknownPool()') })),
    }
    const a = await quoteV4ExactInput(failedQuote as never, op, {
      poolId: POOL,
      zeroForOne: true,
      amountIn: 1n,
      update,
    }).catch((e) => e)
    expect(a).toBeInstanceOf(V4RevertError)
    expect(a.reason).toBe('UnknownPool')

    const failedPush = { call: vi.fn().mockResolvedValue(results({ success: false, returnData: '0xe69ffece' }, ok)) }
    const b = await quoteV4ExactInput(failedPush as never, op, {
      poolId: POOL,
      zeroForOne: true,
      amountIn: 1n,
      update,
    }).catch((e) => e)
    expect(b.reason).toBe('PythUpdateFailed')
  })

  it('previewV4AddLiquidity reads the Lens through the same path', async () => {
    const preview = encodeFunctionResult({ abi: lensAbi, functionName: 'previewAddLiquidity', result: [1n, 2n, 3n] })
    const client = { call: vi.fn().mockResolvedValue(results(ok, { success: true, returnData: preview })) }
    await expect(
      previewV4AddLiquidity(client as never, op, { poolId: POOL, maxBase: 10n, maxQuote: 20n, update }),
    ).resolves.toEqual({
      baseIn: 1n,
      quoteIn: 2n,
      shares: 3n,
    })
    const [calls] = decodeFunctionData({ abi: multicall3ValueAbi, data: client.call.mock.calls[0][0].data }).args
    expect(calls[1].target).toBe(op.lens)
    expect(decodeFunctionData({ abi: lensAbi, data: calls[1].callData }).args).toEqual([POOL, 10n, 20n])
  })
})
