import type { CSSProperties } from 'react'
import { Token, TokenAmount } from '@brownfi/sdk'
import { formatUnits } from 'viem'
import { useToken } from 'hooks/Tokens'
import type { V4Pool } from 'lib/sdk/v4'
import { formatNumber } from 'utils/prices'

/** SDK Token objects for a pool's base and quote (token list first, on-chain metadata otherwise). */
export function useV4PoolTokens(pool: Pick<V4Pool, 'base' | 'quote'> | undefined): {
  base: Token | undefined
  quote: Token | undefined
} {
  const base = useToken(pool?.base)
  const quote = useToken(pool?.quote)
  return { base: base ?? undefined, quote: quote ?? undefined }
}

/** Raw units → a number for display maths (USD values). Never used for amounts that are sent. */
export const toNumber = (raw: bigint | undefined, decimals: number): number =>
  raw === undefined ? 0 : Number(formatUnits(raw, decimals))

/** Raw units → "1,234.56" for display. */
export const formatAmount = (raw: bigint | undefined, decimals: number, maximumFractionDigits = 6): string =>
  raw === undefined ? '-' : formatNumber(toNumber(raw, decimals), { maximumFractionDigits })

/** Raw units → a plain decimal string an input field can show (6 significant digits). */
export const toInputValue = (raw: bigint | undefined, token: Token | undefined): string =>
  raw === undefined || !token ? '' : new TokenAmount(token, raw.toString()).toSignificant(6)

export const short = (hex: string, lead = 6, tail = 4) => `${hex.slice(0, lead + 2)}…${hex.slice(-tail)}`

/** USD value of `base` + `quote` raw amounts, or undefined while a price is missing. */
export function v4UsdValue(
  pool: Pick<V4Pool, 'baseDecimals' | 'quoteDecimals'>,
  amounts: { base: bigint; quote: bigint },
  usd: { baseUsd: number | undefined; quoteUsd: number | undefined },
): number | undefined {
  if (usd.baseUsd === undefined || usd.quoteUsd === undefined) return undefined
  return toNumber(amounts.base, pool.baseDecimals) * usd.baseUsd + toNumber(amounts.quote, pool.quoteDecimals) * usd.quoteUsd
}

export const panelStyle: CSSProperties = { border: '1px solid #493E35', borderRadius: '12px', background: 'transparent' }
export const panelTitleStyle: CSSProperties = { fontFamily: 'Inter', fontWeight: 600, fontSize: '24px', color: '#D8A072' }
export const muted = '#978A80'

/** Transaction deadline in unix seconds: the user's setting when the block time is known, else 20 minutes. */
export const deadlineOf = (deadline: { toString(): string } | undefined): bigint =>
  deadline ? BigInt(deadline.toString()) : BigInt(Math.floor(Date.now() / 1000) + 20 * 60)
