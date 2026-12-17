import type { Hex } from 'viem'
import { V4RevertError, decodeV4Revert } from './quotes'

/** A short label for the toast/button and a longer hint with the likely fix. */
export interface V4ErrorEntry {
  label: string
  hint: string
}

const REFRESH = 'Refresh the quote and try again.'
const ORACLE_WAIT =
  'The pool refuses to trade until its price sources agree again. This is temporary and unrelated to your amount — try again shortly.'

/**
 * V4 custom errors (BFV4Types.sol, BFV4Router.sol, the oracle/curve libraries) in
 * the user's words. Keyed by the Solidity error name as decodeV4Revert returns it;
 * a revert inside the Core hook arrives as WrappedError and is unwrapped first.
 */
export const V4_ERROR_REGISTRY: Record<string, V4ErrorEntry> = {
  // Router
  InvalidPythFee: {
    label: 'Price update fee changed',
    hint: 'The oracle fee sent with the transaction no longer matches what the price update costs. ' + REFRESH,
  },
  InvalidAmount: { label: 'Invalid amount', hint: 'Enter an amount greater than zero (and not absurdly large).' },
  InvalidRecipient: { label: 'Invalid recipient', hint: 'The recipient address cannot be the zero address.' },
  InvalidSwapDelta: {
    label: 'Swap could not be settled',
    hint: 'The pool returned an unexpected result for this swap. ' + REFRESH,
  },
  Reentrant: { label: 'Router busy', hint: 'The router rejected a nested call. Try again.' },
  PythUpdateFailed: {
    label: 'Price update rejected',
    hint: 'The oracle did not accept the signed price update. ' + REFRESH,
  },
  // Core / shared
  Expired: { label: 'Transaction expired', hint: 'It took longer than your transaction deadline. ' + REFRESH },
  Slippage: {
    label: 'Price moved past your slippage',
    hint: 'The result fell outside your slippage tolerance. Raise the tolerance in settings or try again.',
  },
  AccessDenied: {
    label: 'Private pool — deposit not allowed',
    hint: 'Only wallets allowed by the pool curator can add liquidity here, and the router must be allowed too. Ask the curator for access.',
  },
  UnknownPool: { label: 'Pool not found', hint: 'This pool is not registered on BrownFi V4.' },
  Paused: { label: 'Protocol paused', hint: 'BrownFi V4 is paused by its guardian. Removing liquidity still works.' },
  Unauthorized: { label: 'Not authorized', hint: 'Your wallet is not allowed to perform this action.' },
  InvalidPoolConfig: {
    label: 'Parameters rejected',
    hint: 'The pool refused these parameters: a value is outside the protocol bounds, moves too far in one update, or does not fit the pool oracle.',
  },
  InvalidOracleDescriptor: { label: 'Oracle configuration rejected', hint: 'The pool oracle does not accept this configuration.' },
  UnsupportedToken: { label: 'Unsupported token', hint: 'This token cannot be used with this pool.' },
  LiquidityChangedAfterSwap: {
    label: 'Swap blocked after a liquidity change',
    hint: 'The pool refuses a swap in the same transaction that changed its liquidity after a trade. Send the swap as its own transaction.',
  },
  // Oracle
  StaleFeed: {
    label: 'Oracle price is stale',
    hint: 'The pool has no fresh price for one of its tokens. ' + REFRESH,
  },
  FeedQuorumNotMet: {
    label: 'Not enough fresh price feeds',
    hint: 'Too few of the pool’s price feeds are fresh right now. ' + REFRESH,
  },
  DiscrepancyTooHigh: { label: 'Price sources disagree', hint: ORACLE_WAIT },
  AmmSourcesDisagree: { label: 'Price sources disagree', hint: ORACLE_WAIT },
  FeedsDisagree: { label: 'Price feeds disagree', hint: ORACLE_WAIT },
  LowConfidence: {
    label: 'Oracle price too uncertain',
    hint: 'The price feed is reporting a wide confidence range. Try again shortly.',
  },
  InvalidFeedRead: { label: 'Oracle price unavailable', hint: 'A price feed returned an invalid value. Try again shortly.' },
  OracleDisabled: { label: 'Pool oracle disabled', hint: 'The oracle of this pool has been switched off by governance.' },
  // Curve capacity
  GammaWall: {
    label: 'Amount exceeds pool capacity',
    hint: 'This trade would push the pool past its inventory limit. Reduce the amount, or trade the other direction.',
  },
  GammaZeroOut: {
    label: 'Amount exceeds pool capacity',
    hint: 'The pool cannot fill this amount in this direction. Reduce the amount.',
  },
  InventoryCheckFailed: {
    label: 'Amount exceeds pool capacity',
    hint: 'The pool does not hold enough of the output token for this trade. Reduce the amount.',
  },
  FeeGrowthOverflow: { label: 'Amount too large', hint: 'Reduce the amount.' },
  FeeBalanceOverflow: { label: 'Amount too large', hint: 'Reduce the amount.' },
}

/** Registry entry for a decoded error name. Unknown names still get a readable fallback. */
export function v4ErrorEntry(name: string | undefined): V4ErrorEntry | undefined {
  if (!name) return undefined
  return V4_ERROR_REGISTRY[name] ?? { label: `Contract rejected the call (${name})`, hint: 'Please report this to the team.' }
}

/** Every place ethers v5 / viem / wagmi may carry the raw revert payload. */
function revertPayloads(err: unknown): string[] {
  if (!err || typeof err !== 'object') return []
  const e = err as Record<string, any>
  const candidates: unknown[] = [
    e.data,
    e?.error?.data,
    e?.error?.data?.data,
    e?.error?.error?.data,
    e?.cause?.data,
    e?.cause?.data?.data,
    e?.cause?.cause?.data,
    e?.cause?.error?.data,
    e?.info?.error?.data,
    e?.data?.data,
  ]
  return candidates.filter((c): c is string => typeof c === 'string' && /^0x[0-9a-fA-F]{8,}$/.test(c))
}

// viem decodes the built-in Error(string) / Panic(uint256) against any ABI. Those are
// not V4 custom errors — string reverts belong to the V2/V3 registry in decodeContractError.
const NOT_V4 = new Set(['Error', 'Panic'])

/**
 * The V4 custom error behind whatever a failed call threw, or undefined when it is
 * not a V4 error. Accepts a V4RevertError (simulation) and raw ethers/viem errors.
 */
export function v4ErrorNameOf(err: unknown): string | undefined {
  if (err instanceof V4RevertError && err.reason && !NOT_V4.has(err.reason)) return err.reason
  for (const payload of revertPayloads(err)) {
    const name = decodeV4Revert(payload as Hex)
    if (name && !NOT_V4.has(name)) return name
  }
  return undefined
}

/** "<label>. <hint>" for a V4 revert, or undefined when `err` is not one. */
export function describeV4Error(err: unknown): string | undefined {
  const name = v4ErrorNameOf(err)
  // The Lens reverts with QuoteResult to return a quote; it is never a failure to report.
  if (!name || name === 'QuoteResult') return undefined
  const entry = v4ErrorEntry(name)
  return entry ? `${entry.label}. ${entry.hint}` : undefined
}

/** Just the label, for compact surfaces such as a disabled button. */
export function v4ErrorLabel(err: unknown): string | undefined {
  const name = v4ErrorNameOf(err)
  if (!name || name === 'QuoteResult') return undefined
  return v4ErrorEntry(name)?.label
}
