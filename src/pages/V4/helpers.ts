import { formatUnits } from 'viem'
import { formatNumber } from 'utils/prices'

/** Raw units → a number for display maths (USD values). Never used for amounts that are sent. */
export const toNumber = (raw: bigint | undefined, decimals: number): number =>
  raw === undefined ? 0 : Number(formatUnits(raw, decimals))

/** Raw units → "1,234.56" for display. */
export const formatAmount = (raw: bigint | undefined, decimals: number, maximumFractionDigits = 6): string =>
  raw === undefined ? '-' : formatNumber(toNumber(raw, decimals), { maximumFractionDigits })

/** Transaction deadline in unix seconds: the user's setting when the block time is known, else 20 minutes. */
export const deadlineOf = (deadline: { toString(): string } | undefined): bigint =>
  deadline ? BigInt(deadline.toString()) : BigInt(Math.floor(Date.now() / 1000) + 20 * 60)
