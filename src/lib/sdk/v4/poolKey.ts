import { encodeAbiParameters, getAddress, isAddressEqual, keccak256, type Address, type Hex } from 'viem'

/**
 * Pool key and swap direction, mirroring contracts/src/g1/BFV4PoolKey.sol.
 *
 * A V4 pool is described by (base, quote) but trades through a Uniswap v4
 * PoolKey whose currencies are SORTED BY ADDRESS:
 *
 *   (token0, token1) = base < quote ? (base, quote) : (quote, base)
 *
 * so base is currency0 on some pools and currency1 on others. The Router's
 * `zeroForOne` flag speaks in currency terms — true means "pay currency0, receive
 * currency1" (BFV4Router.unlockCallback: input = zeroForOne ? currency0 : currency1).
 */

/** v4-core LPFeeLibrary.DYNAMIC_FEE_FLAG — every BrownFi pool uses the dynamic-fee flag. */
export const DYNAMIC_FEE_FLAG = 0x800000

export interface V4PoolKey {
  currency0: Address
  currency1: Address
  fee: number
  tickSpacing: number
  hooks: Address
}

const lessThan = (a: Address, b: Address): boolean => BigInt(a) < BigInt(b)

/** [currency0, currency1] for a (base, quote) pair: plain numeric address order. */
export function sortCurrencies(base: Address, quote: Address): [Address, Address] {
  if (isAddressEqual(base, quote)) throw new Error('V4: base and quote are the same token')
  return lessThan(base, quote) ? [getAddress(base), getAddress(quote)] : [getAddress(quote), getAddress(base)]
}

/** BFV4PoolKey.key(core, base, quote, spacing). The hook is the Core contract. */
export function v4PoolKey(core: Address, base: Address, quote: Address, tickSpacing: number): V4PoolKey {
  const [currency0, currency1] = sortCurrencies(base, quote)
  return { currency0, currency1, fee: DYNAMIC_FEE_FLAG, tickSpacing, hooks: getAddress(core) }
}

/** Uniswap v4 PoolId: keccak256(abi.encode(PoolKey)). */
export function v4PoolId(key: V4PoolKey): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }],
      [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks],
    ),
  )
}

export interface V4SwapDirection {
  /** The Router's flag: true = pay currency0, receive currency1. */
  zeroForOne: boolean
  tokenIn: Address
  tokenOut: Address
  /** True when the trader pays the pool's base token (and receives quote). */
  baseIn: boolean
}

/**
 * Direction of a swap that PAYS `tokenIn` on a pool of (base, quote).
 * zeroForOne is true exactly when tokenIn is the lower of the two addresses.
 * Throws when tokenIn is neither of the pool's tokens.
 */
export function v4SwapDirection(pool: { base: Address; quote: Address }, tokenIn: Address): V4SwapDirection {
  const baseIn = isAddressEqual(tokenIn, pool.base)
  if (!baseIn && !isAddressEqual(tokenIn, pool.quote)) throw new Error(`V4: ${tokenIn} is not a token of this pool`)
  const [currency0] = sortCurrencies(pool.base, pool.quote)
  const tokenOut = baseIn ? pool.quote : pool.base
  return {
    zeroForOne: isAddressEqual(tokenIn, currency0),
    tokenIn: getAddress(tokenIn),
    tokenOut: getAddress(tokenOut),
    baseIn,
  }
}
