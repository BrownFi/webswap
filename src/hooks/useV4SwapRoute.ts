/**
 * BrownFi V4 as a route source of the Swap page.
 *
 * On a V4 chain (OP Mainnet) the Swap page is the same page as everywhere else;
 * what changes is where the route comes from. This hook produces the `brownfi-v4`
 * UnifiedRoute that useBestSwapRoute hands to the page: one pool per pair, quoted
 * by simulating the Router after a fresh Pyth update (hooks/useV4.ts), both
 * exact-in and exact-out. useV4SwapCallback sends the swap for that route.
 *
 * Native ETH: V4 pools hold WETH and the Router takes ERC-20 only. ETH ⇄ WETH is
 * the page's ordinary wrap; ETH against any other token is refused with a message.
 */
import { useCallback, useMemo } from 'react'
import { Currency, CurrencyAmount, ETHER, Token, TokenAmount } from '@brownfi/sdk'
import { BigNumber } from '@ethersproject/bignumber'
import { useQueryClient } from '@tanstack/react-query'
import { useLocation } from 'react-router-dom'
import type { Address } from 'viem'
import { useActiveWeb3React } from 'hooks'
import useDebounce from 'hooks/useDebounce'
import {
  V4_QUOTE_REFRESH_MS,
  fetchV4PythUpdateCached,
  selectV4SwapPool,
  useV4Pools,
  useV4Quote,
  useV4SendTransaction,
  useV4UsdPrices,
  type V4Quote,
} from 'hooks/useV4'
import { buildV4SwapTx, getV4Deployment, v4ErrorLabel, v4PriceImpact, v4SwapLimit, type V4Pool } from 'lib/sdk/v4'
import { Field } from 'state/swap/actions'
import { tryParseAmount } from 'state/swap/hooks'
import { getTokenSymbol } from 'utils'
import { warningSeveritySlippage } from 'utils/prices'
import { parseV4PoolRef } from 'utils/v4Links'
import type { UnifiedRoute } from './useBestSwapRoute'

export const V4_SOURCE = 'brownfi-v4' as const
export const V4_SOURCE_NAME = 'BrownFi V4'
export const V4_WRAP_FIRST_MESSAGE = 'Wrap ETH to WETH to swap on V4'
export const V4_NO_POOL_MESSAGE = 'No V4 pool for this pair'

/** What a `brownfi-v4` route carries besides the generic UnifiedRoute amounts. */
export interface V4RouteDetails {
  pool: V4Pool
  quote: V4Quote
  /** true: the input amount is exact. false: the output amount is exact. */
  exactIn: boolean
  /** The V4 Router: spender of the input token and target of the swap. */
  router: Address
  slippageBps: number
  inputAmount: TokenAmount
  outputAmount: TokenAmount
  /** The bound the swap is sent with: minimum received (exact in) or maximum sold (exact out). */
  limit: TokenAmount
  /** The most the Router can pull: the exact input, or the maximum sold on exact out. */
  maxSpend: TokenAmount
  /** Fraction worse than the oracle price, pool fee included (0.003 = 0.3 %). Undefined when no reference price. */
  priceImpact: number | undefined
}

/** The `brownfi-v4` route for a quote. */
export function buildV4Route(args: {
  pool: V4Pool
  quote: V4Quote
  exactIn: boolean
  tokenIn: Token
  tokenOut: Token
  slippageBps: number
  router: Address
  /** Quote tokens per 1 base token (oracle), when known. */
  referencePrice: number | undefined
}): UnifiedRoute {
  const { pool, quote, exactIn, tokenIn, tokenOut, slippageBps, router, referencePrice } = args
  const limitRaw = v4SwapLimit({ exactIn, amountIn: quote.amountIn, amountOut: quote.amountOut, slippageBps })
  const inputAmount = new TokenAmount(tokenIn, quote.amountIn.toString())
  const outputAmount = new TokenAmount(tokenOut, quote.amountOut.toString())
  const limit = new TokenAmount(exactIn ? tokenOut : tokenIn, limitRaw.toString())
  return {
    source: V4_SOURCE,
    sourceName: V4_SOURCE_NAME,
    amountOut: BigNumber.from(quote.amountOut.toString()),
    // Exact out: the output is not subject to slippage, the input is (see `limit`).
    amountOutMin: BigNumber.from((exactIn ? limitRaw : quote.amountOut).toString()),
    v4: {
      pool,
      quote,
      exactIn,
      router,
      slippageBps,
      inputAmount,
      outputAmount,
      limit,
      maxSpend: exactIn ? inputAmount : limit,
      priceImpact: v4PriceImpact({
        baseIn: quote.baseIn,
        amountIn: quote.amountIn,
        amountOut: quote.amountOut,
        baseDecimals: pool.baseDecimals,
        quoteDecimals: pool.quoteDecimals,
        referencePrice,
      }),
    },
  }
}

/** A `brownfi-v4` row that cannot be used, with the reason shown in the route picker. */
export const unavailableV4Route = (reason: string): UnifiedRoute => ({
  source: V4_SOURCE,
  sourceName: V4_SOURCE_NAME,
  amountOut: BigNumber.from(0),
  amountOutMin: BigNumber.from(0),
  unavailable: { reason },
})

/** What stands between the user and a V4 swap, in the order they have to fix it. */
export function v4SwapInputError(s: {
  hasCurrencies: boolean
  /** ETH on one side and a token other than WETH on the other. */
  nativeSide: boolean
  hasAmount: boolean
  /** The pool list has loaded and holds no pool for the pair. */
  noPool: boolean
  /** The settled quote failed; `quoteError` is what it threw. */
  quoteFailed: boolean
  quoteError?: unknown
  insufficientBalance: boolean
  inputSymbol: string
}): string | undefined {
  if (!s.hasCurrencies) return 'Select a token'
  if (s.nativeSide) return V4_WRAP_FIRST_MESSAGE
  if (!s.hasAmount) return 'Enter an amount'
  if (s.noPool) return V4_NO_POOL_MESSAGE
  if (s.quoteFailed) return v4ErrorLabel(s.quoteError) ?? 'Quote unavailable'
  if (s.insufficientBalance) return `Insufficient ${s.inputSymbol} balance`
  return undefined
}

/** V4 price impact as a percentage, floored at 0. Undefined when it is unknown. */
export const v4ImpactPercent = (impact: number | undefined): number | undefined =>
  impact === undefined ? undefined : Math.max(0, impact * 100)

/** Same scale as the V2/V3 warning: 3 from 5 % ("Swap Anyway"), 4 from 15 % (blocked outside expert mode). */
export const v4ImpactSeverity = (impact: number | undefined): 0 | 1 | 2 | 3 | 4 =>
  warningSeveritySlippage(v4ImpactPercent(impact) ?? 0)

/** "-" when unknown — never a made-up number. */
export function formatV4ImpactPercent(impact: number | undefined): string {
  const percent = v4ImpactPercent(impact)
  if (percent === undefined) return '-'
  return percent < 0.01 ? '< 0.01%' : `${percent.toFixed(2)}%`
}

/** Execution price of the quote: "<n> OUT / IN", or inverted. "-" when an amount is zero. */
export function formatV4ExecutionPrice(
  details: Pick<V4RouteDetails, 'inputAmount' | 'outputAmount'>,
  inverted: boolean,
  inputSymbol: string,
  outputSymbol: string,
): string {
  const input = Number(details.inputAmount.toExact())
  const output = Number(details.outputAmount.toExact())
  if (!(input > 0) || !(output > 0)) return '-'
  return inverted
    ? `${Number((input / output).toPrecision(6))} ${inputSymbol} / ${outputSymbol}`
    : `${Number((output / input).toPrecision(6))} ${outputSymbol} / ${inputSymbol}`
}

/** What useBestSwapRoute needs from the V4 source. */
export interface V4RouteSource {
  /** The route (possibly `unavailable`), or null while there is nothing to show. */
  route: UnifiedRoute | null
  isLoading: boolean
  refetch: () => void
  /** Wall-clock ms of the last settled quote; 0 when none. */
  fetchedAt: number
  refreshIntervalMs: number
}

const NO_SOURCE: V4RouteSource = {
  route: null,
  isLoading: false,
  refetch: () => undefined,
  fetchedAt: 0,
  refreshIntervalMs: V4_QUOTE_REFRESH_MS,
}

export function useV4SwapRoute(args: {
  /** isV4(version) for the active chain. Everything is inert when false. */
  enabled: boolean
  /** ETH ⇄ WETH: the page wraps, nothing is quoted. */
  isWrap: boolean
  inputCurrency: Currency | undefined
  outputCurrency: Currency | undefined
  independentField: Field
  typedValue: string
  slippageBps: number
  inputBalance: CurrencyAmount | undefined
}): {
  source: V4RouteSource
  inputError: string | undefined
  /** USD price of 1 input / output token, when the pair has a pool. */
  inputUsd: number | undefined
  outputUsd: number | undefined
} {
  const { enabled, isWrap, inputCurrency, outputCurrency, independentField, typedValue, slippageBps, inputBalance } = args
  const { chainId: activeChainId } = useActiveWeb3React()
  const chainId = enabled ? activeChainId : undefined
  const deployment = getV4Deployment(chainId)
  const { search } = useLocation()
  const poolRef = useMemo(() => parseV4PoolRef(search), [search])

  const exactIn = independentField === Field.INPUT
  const nativeSide = !isWrap && (inputCurrency === ETHER || outputCurrency === ETHER)
  const tokenIn = inputCurrency instanceof Token ? inputCurrency : undefined
  const tokenOut = outputCurrency instanceof Token ? outputCurrency : undefined

  const poolsQuery = useV4Pools(chainId)
  const pool = useMemo(
    () => selectV4SwapPool(poolsQuery.data, poolRef, chainId, tokenIn?.address, tokenOut?.address),
    [poolsQuery.data, poolRef, chainId, tokenIn, tokenOut],
  )
  const quotable = !!deployment && !isWrap && !nativeSide && !!tokenIn && !!tokenOut

  const independentCurrency = exactIn ? inputCurrency : outputCurrency
  const parsedAmount = useMemo(() => tryParseAmount(typedValue, independentCurrency), [typedValue, independentCurrency])
  const typedRaw = parsedAmount ? BigInt(parsedAmount.raw.toString()) : undefined
  const debouncedRaw = useDebounce(typedRaw, 300)
  const settled = debouncedRaw === typedRaw
  const quoteQuery = useV4Quote({
    chainId,
    pool: quotable ? pool : undefined,
    tokenIn: tokenIn?.address as Address | undefined,
    amount: debouncedRaw,
    exactIn,
  })
  const wantsQuote = quotable && typedRaw !== undefined
  const quote = wantsQuote && settled ? quoteQuery.data : undefined
  // No pool is a fact only once the list has loaded; a list that failed to load is a failed quote.
  const noPool = wantsQuote && !pool && !!poolsQuery.data
  const quoteFailed =
    wantsQuote && settled && !quote && (pool ? quoteQuery.isError : !poolsQuery.data && poolsQuery.isError)
  const isLoading = wantsQuote && !quote && !quoteFailed && !noPool

  const usd = useV4UsdPrices(chainId, pool)
  const usdOf = (token: Token | undefined) =>
    pool && token ? (token.address.toLowerCase() === pool.base.toLowerCase() ? usd.baseUsd : usd.quoteUsd) : undefined
  const referencePrice = usd.baseUsd && usd.quoteUsd ? usd.baseUsd / usd.quoteUsd : undefined

  const quoteError = pool ? quoteQuery.error : undefined
  const route = useMemo<UnifiedRoute | null>(() => {
    if (!deployment || !tokenIn || !tokenOut) return null
    if (quote && pool) {
      return buildV4Route({ pool, quote, exactIn, tokenIn, tokenOut, slippageBps, router: deployment.router, referencePrice })
    }
    if (noPool) return unavailableV4Route('No pool')
    if (quoteFailed) return unavailableV4Route(v4ErrorLabel(quoteError) ?? 'Quote unavailable')
    return null
  }, [deployment, tokenIn, tokenOut, quote, pool, exactIn, slippageBps, referencePrice, noPool, quoteFailed, quoteError])

  // Exact in: the typed amount is what leaves the wallet, known before any quote.
  const maxSpendRaw = exactIn ? typedRaw : route?.v4 ? BigInt(route.v4.maxSpend.raw.toString()) : undefined
  const insufficientBalance =
    !!inputBalance && maxSpendRaw !== undefined && BigInt(inputBalance.raw.toString()) < maxSpendRaw

  const inputError = !enabled || isWrap
    ? undefined
    : v4SwapInputError({
        hasCurrencies: !!inputCurrency && !!outputCurrency,
        nativeSide,
        hasAmount: typedRaw !== undefined,
        noPool,
        quoteFailed,
        quoteError,
        insufficientBalance,
        inputSymbol: getTokenSymbol(inputCurrency, activeChainId) ?? '',
      })

  const { refetch, dataUpdatedAt, errorUpdatedAt } = quoteQuery
  const fetchedAt = route ? Math.max(dataUpdatedAt, errorUpdatedAt) : 0
  const source = useMemo<V4RouteSource>(
    () =>
      enabled
        ? { route, isLoading, refetch: () => void refetch(), fetchedAt, refreshIntervalMs: V4_QUOTE_REFRESH_MS }
        : NO_SOURCE,
    [enabled, route, isLoading, refetch, fetchedAt],
  )

  return { source, inputError, inputUsd: usdOf(tokenIn), outputUsd: usdOf(tokenOut) }
}

/**
 * Sends the swap of a `brownfi-v4` route. Same `{ callback, error }` shape as
 * useSwapCallback / useAggregatorSwapCallback. The bound is the one the user saw
 * (quote ± slippage); the Pyth update is refetched for the transaction itself, so
 * if the price ran away the Router reverts Slippage — and useV4SendTransaction
 * reports that reason from its preflight, before the wallet opens.
 */
export function useV4SwapCallback(
  route: UnifiedRoute | null | undefined,
  /** Unix seconds, from the user's deadline setting. */
  deadline: { toString(): string } | undefined,
  recipient: string | null | undefined,
): { callback: null | (() => Promise<string>); error: string | null } {
  const { chainId } = useActiveWeb3React()
  const queryClient = useQueryClient()
  const sendTransaction = useV4SendTransaction()
  const details = route?.v4
  const deadlineSeconds = deadline?.toString()

  const callback = useCallback(async (): Promise<string> => {
    const deployment = getV4Deployment(chainId)
    if (!deployment || !details || !recipient) throw new Error('Swap is not ready. Please try again.')
    const { pool, quote, exactIn, slippageBps, inputAmount, outputAmount } = details
    await queryClient.invalidateQueries({ queryKey: ['v4', 'pythUpdate', chainId, pool.oracleId] })
    const update = await fetchV4PythUpdateCached(queryClient, deployment, pool.oracleId)
    const tx = buildV4SwapTx(deployment, {
      poolId: pool.id,
      zeroForOne: quote.zeroForOne,
      exactIn,
      amountIn: quote.amountIn,
      amountOut: quote.amountOut,
      slippageBps,
      recipient: recipient as Address,
      // The user's setting when the block time is known, else 20 minutes.
      deadline: deadlineSeconds ? BigInt(deadlineSeconds) : BigInt(Math.floor(Date.now() / 1000) + 20 * 60),
      update,
    })
    const symbol = (amount: TokenAmount) => getTokenSymbol(amount.token, chainId) ?? ''
    return sendTransaction(
      tx,
      `Swap ${inputAmount.toSignificant(6)} ${symbol(inputAmount)} for ${outputAmount.toSignificant(6)} ${symbol(outputAmount)} on V4`,
    )
  }, [chainId, details, recipient, deadlineSeconds, queryClient, sendTransaction])

  if (!details) return { callback: null, error: null }
  if (!recipient) return { callback: null, error: 'Invalid recipient' }
  return { callback, error: null }
}
