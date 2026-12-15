import {
  BaseError,
  decodeErrorResult,
  decodeFunctionResult,
  encodeFunctionData,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem'
import { lensAbi, multicall3ValueAbi, pythAbi, routerAbi, v4ErrorsAbi } from './abis'
import type { V4Deployment } from './addresses'
import type { V4PythUpdate } from './pyth'

/**
 * Quotes and previews, by simulation (eth_call) — nothing here sends a transaction.
 *
 * Router.quoteExactInput / quoteExactOutput / maxExactOut are `nonpayable` in the
 * ABI because the Lens runs the swap inside PoolManager.unlock and reverts with
 * the result; they are only ever meant to be eth_call'ed.
 *
 * Fresh prices: the quote methods take no update payload and read the prices
 * STORED in Pyth, so they revert StaleFeed whenever nobody has pushed a price
 * within the feed's max age (3,700 s on RC1; on 2026-12-15 the stored OP prices
 * were months old). The transaction itself does not have that problem — it pushes
 * the update first. To quote what the transaction will actually see, pass the
 * same `update` here: the quote is then simulated as
 *
 *   Multicall3.aggregate3Value([ Pyth.updatePriceFeeds{value: fee}(updateData), <the read> ])
 *
 * in ONE eth_call, so the read runs after the update without anything being
 * written. The call's sender gets `fee` wei through a balance state override.
 */

/** Sender of the "update, then read" simulation. Its balance is overridden; it never signs anything. */
const SIMULATION_SENDER: Address = '0x000000000000000000000000000000000000dEaD'

const ERRORS_ABI = [...v4ErrorsAbi, ...routerAbi, ...lensAbi]

/**
 * Name of the custom error in a revert payload, e.g. `StaleFeed`. A revert raised
 * inside the Core hook arrives wrapped by PoolManager as
 * WrappedError(target, selector, reason, details); the inner reason is unwrapped.
 * Returns undefined when the payload is not a known error.
 */
export function decodeV4Revert(data: Hex | undefined): string | undefined {
  if (!data || data.length < 10) return undefined
  try {
    const decoded = decodeErrorResult({ abi: ERRORS_ABI, data })
    if (decoded.errorName === 'WrappedError') {
      const reason = (decoded.args as readonly unknown[])[2] as Hex
      return decodeV4Revert(reason) ?? 'WrappedError'
    }
    return decoded.errorName
  } catch {
    return undefined
  }
}

/** A V4 simulation that reverted. `reason` is the custom error name when it could be decoded. */
export class V4RevertError extends Error {
  readonly reason: string | undefined
  readonly data: Hex | undefined
  constructor(reason: string | undefined, data: Hex | undefined, cause?: unknown) {
    super(reason ? `V4 call reverted: ${reason}` : 'V4 call reverted', { cause })
    this.name = 'V4RevertError'
    this.reason = reason
    this.data = data
  }
  /** The stored oracle prices are too old (or otherwise unusable) — a fresh Pyth update is needed. */
  get isStalePrice(): boolean {
    return this.reason === 'StaleFeed' || this.reason === 'FeedQuorumNotMet'
  }
}

/** Pull the raw revert payload out of whatever viem threw. */
function revertDataOf(error: unknown): Hex | undefined {
  if (!(error instanceof BaseError)) return undefined
  const withData = error.walk((e) => typeof e === 'object' && e !== null && 'data' in e) as { data?: unknown } | null
  const data = withData?.data
  if (typeof data === 'string') return data as Hex
  if (typeof data === 'object' && data !== null && typeof (data as { data?: unknown }).data === 'string') {
    return (data as { data: Hex }).data
  }
  return undefined
}

type CallClient = Pick<PublicClient, 'call'>
interface Read {
  to: Address
  data: Hex
}

/**
 * eth_call `read`, optionally after pushing `update` to Pyth in the same call.
 * Returns the read's return data; throws V4RevertError when it (or the update) reverts.
 */
export async function simulateV4Read(
  client: CallClient,
  deployment: V4Deployment,
  read: Read,
  update?: Pick<V4PythUpdate, 'updateData' | 'fee'>,
): Promise<Hex> {
  if (!update || update.updateData.length === 0) {
    try {
      const { data } = await client.call({ to: read.to, data: read.data })
      return data ?? '0x'
    } catch (error) {
      const data = revertDataOf(error)
      if (data === undefined) throw error // transport failure, not a revert
      throw new V4RevertError(decodeV4Revert(data), data, error)
    }
  }

  const { data } = await client.call({
    account: SIMULATION_SENDER,
    to: deployment.multicall3,
    value: update.fee,
    data: encodeFunctionData({
      abi: multicall3ValueAbi,
      functionName: 'aggregate3Value',
      args: [
        [
          {
            target: deployment.pyth,
            allowFailure: true,
            value: update.fee,
            callData: encodeFunctionData({ abi: pythAbi, functionName: 'updatePriceFeeds', args: [update.updateData] }),
          },
          { target: read.to, allowFailure: true, value: 0n, callData: read.data },
        ],
      ],
    }),
    stateOverride: update.fee > 0n ? [{ address: SIMULATION_SENDER, balance: update.fee }] : undefined,
  })
  const [pushed, result] = decodeFunctionResult({
    abi: multicall3ValueAbi,
    functionName: 'aggregate3Value',
    data: data ?? '0x',
  })
  if (!pushed.success) throw new V4RevertError('PythUpdateFailed', pushed.returnData)
  if (!result.success) throw new V4RevertError(decodeV4Revert(result.returnData), result.returnData)
  return result.returnData
}

interface QuoteArgs {
  poolId: Hex
  /** From v4SwapDirection(pool, tokenIn).zeroForOne. */
  zeroForOne: boolean
  /** Push these prices first, so the quote matches what the transaction will execute against. */
  update?: Pick<V4PythUpdate, 'updateData' | 'fee'>
}

const readRouter = (client: CallClient, deployment: V4Deployment, data: Hex, update: QuoteArgs['update']) =>
  simulateV4Read(client, deployment, { to: deployment.router, data }, update)

/** Amount of the output token received for exactly `amountIn` of the input token. */
export async function quoteV4ExactInput(
  client: CallClient,
  deployment: V4Deployment,
  { poolId, zeroForOne, amountIn, update }: QuoteArgs & { amountIn: bigint },
): Promise<bigint> {
  const call = { abi: routerAbi, functionName: 'quoteExactInput' } as const
  const data = await readRouter(
    client,
    deployment,
    encodeFunctionData({ ...call, args: [poolId, zeroForOne, amountIn] }),
    update,
  )
  return decodeFunctionResult({ ...call, data })
}

/** Amount of the input token needed to receive exactly `amountOut` of the output token. */
export async function quoteV4ExactOutput(
  client: CallClient,
  deployment: V4Deployment,
  { poolId, zeroForOne, amountOut, update }: QuoteArgs & { amountOut: bigint },
): Promise<bigint> {
  const call = { abi: routerAbi, functionName: 'quoteExactOutput' } as const
  const data = await readRouter(
    client,
    deployment,
    encodeFunctionData({ ...call, args: [poolId, zeroForOne, amountOut] }),
    update,
  )
  return decodeFunctionResult({ ...call, data })
}

/** Largest exact-output amount the pool can fill in this direction (0 when it can fill none). */
export async function fetchV4MaxExactOut(
  client: CallClient,
  deployment: V4Deployment,
  { poolId, zeroForOne, update }: QuoteArgs,
): Promise<bigint> {
  const call = { abi: routerAbi, functionName: 'maxExactOut' } as const
  const data = await readRouter(client, deployment, encodeFunctionData({ ...call, args: [poolId, zeroForOne] }), update)
  return decodeFunctionResult({ ...call, data })
}

/** Lens.previewAddLiquidity: what a deposit of up to (maxBase, maxQuote) takes and mints. Needs fresh prices too. */
export async function previewV4AddLiquidity(
  client: CallClient,
  deployment: V4Deployment,
  {
    poolId,
    maxBase,
    maxQuote,
    update,
  }: { poolId: Hex; maxBase: bigint; maxQuote: bigint; update?: QuoteArgs['update'] },
): Promise<{ baseIn: bigint; quoteIn: bigint; shares: bigint }> {
  const data = encodeFunctionData({
    abi: lensAbi,
    functionName: 'previewAddLiquidity',
    args: [poolId, maxBase, maxQuote],
  })
  const returned = await simulateV4Read(client, deployment, { to: deployment.lens, data }, update)
  const [baseIn, quoteIn, shares] = decodeFunctionResult({
    abi: lensAbi,
    functionName: 'previewAddLiquidity',
    data: returned,
  })
  return { baseIn, quoteIn, shares }
}
