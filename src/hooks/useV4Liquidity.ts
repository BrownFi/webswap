/**
 * The V4 seam of the Add / Remove Liquidity pages.
 *
 * `useV4MintInfo` and `useV4BurnInfo` return what `useDerivedMintInfo` /
 * `useDerivedBurnInfo` return on V2/V3 — same fields, same types — computed from
 * the V4 read layer (hooks/useV4) instead of a pair contract, plus a small `v4`
 * bundle with what only V4 has (the pool, the deposit gate, the send functions).
 * The pages stay the V2/V3 pages and swap one data source for the other.
 *
 * Both hooks return undefined and read nothing when `active` is false.
 */
import { useCallback, useEffect, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useLocation, useNavigate } from 'react-router-dom'
import type { Address } from 'viem'
import { Currency, CurrencyAmount, Pair, Percent, Price, Token, TokenAmount, WETH } from '@brownfi/sdk'
import { PairState } from 'data/Reserves'
import { useActiveWeb3React } from 'hooks'
import { useToken } from 'hooks/Tokens'
import useDebounce from 'hooks/useDebounce'
import useTransactionDeadline from 'hooks/useTransactionDeadline'
import {
  fetchV4PythUpdateCached,
  useV4AddPreview,
  useV4DepositAccess,
  useV4Pools,
  useV4Position,
  useV4SendTransaction,
  useV4UsdPrices,
} from 'hooks/useV4'
import {
  V4_DEPOSIT_MODE,
  buildV4AddLiquidityTx,
  buildV4RemoveLiquidityTx,
  getV4Deployment,
  type V4Pool,
} from 'lib/sdk/v4'
import { deadlineOf } from 'pages/V4/helpers'
import { Field as BurnField } from 'state/burn/actions'
import { useBurnState } from 'state/burn/hooks'
import { Field as MintField } from 'state/mint/actions'
import { useMintState } from 'state/mint/hooks'
import { tryParseAmount } from 'state/swap/hooks'
import { useUserSlippageTolerance } from 'state/user/hooks'
import { useCurrencyBalances } from 'state/wallet/hooks'
import { getTokenSymbol } from 'utils'
import {
  resolveV4Pool,
  v4AddMaxima,
  v4AmountsBySide,
  v4BurnAmounts,
  v4DisplayPair,
  v4KeepSearch,
  v4LiquidityPath,
  v4LpToken,
  v4PoolSides,
  v4PriceText,
  v4SelectTokenPath,
  v4SupplyState,
} from 'utils/v4Liquidity'
import { parseV4PoolRef } from 'utils/v4Links'
import { wrappedCurrency } from 'utils/wrappedCurrency'

const rawOf = (amount: CurrencyAmount | undefined) => (amount ? BigInt(amount.raw.toString()) : undefined)
const tokenAmount = (token: Token | undefined, raw: bigint | undefined) =>
  token && raw !== undefined ? new TokenAmount(token, raw.toString()) : undefined

/**
 * The pool the URL names (`?chain=&pool=`, else the pair in the path) and its two
 * tokens in the page's A / B order. `ETH` in the path is WETH: V4 pools hold the
 * ERC-20 and the Router takes no native ETH.
 *
 * A pool found from the pair alone is written back into the URL, so a reload or a
 * new tab lands on the same pool even if another pool of the pair grows deeper.
 */
function useV4UrlPool(active: boolean, kind: 'add' | 'remove', currencyA?: Currency, currencyB?: Currency) {
  const { chainId } = useActiveWeb3React()
  const { search } = useLocation()
  const navigate = useNavigate()
  const { data: pools, isLoading } = useV4Pools(active ? chainId : undefined)

  const ref = useMemo(() => parseV4PoolRef(search), [search])
  const pathA = wrappedCurrency(currencyA, chainId)
  const pathB = wrappedCurrency(currencyB, chainId)
  const pool = useMemo(
    () => (active ? resolveV4Pool(pools, { chainId, ref, tokenA: pathA?.address, tokenB: pathB?.address }) : undefined),
    [active, pools, chainId, ref, pathA?.address, pathB?.address],
  )
  const sides = useMemo(() => (pool ? v4PoolSides(pool, pathA?.address, pathB?.address) : undefined), [
    pool,
    pathA?.address,
    pathB?.address,
  ])
  const poolTokenA = useToken(sides?.a) ?? undefined
  const poolTokenB = useToken(sides?.b) ?? undefined
  const tokenA = pool ? poolTokenA : pathA
  const tokenB = pool ? poolTokenB : pathB

  const canonical =
    pool && sides && !ref.poolId ? v4KeepSearch(v4LiquidityPath(kind, chainId, pool, sides.a, sides.b), search) : undefined
  useEffect(() => {
    if (canonical) navigate(canonical, { replace: true })
  }, [canonical, navigate])

  return { chainId, pool, poolsLoading: isLoading, tokenA, tokenB, search }
}

const useV4DisplayPair = (pool: V4Pool | undefined, tokenA: Token | undefined, tokenB: Token | undefined) =>
  useMemo(() => (pool && tokenA && tokenB ? v4DisplayPair(pool, tokenA, tokenB) : null), [pool, tokenA, tokenB])

export interface V4MintInfo {
  dependentField: MintField
  currencies: { [field in MintField]?: Currency }
  pair?: Pair | null
  pairState: PairState
  currencyBalances: { [field in MintField]?: CurrencyAmount }
  parsedAmounts: { [field in MintField]?: CurrencyAmount }
  price?: Price
  noLiquidity?: boolean
  requiresPoolCreation?: boolean
  liquidityMinted?: TokenAmount
  poolTokenPercentage?: Percent
  error?: string
  v4: {
    /** Spender of both approvals. */
    router: Address | undefined
    isPrivate: boolean
    /** Why this wallet cannot deposit into a private pool, in full. */
    notice?: string
    /** Waiting for the pool, the access check or the preview: Supply is disabled without an error. */
    pending: boolean
    /** The wallet holds LP tokens of this pool. */
    hasPosition: boolean
    /** Where the page goes when a token is picked in panel A or B. */
    selectPath: (field: MintField, currency: Currency) => string | undefined
    /** Router.addLiquidity with freshly fetched Pyth prices. Resolves with the transaction hash. */
    supply: () => Promise<string>
  }
}

/** `useDerivedMintInfo` for a V4 chain: the user types one side, the Lens returns the other at the oracle price. */
export function useV4MintInfo(active: boolean, currencyA?: Currency, currencyB?: Currency): V4MintInfo | undefined {
  const { account } = useActiveWeb3React()
  const { chainId, pool, poolsLoading, tokenA, tokenB, search } = useV4UrlPool(active, 'add', currencyA, currencyB)
  const deployment = getV4Deployment(active ? chainId : undefined)
  const queryClient = useQueryClient()
  const sendTransaction = useV4SendTransaction()
  const [allowedSlippage] = useUserSlippageTolerance()
  const deadline = useTransactionDeadline()

  const { independentField, typedValue } = useMintState()
  const dependentField = independentField === MintField.CURRENCY_A ? MintField.CURRENCY_B : MintField.CURRENCY_A
  const currencies = useMemo(() => ({ [MintField.CURRENCY_A]: tokenA, [MintField.CURRENCY_B]: tokenB }), [tokenA, tokenB])

  const balances = useCurrencyBalances(active ? account ?? undefined : undefined, [tokenA, tokenB])
  const currencyBalances = { [MintField.CURRENCY_A]: balances[0], [MintField.CURRENCY_B]: balances[1] }

  // ---- amounts: typed side → Lens preview (debounced) → both sides
  const independentAmount = tryParseAmount(typedValue, currencies[independentField])
  const typedRaw = rawOf(independentAmount)
  const debouncedRaw = useDebounce(typedRaw, 300)
  const maxima = pool ? v4AddMaxima(pool, currencies[independentField]?.address, debouncedRaw) : undefined
  const previewQuery = useV4AddPreview({ chainId, pool, maxBase: maxima?.maxBase, maxQuote: maxima?.maxQuote })
  const preview = previewQuery.data && maxima && typedRaw === debouncedRaw ? previewQuery.data : undefined

  const bySide =
    pool && preview && preview.baseIn > 0n && preview.quoteIn > 0n
      ? v4AmountsBySide(pool, tokenA?.address, { base: preview.baseIn, quote: preview.quoteIn })
      : undefined
  const amountA = tokenAmount(tokenA, bySide?.a)
  const amountB = tokenAmount(tokenB, bySide?.b)
  const parsedAmounts: { [field in MintField]?: CurrencyAmount } = {
    [MintField.CURRENCY_A]: amountA ?? (independentField === MintField.CURRENCY_A ? independentAmount : undefined),
    [MintField.CURRENCY_B]: amountB ?? (independentField === MintField.CURRENCY_B ? independentAmount : undefined),
  }
  const price = useMemo(
    () => (amountA && amountB ? new Price(amountA.currency, amountB.currency, amountA.raw, amountB.raw) : undefined),
    [amountA, amountB],
  )
  const liquidityMinted = useMemo(
    () => (pool && preview ? tokenAmount(v4LpToken(chainId, pool), preview.shares) : undefined),
    [chainId, pool, preview],
  )
  const poolTokenPercentage = useMemo(
    () =>
      pool && preview && pool.lpSupply + preview.shares > 0n
        ? new Percent(preview.shares.toString(), (pool.lpSupply + preview.shares).toString())
        : undefined,
    [pool, preview],
  )

  // ---- access (private pools) and the Supply button
  const { data: access } = useV4DepositAccess(chainId, pool?.id, account)
  const { data: position } = useV4Position(chainId, pool, account)
  const symbolA = getTokenSymbol(tokenA, chainId) ?? ''
  const symbolB = getTokenSymbol(tokenB, chainId) ?? ''
  const aIsBase = !!pool && tokenA?.address.toLowerCase() === pool.base.toLowerCase()
  const supplyState = v4SupplyState({
    account: !!account,
    poolsLoading,
    pool: !!pool,
    access,
    typed: typedRaw !== undefined && typedRaw > 0n,
    preview,
    previewError: previewQuery.isError ? previewQuery.error : undefined,
    balances: { base: rawOf(balances[aIsBase ? 0 : 1]), quote: rawOf(balances[aIsBase ? 1 : 0]) },
    symbols: aIsBase ? { base: symbolA, quote: symbolB } : { base: symbolB, quote: symbolA },
  })

  const supply = useCallback(async () => {
    if (!deployment || !pool || !preview || !account || !bySide) throw new Error('Nothing to supply yet.')
    // The preview's prices may be seconds old: send the newest signed update, and its exact fee as msg.value.
    await queryClient.invalidateQueries({ queryKey: ['v4', 'pythUpdate', chainId, pool.oracleId] })
    const update = await fetchV4PythUpdateCached(queryClient, deployment, pool.oracleId)
    const tx = buildV4AddLiquidityTx(deployment, {
      poolId: pool.id,
      maxBase: preview.baseIn,
      maxQuote: preview.quoteIn,
      expectedShares: preview.shares,
      slippageBps: allowedSlippage,
      recipient: account as Address,
      deadline: deadlineOf(deadline),
      update,
    })
    const text = (token: Token | undefined, raw: bigint) => tokenAmount(token, raw)?.toSignificant(3)
    return sendTransaction(tx, `Add ${text(tokenA, bySide.a)} ${symbolA} and ${text(tokenB, bySide.b)} ${symbolB}`)
  }, [deployment, pool, preview, account, bySide, queryClient, chainId, allowedSlippage, deadline, sendTransaction, tokenA, tokenB, symbolA, symbolB])

  const selectPath = useCallback(
    (field: MintField, currency: Currency) => {
      const picked = wrappedCurrency(currency, chainId)
      if (!picked) return undefined
      const path = v4SelectTokenPath({
        chainId,
        pool,
        field: field === MintField.CURRENCY_A ? 'A' : 'B',
        picked: picked.address,
        a: tokenA?.address,
        b: tokenB?.address,
        fallbackA: WETH[chainId]?.address,
      })
      return v4KeepSearch(path, search)
    },
    [chainId, pool, tokenA, tokenB, search],
  )

  const pair = useV4DisplayPair(pool, tokenA, tokenB)

  if (!active) return undefined
  const pairState = pool
    ? PairState.EXISTS
    : poolsLoading
    ? PairState.LOADING
    : !tokenA || !tokenB || tokenA.equals(tokenB)
    ? PairState.INVALID
    : PairState.NOT_EXISTS
  return {
    dependentField,
    currencies,
    pair,
    pairState,
    currencyBalances,
    parsedAmounts,
    price,
    // V4 pools are registered and seeded by their curator: this screen never creates one.
    noLiquidity: false,
    requiresPoolCreation: false,
    liquidityMinted,
    poolTokenPercentage,
    error: supplyState.error,
    v4: {
      router: deployment?.router,
      isPrivate: supplyState.isPrivate,
      notice: supplyState.notice,
      pending: supplyState.pending,
      hasPosition: !!position && position.shares > 0n,
      selectPath,
      supply,
    },
  }
}

export interface V4BurnInfo {
  pair?: Pair | null
  parsedAmounts: {
    [BurnField.LIQUIDITY_PERCENT]: Percent
    [BurnField.LIQUIDITY]?: TokenAmount
    [BurnField.CURRENCY_A]?: CurrencyAmount
    [BurnField.CURRENCY_B]?: CurrencyAmount
    currencyA: Currency | undefined
    currencyB: Currency | undefined
  }
  error?: string
  v4: {
    pool: V4Pool | undefined
    /** The pool's tokens in the page's A / B order (WETH, never native ETH). */
    tokenA: Token | undefined
    tokenB: Token | undefined
    isPrivate: boolean
    /** The wallet holds LP tokens of this pool. */
    hasPosition: boolean
    /** Oracle price of 1 `token` in the other token, or "-". */
    priceOf: (token: Token | undefined) => string
    /** Core.removeLiquidity for the chosen shares. Resolves with the transaction hash. */
    remove: () => Promise<string>
  }
}

/**
 * `useDerivedBurnInfo` for a V4 chain. A removal is a pro-rata cut of the reserves
 * sent straight to the Core, which burns the shares itself: no price, no Pyth
 * update, no LP-token approval — and no deposit gate, private pool or not.
 */
export function useV4BurnInfo(active: boolean, currencyA?: Currency, currencyB?: Currency): V4BurnInfo | undefined {
  const { account } = useActiveWeb3React()
  const { chainId, pool, poolsLoading, tokenA, tokenB } = useV4UrlPool(active, 'remove', currencyA, currencyB)
  const deployment = getV4Deployment(active ? chainId : undefined)
  const sendTransaction = useV4SendTransaction()
  const [allowedSlippage] = useUserSlippageTolerance()
  const deadline = useTransactionDeadline()
  const { data: position } = useV4Position(chainId, pool, account)
  const { data: access } = useV4DepositAccess(chainId, pool?.id, account)
  const usd = useV4UsdPrices(chainId, pool)

  const { independentField, typedValue } = useBurnState()
  const lpToken = useMemo(() => (pool ? v4LpToken(chainId, pool) : undefined), [chainId, pool])
  const amounts = pool
    ? v4BurnAmounts(
        pool,
        position?.shares,
        independentField === BurnField.LIQUIDITY
          ? { liquidity: rawOf(tryParseAmount(typedValue, lpToken)) }
          : { percent: independentField === BurnField.LIQUIDITY_PERCENT ? typedValue : '0' },
      )
    : undefined
  const shares = amounts?.shares ?? 0n
  const bySide = pool && amounts ? v4AmountsBySide(pool, tokenA?.address, amounts) : undefined
  const symbolA = getTokenSymbol(tokenA, chainId) ?? ''
  const symbolB = getTokenSymbol(tokenB, chainId) ?? ''

  const remove = useCallback(async () => {
    if (!deployment || !pool || !amounts || !bySide || shares === 0n) throw new Error('Nothing to remove yet.')
    const tx = buildV4RemoveLiquidityTx(deployment, {
      poolId: pool.id,
      shares,
      expectedBase: amounts.base,
      expectedQuote: amounts.quote,
      slippageBps: allowedSlippage,
      deadline: deadlineOf(deadline),
    })
    const text = (token: Token | undefined, raw: bigint) => tokenAmount(token, raw)?.toSignificant(6)
    return sendTransaction(tx, `Removed ${text(tokenA, bySide.a)} ${symbolA} and ${text(tokenB, bySide.b)} ${symbolB}`)
  }, [deployment, pool, amounts, bySide, shares, allowedSlippage, deadline, sendTransaction, tokenA, tokenB, symbolA, symbolB])

  const priceOf = useCallback((token: Token | undefined) => (pool ? v4PriceText(pool, usd, token?.address) : '-'), [pool, usd])
  const pair = useV4DisplayPair(pool, tokenA, tokenB)

  if (!active) return undefined
  const error = !account
    ? 'Connect Wallet'
    : !pool
    ? poolsLoading
      ? 'Enter an amount'
      : 'No V4 pool for this pair'
    : position?.shares === 0n
    ? 'No liquidity to remove'
    : shares === 0n
    ? 'Enter an amount'
    : undefined
  return {
    pair,
    parsedAmounts: {
      [BurnField.LIQUIDITY_PERCENT]: amounts
        ? new Percent(amounts.percent.numerator.toString(), amounts.percent.denominator.toString())
        : new Percent('0', '100'),
      [BurnField.LIQUIDITY]: shares > 0n ? tokenAmount(lpToken, shares) : undefined,
      [BurnField.CURRENCY_A]: shares > 0n ? tokenAmount(tokenA, bySide?.a) : undefined,
      [BurnField.CURRENCY_B]: shares > 0n ? tokenAmount(tokenB, bySide?.b) : undefined,
      currencyA: tokenA,
      currencyB: tokenB,
    },
    error,
    v4: {
      pool,
      tokenA,
      tokenB,
      isPrivate: access?.mode === V4_DEPOSIT_MODE.RESTRICTED,
      hasPosition: !!position && position.shares > 0n,
      priceOf,
      remove,
    },
  }
}
