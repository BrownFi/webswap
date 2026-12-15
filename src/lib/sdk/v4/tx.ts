import { encodeFunctionData, type Address, type Hex } from 'viem'
import { coreAbi, routerAbi } from './abis'
import type { V4Deployment } from './addresses'
import { maxAfterSlippage, minAfterSlippage } from './math'
import type { V4PythUpdate } from './pyth'

/**
 * Transactions for V4, as plain { to, data, value } requests. Nothing here signs
 * or sends: the same request can be simulated (eth_call), gas-estimated and then
 * handed to any wallet.
 *
 * Priced calls (swap, add liquidity) go to the ROUTER with fresh Pyth payloads and
 * `value` = Pyth.getUpdateFee(updateData) exactly — one wei off reverts
 * InvalidPythFee. Remove liquidity and claim fees go to the CORE directly: they
 * are pro-rata / fee payouts that read no price, so they take no update and no value.
 */
export interface V4TxRequest {
  to: Address
  data: Hex
  value: bigint
}

type Update = Pick<V4PythUpdate, 'updateData' | 'fee'>

function updateArgs(update: Update): { updateData: Hex[]; value: bigint } {
  // The Router accepts an empty update only with zero value; a non-empty one needs the exact fee.
  if (update.updateData.length === 0 && update.fee !== 0n) throw new Error('V4: a fee without update data')
  return { updateData: [...update.updateData], value: update.fee }
}

export interface V4SwapTxArgs {
  poolId: Hex
  /** From v4SwapDirection(pool, tokenIn).zeroForOne. */
  zeroForOne: boolean
  /** true: `amountIn` is exact, at least the slippage-reduced `amountOut` must arrive.
   *  false: `amountOut` is exact, at most the slippage-raised `amountIn` may be taken. */
  exactIn: boolean
  /** Quoted (or typed) input amount. */
  amountIn: bigint
  /** Quoted (or typed) output amount. */
  amountOut: bigint
  slippageBps: number
  recipient: Address
  /** Unix seconds. */
  deadline: bigint
  update: Update
}

/** The bound the swap is sent with: minimum output (exact in) or maximum input (exact out). */
export function v4SwapLimit(args: Pick<V4SwapTxArgs, 'exactIn' | 'amountIn' | 'amountOut' | 'slippageBps'>): bigint {
  return args.exactIn
    ? minAfterSlippage(args.amountOut, args.slippageBps)
    : maxAfterSlippage(args.amountIn, args.slippageBps)
}

/** Router.exactInput / Router.exactOutput. The input token must be approved to the Router. */
export function buildV4SwapTx(deployment: V4Deployment, args: V4SwapTxArgs): V4TxRequest {
  if (args.amountIn <= 0n || args.amountOut <= 0n) throw new Error('V4: swap amounts must be positive')
  const { updateData, value } = updateArgs(args.update)
  const limit = v4SwapLimit(args)
  const data = args.exactIn
    ? encodeFunctionData({
        abi: routerAbi,
        functionName: 'exactInput',
        args: [args.poolId, args.zeroForOne, args.amountIn, limit, args.recipient, args.deadline, updateData],
      })
    : encodeFunctionData({
        abi: routerAbi,
        functionName: 'exactOutput',
        args: [args.poolId, args.zeroForOne, args.amountOut, limit, args.recipient, args.deadline, updateData],
      })
  return { to: deployment.router, data, value }
}

export interface V4AddLiquidityTxArgs {
  poolId: Hex
  /** Most base / quote the Router may pull. Both must be approved to the Router; what is not used is refunded. */
  maxBase: bigint
  maxQuote: bigint
  /** Shares from Lens.previewAddLiquidity for these maxima; the transaction requires this minus slippage. */
  expectedShares: bigint
  slippageBps: number
  recipient: Address
  deadline: bigint
  update: Update
}

/** Router.addLiquidity. On a restricted pool both the sender and the Router need deposit access. */
export function buildV4AddLiquidityTx(deployment: V4Deployment, args: V4AddLiquidityTxArgs): V4TxRequest {
  if (args.maxBase <= 0n && args.maxQuote <= 0n) throw new Error('V4: nothing to deposit')
  const { updateData, value } = updateArgs(args.update)
  const minShares = minAfterSlippage(args.expectedShares, args.slippageBps)
  const data = encodeFunctionData({
    abi: routerAbi,
    functionName: 'addLiquidity',
    args: [args.poolId, args.maxBase, args.maxQuote, minShares, args.recipient, args.deadline, updateData],
  })
  return { to: deployment.router, data, value }
}

export interface V4RemoveLiquidityTxArgs {
  poolId: Hex
  shares: bigint
  /** From v4RemovePreview(pool, shares); the transaction requires these minus slippage. */
  expectedBase: bigint
  expectedQuote: bigint
  slippageBps: number
  deadline: bigint
}

/**
 * Core.removeLiquidity, called by the LP holder. The Core burns the shares itself
 * (BFV4LPToken.burn is onlyCore), so NO LP-token approval is needed. It also pays
 * out the holder's pending LP fees in the same call.
 */
export function buildV4RemoveLiquidityTx(deployment: V4Deployment, args: V4RemoveLiquidityTxArgs): V4TxRequest {
  if (args.shares <= 0n) throw new Error('V4: no shares to remove')
  const data = encodeFunctionData({
    abi: coreAbi,
    functionName: 'removeLiquidity',
    args: [
      args.poolId,
      args.shares,
      minAfterSlippage(args.expectedBase, args.slippageBps),
      minAfterSlippage(args.expectedQuote, args.slippageBps),
      args.deadline,
    ],
  })
  return { to: deployment.core, data, value: 0n }
}

/** Core.claimFees: pays the caller's accrued LP fees (Lens.claimable) in base and quote. */
export function buildV4ClaimFeesTx(deployment: V4Deployment, poolId: Hex): V4TxRequest {
  return {
    to: deployment.core,
    data: encodeFunctionData({ abi: coreAbi, functionName: 'claimFees', args: [poolId] }),
    value: 0n,
  }
}
