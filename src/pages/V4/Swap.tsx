import { useCallback, useEffect, useMemo, useState } from 'react'
import { Currency, CurrencyAmount, ETHER, Token, TokenAmount } from '@brownfi/sdk'
import { useQueryClient } from '@tanstack/react-query'
import { Repeat } from 'react-feather'
import { formatEther, type Address } from 'viem'
import { ButtonConfirmed, ButtonError, ButtonPrimary } from 'components/Button'
import Column, { AutoColumn } from 'components/Column'
import ConnectWallet from 'components/ConnectWallet'
import { CurrencyInputPanel } from 'components/CurrencyInputPanel'
import GeoBlockedSwap from 'components/GeoBlockedSwap'
import { ProgressCircles } from 'components/ProgressSteps'
import { AutoRow, RowBetween } from 'components/Row'
import SwapHeader from 'components/swap/SwapHeader'
import { ArrowWrapper, BottomGrouping, StyledBalanceMaxMini, Wrapper } from 'components/swap/styleds'
import {
  ConfirmationModalContent,
  TransactionConfirmationModal,
  TransactionErrorContent,
} from 'components/TransactionConfirmationModal'
import { useActiveWeb3React } from 'hooks'
import { useCurrency } from 'hooks/Tokens'
import { ApprovalState, useApproveCallback } from 'hooks/useApproveCallback'
import useDebounce from 'hooks/useDebounce'
import useTransactionDeadline from 'hooks/useTransactionDeadline'
import {
  fetchV4PythUpdateCached,
  useV4PoolForTokens,
  useV4Quote,
  useV4SendTransaction,
  useV4UsdPrices,
} from 'hooks/useV4'
import { useVietnamSwapRestriction } from 'hooks/useVietnamSwapRestriction'
import useWrapCallback, { WrapType } from 'hooks/useWrapCallback'
import {
  buildV4SwapTx,
  getV4Deployment,
  v4ErrorLabel,
  v4PriceImpact,
  v4RateToPercent,
  v4SwapLimit,
} from 'lib/sdk/v4'
import { AppBody } from 'pages/AppBody'
import { Dots } from 'pages/Pool/styleds'
import { Field } from 'state/swap/actions'
import { tryParseAmount, useDefaultsFromURLSearch, useSwapActionHandlers, useSwapState } from 'state/swap/hooks'
import { useIsExpertMode, useUserSlippageTolerance } from 'state/user/hooks'
import { useCurrencyBalances } from 'state/wallet/hooks'
import { getTokenSymbol } from 'utils'
import { decodeContractError } from 'utils/decodeContractError'
import { maxAmountSpend } from 'utils/maxAmountSpend'
import { isUserRejection } from 'utils/zapErrors'
import { wrappedCurrency } from 'utils/wrappedCurrency'
import switchIcon from 'assets/svg/switch.svg'
import { deadlineOf, toInputValue } from './helpers'
import { DetailRow, V4Notice } from './shared'

/**
 * Swap on a V4 chain (OP Mainnet). Same screen as the V2/V3 swap — same panels,
 * buttons, settings and swap state — but priced and executed through the V4
 * Router: one pool per pair, the quote simulated after a fresh Pyth update, and
 * the transaction carrying that update with the exact oracle fee as value.
 *
 * Native ETH: V4 pools hold WETH and the Router takes ERC-20 only. ETH ⇄ WETH
 * still wraps/unwraps here exactly like on other chains; to trade ETH against
 * another token the user wraps first (the screen offers the switch to WETH).
 */
function V4SwapForm() {
  useDefaultsFromURLSearch()
  const { account, chainId } = useActiveWeb3React()
  const deployment = getV4Deployment(chainId)
  const queryClient = useQueryClient()
  const isExpertMode = useIsExpertMode()
  const [allowedSlippage] = useUserSlippageTolerance()
  const deadline = useTransactionDeadline()
  const sendTransaction = useV4SendTransaction()

  const {
    independentField,
    typedValue,
    [Field.INPUT]: { currencyId: inputCurrencyId },
    [Field.OUTPUT]: { currencyId: outputCurrencyId },
  } = useSwapState()
  const { onSwitchTokens, onCurrencySelection, onUserInput } = useSwapActionHandlers()
  const inputCurrency = useCurrency(inputCurrencyId) ?? undefined
  const outputCurrency = useCurrency(outputCurrencyId) ?? undefined
  const exactIn = independentField === Field.INPUT

  // ---- ETH ⇄ WETH is a wrap, like everywhere else in the app
  const { wrapType, execute: onWrap, inputError: wrapInputError } = useWrapCallback(inputCurrency, outputCurrency, typedValue)
  const showWrap = wrapType !== WrapType.NOT_APPLICABLE
  const [wrapping, setWrapping] = useState(false)
  // ETH against anything else cannot go through the V4 Router.
  const nativeSide = !showWrap && (inputCurrency === ETHER || outputCurrency === ETHER)
  const tokenIn = inputCurrency instanceof Token ? inputCurrency : undefined
  const tokenOut = outputCurrency instanceof Token ? outputCurrency : undefined

  // ---- pool + quote
  const { pool, isLoading: poolsLoading } = useV4PoolForTokens(chainId, tokenIn?.address, tokenOut?.address)
  const independentCurrency = exactIn ? inputCurrency : outputCurrency
  const parsedAmount = useMemo(() => tryParseAmount(typedValue, independentCurrency), [typedValue, independentCurrency])
  const typedRaw = parsedAmount ? BigInt(parsedAmount.raw.toString()) : undefined
  const debouncedRaw = useDebounce(typedRaw, 300)
  const quoteQuery = useV4Quote({
    chainId,
    pool: showWrap || nativeSide ? undefined : pool,
    tokenIn: tokenIn?.address as Address | undefined,
    amount: debouncedRaw,
    exactIn,
  })
  const quote = quoteQuery.data && typedRaw !== undefined && debouncedRaw === typedRaw ? quoteQuery.data : undefined
  const quoting = !!pool && typedRaw !== undefined && !quote && !quoteQuery.isError
  const usd = useV4UsdPrices(chainId, pool)

  const amountIn = quote?.amountIn
  const amountOut = quote?.amountOut
  const limit = quote ? v4SwapLimit({ exactIn, amountIn: quote.amountIn, amountOut: quote.amountOut, slippageBps: allowedSlippage }) : undefined
  const priceImpact =
    quote && pool
      ? v4PriceImpact({
          baseIn: quote.baseIn,
          amountIn: quote.amountIn,
          amountOut: quote.amountOut,
          baseDecimals: pool.baseDecimals,
          quoteDecimals: pool.quoteDecimals,
          referencePrice: usd.baseUsd && usd.quoteUsd ? usd.baseUsd / usd.quoteUsd : undefined,
        })
      : undefined

  const formattedAmounts = showWrap
    ? { [Field.INPUT]: typedValue, [Field.OUTPUT]: typedValue }
    : {
        [Field.INPUT]: exactIn ? typedValue : toInputValue(amountIn, tokenIn),
        [Field.OUTPUT]: exactIn ? toInputValue(amountOut, tokenOut) : typedValue,
      }

  // ---- balances + approval (the Router pulls the input token)
  const [inputBalance] = useCurrencyBalances(account ?? undefined, [inputCurrency, outputCurrency])
  const maxAmountInput: CurrencyAmount | undefined = maxAmountSpend(inputBalance)
  const maxSpend = quote ? (exactIn ? quote.amountIn : limit!) : undefined
  const amountToApprove = useMemo(
    () => (tokenIn && maxSpend !== undefined ? new TokenAmount(tokenIn, maxSpend.toString()) : undefined),
    [tokenIn, maxSpend],
  )
  const [approval, approveCallback] = useApproveCallback(amountToApprove, deployment?.router)
  const [approvalSubmitted, setApprovalSubmitted] = useState(false)
  useEffect(() => {
    // Remember that an approval went out in this session, to keep the two-step buttons visible.
    if (approval === ApprovalState.PENDING) setApprovalSubmitted(true)
  }, [approval])

  const inputSymbol = getTokenSymbol(inputCurrency, chainId) ?? ''
  const outputSymbol = getTokenSymbol(outputCurrency, chainId) ?? ''
  const insufficientBalance =
    !!inputBalance && maxSpend !== undefined && BigInt(inputBalance.raw.toString()) < (exactIn ? quote!.amountIn : maxSpend)

  // What stands between the user and a swap, in the order they have to fix it.
  const inputError: string | undefined = !inputCurrency || !outputCurrency
    ? 'Select a token'
    : nativeSide
    ? 'Wrap ETH to WETH to swap on V4'
    : !parsedAmount
    ? 'Enter an amount'
    : !pool && !poolsLoading
    ? 'No V4 pool for this pair'
    : quoteQuery.isError && !quote
    ? v4ErrorLabel(quoteQuery.error) ?? 'Quote unavailable'
    : insufficientBalance
    ? `Insufficient ${inputSymbol} balance`
    : undefined

  // ---- confirm + send
  const [{ showConfirm, attemptingTxn, errorMessage, txHash }, setTxState] = useState<{
    showConfirm: boolean
    attemptingTxn: boolean
    errorMessage: string | undefined
    txHash: string | undefined
  }>({ showConfirm: false, attemptingTxn: false, errorMessage: undefined, txHash: undefined })

  const handleSwap = useCallback(async () => {
    if (!deployment || !pool || !quote || !account) return
    setTxState({ showConfirm: true, attemptingTxn: true, errorMessage: undefined, txHash: undefined })
    try {
      // Newest prices for the transaction itself. The bound stays the one the user
      // saw (quote ± slippage); if the price ran away, the Router reverts Slippage.
      await queryClient.invalidateQueries({ queryKey: ['v4', 'pythUpdate', chainId, pool.oracleId] })
      const update = await fetchV4PythUpdateCached(queryClient, deployment, pool.oracleId)
      const tx = buildV4SwapTx(deployment, {
        poolId: pool.id,
        zeroForOne: quote.zeroForOne,
        exactIn,
        amountIn: quote.amountIn,
        amountOut: quote.amountOut,
        slippageBps: allowedSlippage,
        recipient: account as Address,
        deadline: deadlineOf(deadline),
        update,
      })
      const hash = await sendTransaction(
        tx,
        `Swap ${toInputValue(quote.amountIn, tokenIn)} ${inputSymbol} for ${toInputValue(quote.amountOut, tokenOut)} ${outputSymbol} on V4`,
      )
      setTxState({ showConfirm: true, attemptingTxn: false, errorMessage: undefined, txHash: hash })
    } catch (error) {
      if (isUserRejection(error)) {
        setTxState({ showConfirm: false, attemptingTxn: false, errorMessage: undefined, txHash: undefined })
        return
      }
      console.error('V4 swap failed', error)
      setTxState({
        showConfirm: true,
        attemptingTxn: false,
        errorMessage: decodeContractError(error, 'Swap failed. Please try again.') ?? 'Swap failed. Please try again.',
        txHash: undefined,
      })
    }
  }, [deployment, pool, quote, account, queryClient, chainId, exactIn, allowedSlippage, deadline, sendTransaction, tokenIn, tokenOut, inputSymbol, outputSymbol])

  const handleDismiss = useCallback(() => {
    setTxState((s) => ({ ...s, showConfirm: false, errorMessage: undefined }))
    if (txHash) onUserInput(Field.INPUT, '')
  }, [txHash, onUserInput])

  const handleWrap = async () => {
    setWrapping(true)
    try {
      await onWrap?.()
    } catch (error) {
      console.error('Wrap/unwrap failed', error)
    } finally {
      setWrapping(false)
    }
  }

  const handleInputSelect = useCallback(
    (currency: Currency) => {
      setApprovalSubmitted(false)
      onCurrencySelection(Field.INPUT, currency)
    },
    [onCurrencySelection],
  )
  const handleOutputSelect = useCallback((currency: Currency) => onCurrencySelection(Field.OUTPUT, currency), [onCurrencySelection])

  const [showInverted, setShowInverted] = useState(false)
  const priceText = useMemo(() => {
    if (!quote || !tokenIn || !tokenOut) return undefined
    const inNum = Number(quote.amountIn) / 10 ** tokenIn.decimals
    const outNum = Number(quote.amountOut) / 10 ** tokenOut.decimals
    if (!(inNum > 0) || !(outNum > 0)) return undefined
    return showInverted
      ? `${Number((inNum / outNum).toPrecision(6))} ${inputSymbol} per ${outputSymbol}`
      : `${Number((outNum / inNum).toPrecision(6))} ${outputSymbol} per ${inputSymbol}`
  }, [quote, tokenIn, tokenOut, showInverted, inputSymbol, outputSymbol])

  const impactPercent = priceImpact === undefined ? undefined : Math.max(0, priceImpact * 100)
  const impactTooHigh = impactPercent !== undefined && impactPercent > 15 && !isExpertMode
  const showApproveFlow =
    !inputError &&
    !!quote &&
    (approval === ApprovalState.NOT_APPROVED ||
      approval === ApprovalState.PENDING ||
      (approvalSubmitted && approval === ApprovalState.APPROVED))
  const swapDisabled = !!inputError || !quote || impactTooHigh

  const details = quote && tokenIn && tokenOut && (
    <AutoColumn gap="8px" style={{ width: '100%' }} data-testid="v4-swap-details">
      <DetailRow label={exactIn ? 'Minimum received' : 'Maximum sold'}>
        {toInputValue(limit, exactIn ? tokenOut : tokenIn)} {exactIn ? outputSymbol : inputSymbol}
      </DetailRow>
      <DetailRow label="Price impact (incl. fee)">
        {impactPercent === undefined ? '-' : impactPercent < 0.01 ? '< 0.01%' : `${impactPercent.toFixed(2)}%`}
      </DetailRow>
      {pool && <DetailRow label="Pool fee">{v4RateToPercent(pool.params.fee)}%</DetailRow>}
      <DetailRow label="Oracle update fee">{quote.update.fee === 0n ? 'Free' : `${formatEther(quote.update.fee)} ETH`}</DetailRow>
      <DetailRow label="Route">BrownFi V4</DetailRow>
    </AutoColumn>
  )

  const openConfirm = () => {
    if (isExpertMode) void handleSwap()
    else setTxState({ showConfirm: true, attemptingTxn: false, errorMessage: undefined, txHash: undefined })
  }

  return (
    <AppBody>
      <SwapHeader />
      <Wrapper id="swap-page" data-testid="v4-swap">
        <TransactionConfirmationModal
          isOpen={showConfirm}
          onDismiss={handleDismiss}
          attemptingTxn={attemptingTxn}
          hash={txHash}
          pendingText={`Swapping ${toInputValue(amountIn, tokenIn)} ${inputSymbol} for ${toInputValue(amountOut, tokenOut)} ${outputSymbol}`}
          content={() =>
            errorMessage ? (
              <TransactionErrorContent message={errorMessage} onDismiss={handleDismiss} headerTitle="Swap" failedTitle="Swap failed" />
            ) : (
              <ConfirmationModalContent
                title="Confirm Swap"
                onDismiss={handleDismiss}
                topContent={() => (
                  <AutoColumn gap="12px" style={{ marginTop: 12 }}>
                    <RowBetween>
                      <span style={{ fontSize: 24, fontWeight: 500, color: 'white' }}>{toInputValue(amountIn, tokenIn)}</span>
                      <span style={{ fontSize: 24, fontWeight: 500, color: 'white' }}>{inputSymbol}</span>
                    </RowBetween>
                    <RowBetween>
                      <span style={{ fontSize: 24, fontWeight: 500, color: 'white' }}>{toInputValue(amountOut, tokenOut)}</span>
                      <span style={{ fontSize: 24, fontWeight: 500, color: 'white' }}>{outputSymbol}</span>
                    </RowBetween>
                  </AutoColumn>
                )}
                bottomContent={() => (
                  <AutoColumn gap="16px">
                    {details}
                    <ButtonPrimary onClick={handleSwap} id="confirm-swap-or-send">
                      Confirm Swap
                    </ButtonPrimary>
                  </AutoColumn>
                )}
              />
            )
          }
        />

        <AutoColumn gap="8px">
          <CurrencyInputPanel
            label="You Pay"
            value={formattedAmounts[Field.INPUT]}
            showMaxButton={!!maxAmountInput && formattedAmounts[Field.INPUT] !== maxAmountInput.toExact()}
            currency={inputCurrency}
            onUserInput={(value) => onUserInput(Field.INPUT, value)}
            onMax={() => maxAmountInput && onUserInput(Field.INPUT, maxAmountInput.toExact())}
            onCurrencySelect={handleInputSelect}
            otherCurrency={outputCurrency}
            id="swap-currency-input"
            showCommonBases
            balanceUsdPrice={pool && tokenIn ? (tokenIn.address === pool.base ? usd.baseUsd : usd.quoteUsd) : undefined}
            loading={!exactIn && quoting}
          />
          <AutoColumn justify="space-between" className="relative">
            <AutoRow justify="center" style={{ padding: '0 1rem' }} className="absolute z-[9] top-[-20px]">
              <ArrowWrapper clickable>
                <a
                  role="button"
                  aria-label="Switch input and output tokens"
                  onClick={() => {
                    setApprovalSubmitted(false)
                    onSwitchTokens()
                  }}
                >
                  <img src={switchIcon} className="w-[20px]" alt="switch" />
                </a>
              </ArrowWrapper>
            </AutoRow>
          </AutoColumn>
          <CurrencyInputPanel
            label="Your Receive"
            value={formattedAmounts[Field.OUTPUT]}
            showMaxButton={false}
            currency={outputCurrency}
            onUserInput={(value) => onUserInput(Field.OUTPUT, value)}
            onCurrencySelect={handleOutputSelect}
            otherCurrency={inputCurrency}
            id="swap-currency-output"
            showCommonBases
            balanceUsdPrice={pool && tokenOut ? (tokenOut.address === pool.base ? usd.baseUsd : usd.quoteUsd) : undefined}
            loading={exactIn && quoting}
          />

          {nativeSide && (
            <V4Notice testId="v4-wrap-hint">
              BrownFi V4 pools trade WETH, not native ETH. Wrap your ETH first (choose ETH → WETH here), then swap WETH.{' '}
              <a
                role="button"
                className="underline cursor-pointer"
                onClick={() => {
                  const weth = wrappedCurrency(ETHER, chainId)
                  if (weth) onCurrencySelection(inputCurrency === ETHER ? Field.INPUT : Field.OUTPUT, weth)
                }}
              >
                Use WETH instead
              </a>
            </V4Notice>
          )}

          <AutoColumn gap="8px" style={{ padding: '4px 0px' }}>
            {priceText && !showWrap ? (
              <DetailRow label="Price">
                <span style={{ display: 'inline-flex', alignItems: 'center' }}>
                  {priceText}
                  <StyledBalanceMaxMini onClick={() => setShowInverted(!showInverted)}>
                    <Repeat size={14} />
                  </StyledBalanceMaxMini>
                </span>
              </DetailRow>
            ) : (
              <div className="h-[22px]" />
            )}
            <DetailRow label="Slippage Tolerance">{allowedSlippage / 100}%</DetailRow>
            {!showWrap && details}
          </AutoColumn>
        </AutoColumn>

        <BottomGrouping>
          {!account ? (
            <ConnectWallet />
          ) : showWrap ? (
            <ButtonPrimary disabled={Boolean(wrapInputError) || wrapping} onClick={handleWrap}>
              {wrapInputError ?? (wrapping ? <Dots>Confirm in wallet</Dots> : wrapType === WrapType.WRAP ? 'Wrap' : 'Unwrap')}
            </ButtonPrimary>
          ) : !inputError && (quoting || (poolsLoading && !pool)) ? (
            <ButtonError disabled>
              <Dots>Finding best price</Dots>
            </ButtonError>
          ) : showApproveFlow ? (
            <RowBetween>
              <ButtonConfirmed
                onClick={approveCallback}
                disabled={approval !== ApprovalState.NOT_APPROVED || approvalSubmitted}
                width="48%"
                altDisabledStyle={approval === ApprovalState.PENDING}
                confirmed={approval === ApprovalState.APPROVED}
              >
                {approval === ApprovalState.PENDING ? (
                  <Dots>Approving</Dots>
                ) : approvalSubmitted && approval === ApprovalState.APPROVED ? (
                  'Approved'
                ) : (
                  'Approve ' + inputSymbol
                )}
              </ButtonConfirmed>
              <ButtonError onClick={openConfirm} width="48%" id="swap-button" disabled={swapDisabled || approval !== ApprovalState.APPROVED}>
                {impactTooHigh ? 'Price Impact High' : 'Swap'}
              </ButtonError>
            </RowBetween>
          ) : (
            <ButtonError
              onClick={openConfirm}
              id="swap-button"
              disabled={swapDisabled || approval !== ApprovalState.APPROVED}
              error={!inputError && impactPercent !== undefined && impactPercent > 5}
            >
              {inputError ?? (impactTooHigh ? 'Price Impact Too High' : approval === ApprovalState.UNKNOWN ? <Dots>Loading</Dots> : 'Swap')}
            </ButtonError>
          )}
          {showApproveFlow && (
            <Column style={{ marginTop: '1rem' }}>
              <ProgressCircles steps={[approval === ApprovalState.APPROVED]} />
            </Column>
          )}
        </BottomGrouping>
      </Wrapper>
    </AppBody>
  )
}

export default function V4Swap() {
  const { loading, restricted } = useVietnamSwapRestriction()
  if (loading) return null
  if (restricted) return <GeoBlockedSwap />
  return <V4SwapForm />
}
