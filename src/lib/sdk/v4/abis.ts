import { parseAbi } from 'viem'

export { routerAbi } from './generated/routerAbi'
export { lensAbi } from './generated/lensAbi'
export { coreAbi } from './generated/coreAbi'
export { configAbi } from './generated/configAbi'
export { factoryAbi } from './generated/factoryAbi'
export { lpTokenAbi } from './generated/lpTokenAbi'

/** The two Pyth entry points the Router itself uses (contracts/src/interfaces/IPythUpdater.sol). */
export const pythAbi = parseAbi([
  'function getUpdateFee(bytes[] updateData) view returns (uint256 feeAmount)',
  'function updatePriceFeeds(bytes[] updateData) payable',
])

/** Multicall3.aggregate3Value — used to simulate "push prices, then quote" in one eth_call. */
export const multicall3ValueAbi = parseAbi([
  'struct Call3Value { address target; bool allowFailure; uint256 value; bytes callData; }',
  'struct Result { bool success; bytes returnData; }',
  'function aggregate3Value(Call3Value[] calls) payable returns (Result[] returnData)',
])

/**
 * Custom errors a V4 call can revert with that are missing from the deployed
 * contracts' own ABIs. The oracle and curve libraries raise the file-level errors
 * of BFV4Types.sol (several by raw selector), and a revert inside the Core hook
 * reaches the caller wrapped by the Uniswap v4 PoolManager as WrappedError.
 */
export const v4ErrorsAbi = parseAbi([
  // contracts/src/g1/BFV4Types.sol
  'error Unauthorized()',
  'error UnknownPool()',
  'error UnsupportedToken()',
  'error InvalidPoolConfig()',
  'error InvalidCallback()',
  'error Paused()',
  'error AccessDenied()',
  'error Expired()',
  'error Slippage()',
  'error LiquidityChangedAfterSwap()',
  'error TickSpacingExhausted()',
  'error OracleDisabled()',
  'error InvalidOracleDescriptor()',
  'error InvalidFeedRead()',
  'error StaleFeed()',
  'error LowConfidence()',
  'error DiscrepancyTooHigh()',
  'error AmmSourcesDisagree()',
  'error FeedsDisagree()',
  'error FeedQuorumNotMet()',
  'error GammaZeroOut()',
  'error GammaWall()',
  'error InvalidOracleProposal()',
  'error InventoryCheckFailed()',
  'error NonPositivePriceFactor()',
  'error PriceBelowQ64Minimum()',
  'error InvalidFeePolicy()',
  'error InvalidSplit()',
  'error UnsupportedCurrency()',
  'error FeeGrowthOverflow()',
  'error FeeBalanceOverflow()',
  // listed in the deployed BFV4Curve library ABI (contracts/src/libraries/BFV4Math.sol)
  'error BuyFactorNotPositive()',
  'error ZeroPrice()',
  // contracts/src/g1/BFV4Router.sol
  'error InvalidRouterConfig()',
  'error InvalidAmount()',
  'error InvalidRecipient()',
  'error InvalidSwapDelta()',
  'error Reentrant()',
  'error InvalidPythFee()',
  // v4-core CustomRevert: a hook revert as seen through PoolManager
  'error WrappedError(address target, bytes4 selector, bytes reason, bytes details)',
])
