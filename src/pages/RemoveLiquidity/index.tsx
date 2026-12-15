import { Currency, currencyEquals, getPythPrice, getRouterAddress, Percent, removeLiquidity, WETH } from '@brownfi/sdk'
import { isUserRejection, parseZapError } from 'utils/zapErrors'
import { beraFeeOverrides } from 'utils/beraGas'
import { decodeContractError } from 'utils/decodeContractError'
import { isV3ZapSupported } from 'utils/v3Zap'
import { useQuery } from '@tanstack/react-query'
import { useBestZapOutRoute } from 'hooks/useBestZapRoute'
import { getZapAggregatorById } from 'services/aggregators/zapRegistry'
import { ButtonConfirmed, ButtonError, ButtonPrimary } from 'components/Button'
import { RemoveLiqudityCard } from 'components/Card'
import { AutoColumn, ColumnCenter } from 'components/Column'
import ConnectWallet from 'components/ConnectWallet'
import { CurrencyInputPanel } from 'components/CurrencyInputPanel'
import { CurrencyLogo } from 'components/CurrencyLogo'
import { DoubleCurrencyLogo, DoubleCurrencySymbol } from 'components/DoubleLogo'
import { Loader } from 'components/Loader'
import { AddRemoveTabs } from 'components/NavigationTabs'
import NumericInput from 'components/NumericInput'
import { MinimalInfoCard } from 'components/pool/MinimalInfoCard'
import { RowBetween, RowFixed } from 'components/Row'
import { CurrencySearchModal } from 'components/SearchModal/CurrencySearchModal'
import Slider from 'components/Slider'
import { Dots } from 'components/swap/styleds'
import { ConfirmationModalContent, TransactionConfirmationModal, TransactionErrorContent } from 'components/TransactionConfirmationModal'
import { useActiveWeb3React } from 'hooks'
import { useCurrency } from 'hooks/Tokens'
import { ApprovalState, useApproveCallback } from 'hooks/useApproveCallback'
import useDebounce from 'hooks/useDebounce'
import useTransactionDeadline from 'hooks/useTransactionDeadline'
import { useVersion } from 'hooks/useVersion'
import { useV4BurnInfo } from 'hooks/useV4Liquidity'
import { isV4 } from 'lib/sdk/constants/addresses'
import { V4PrivateBadge } from 'pages/AddLiquidity/V4PrivateBadge'
import { SwitchZap } from 'pages/AddLiquidity/Zap/SwitchZap'
import { isZapSupportedOnChain } from 'pages/AddLiquidity/Zap/zapHelpers'
import { ZapRoutePreview } from 'pages/AddLiquidity/Zap/ZapRoutePreview'
import { AppBody } from 'pages/AppBody'
import { MaxButton, Wrapper } from 'pages/Pool/styleds'
import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { isMobile } from 'react-device-detect'
import { ArrowDown, Plus } from 'react-feather'
import { useParams } from 'react-router-dom'
import { Text } from 'components/Rebass'
import { Field } from 'state/burn/actions'
import { useBurnActionHandlers, useBurnState, useDerivedBurnInfo } from 'state/burn/hooks'
import { useTransactionAdder } from 'state/transactions/hooks'
import { useUserSlippageTolerance } from 'state/user/hooks'
import { ThemeContext } from 'styled-components'
import { TYPE } from 'theme'
import { getTokenSymbol } from 'utils'
import { formatNumber } from 'utils/prices'
import { wrappedCurrency } from 'utils/wrappedCurrency'
import { estimateGasWithMargin } from 'utils/estimateGasWithMargin'
import { useQueryClient } from '@tanstack/react-query'
import { KyberZapOutRouteData } from './zapHelpers'
import { V4ClaimFeesCard } from './V4ClaimFeesCard'

export default function RemoveLiquidity() {
  const { currencyIdA, currencyIdB } = useParams<{ currencyIdA: string; currencyIdB: string }>()
  const theme = useContext(ThemeContext)
  const { account, chainId, library } = useActiveWeb3React()
  const { version } = useVersion({ chainId })

  const queryClient = useQueryClient()
  const addTransaction = useTransactionAdder()
  const supportsZapV2 = useMemo(() => isZapSupportedOnChain(chainId), [chainId])
  const supportsZapV3 = useMemo(() => isV3ZapSupported(chainId, version), [chainId, version])
  // BrownFi V4 (OP Mainnet): the same screen, fed by the V4 read layer. V4 has no zap.
  const v4 = isV4(version)
  const supportsZap = !v4 && (supportsZapV2 || supportsZapV3)
  const [useZap, setUseZap] = useState(false)
  const [zapOutCurrency, setZapOutCurrency] = useState<Currency | null>(null)
  const [isZapCurrencyModalOpen, setIsZapCurrencyModalOpen] = useState(false)

  const [pathCurrencyA, pathCurrencyB] = [useCurrency(currencyIdA) ?? undefined, useCurrency(currencyIdB) ?? undefined]
  // `v4Burn` has the shape of useDerivedBurnInfo. On V4 the screen shows the pool's own
  // tokens (WETH, never native ETH) and useDerivedBurnInfo below is handed no currencies.
  const v4Burn = useV4BurnInfo(v4, pathCurrencyA, pathCurrencyB)
  const [currencyA, currencyB]: [Currency | undefined, Currency | undefined] = v4Burn
    ? [v4Burn.v4.tokenA, v4Burn.v4.tokenB]
    : [pathCurrencyA, pathCurrencyB]
  const [tokenA, tokenB] = useMemo(() => [wrappedCurrency(currencyA, chainId), wrappedCurrency(currencyB, chainId)], [
    currencyA,
    currencyB,
    chainId,
  ])

  useEffect(() => {
    if (useZap) {
      if (!zapOutCurrency) {
        setZapOutCurrency(currencyA ?? currencyB ?? null)
      }
    } else if (zapOutCurrency) {
      setZapOutCurrency(null)
    }
  }, [useZap, zapOutCurrency, currencyA, currencyB])

  useEffect(() => {
    if (!supportsZap && useZap) {
      setUseZap(false)
    }
  }, [supportsZap, useZap])

  const { independentField, typedValue } = useBurnState()
  const v3Burn = useDerivedBurnInfo(v4 ? undefined : currencyA, v4 ? undefined : currencyB)
  const { pair, parsedAmounts, error: derivedError } = v4Burn ?? v3Burn
  const { onUserInput } = useBurnActionHandlers()

  const [showConfirm, setShowConfirm] = useState<boolean>(false)
  const [attemptingTxn, setAttemptingTxn] = useState(false) // clicked confirm

  const [txHash, setTxHash] = useState<string>('')
  // Mirror Swap's in-modal failure surface so pre-submission reverts (wallet
  // rejection, simulation revert, Kyber API failure) appear inside the open
  // modal instead of as an out-of-band toast.
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined)
  const [allowedSlippage] = useUserSlippageTolerance()

  const deadline = useTransactionDeadline()

  const formattedAmounts = {
    [Field.LIQUIDITY_PERCENT]: parsedAmounts[Field.LIQUIDITY_PERCENT].equalTo('0')
      ? '0'
      : parsedAmounts[Field.LIQUIDITY_PERCENT].lessThan(new Percent('1', '100'))
      ? '<1'
      : parsedAmounts[Field.LIQUIDITY_PERCENT].toFixed(0),
    [Field.LIQUIDITY]:
      independentField === Field.LIQUIDITY ? typedValue : parsedAmounts[Field.LIQUIDITY]?.toSignificant(6) ?? '',
    [Field.CURRENCY_A]:
      independentField === Field.CURRENCY_A ? typedValue : parsedAmounts[Field.CURRENCY_A]?.toSignificant(6) ?? '',
    [Field.CURRENCY_B]:
      independentField === Field.CURRENCY_B ? typedValue : parsedAmounts[Field.CURRENCY_B]?.toSignificant(6) ?? '',
  }

  const atMaxAmount = parsedAmounts[Field.LIQUIDITY_PERCENT]?.equalTo(new Percent('1'))

  const onLiquidityInput = useCallback((typedValue: string): void => onUserInput(Field.LIQUIDITY, typedValue), [
    onUserInput,
  ])

  const amountOut = useDebounce(parsedAmounts[Field.LIQUIDITY]?.raw.toString() ?? '0', 200)

  const deadlineSeconds = useMemo(() => (deadline ? Number(deadline.toString()) : 0), [deadline])

  // One orchestration call replaces three separate code paths that used to
  // live here (V2 Kyber route, V3 native quote via quoteAmountsOutWithUpdate,
  // plus the proportional/swap math for the estimated token-out figure).
  // The hook fans out every registered adapter that supports this chain ×
  // version, sorts by amountOut desc with native tie-break, and returns the
  // winner. V2 today = Kyber-only; V3 = both native and Kyber compete.
  const { best, attempts: zapAttempts, isLoading: isLoadingZapRoute } = useBestZapOutRoute({
    pair: v4 ? undefined : pair ?? undefined,
    liquidityRaw: useZap && Number(amountOut) > 0 ? amountOut : undefined,
    tokenOut: useZap ? zapOutCurrency ?? undefined : undefined,
    account: account ?? undefined,
    slippageBps: allowedSlippage,
    deadline: deadlineSeconds,
  })

  // ZapRoutePreview still expects the Kyber raw shape. Only renders when
  // Kyber actually won; for the native winner we show our own price-impact
  // block below instead.
  const kyberRouteSummary = useMemo<KyberZapOutRouteData | undefined>(
    () => (best?.source === 'kyber' ? (best.quote.routeSummary as KyberZapOutRouteData) : undefined),
    [best],
  )

  const approvalSpender = useMemo(() => {
    if (v4) return undefined // the V4 Core burns the LP tokens itself: nothing to approve
    if (useZap && best?.routerAddress) return best.routerAddress
    return chainId ? getRouterAddress(chainId, version) : undefined
  }, [v4, useZap, best, chainId, version])

  const [approval, approveCallback] = useApproveCallback(v4 ? undefined : parsedAmounts[Field.LIQUIDITY], approvalSpender)
  const approved = v4 || approval === ApprovalState.APPROVED

  const zapOutValidationError = useMemo(() => {
    if (!useZap || !supportsZap) return undefined
    if (!zapOutCurrency) return 'Select token'
    // While the orchestration is in-flight, don't surface an error — the
    // submit button stays disabled via isLoadingZapRoute. Only after the
    // queries settle do we declare "no route available".
    if (!isLoadingZapRoute && !best) return 'Failed to get zap route'
    return undefined
  }, [useZap, supportsZap, zapOutCurrency, isLoadingZapRoute, best])

  const combinedError = zapOutValidationError ?? derivedError
  const isValid = !combinedError

  const zapOutToken = useMemo(() => wrappedCurrency(zapOutCurrency ?? undefined, chainId), [zapOutCurrency, chainId])

  // Token prices stay as Pyth lookups — used only by the USD comparison
  // block, not by the zap quote itself (the adapter already returned a
  // token-denominated amountOut).
  const { data: zapOutTokenPrice = 0 } = useQuery({
    queryKey: ['getPythPrice', zapOutToken?.address],
    queryFn: () => getPythPrice(zapOutToken!.address, chainId!, version),
    enabled: Boolean(useZap && supportsZap && zapOutToken && chainId && version),
  })
  const { data: token0Price = 0 } = useQuery({
    queryKey: ['getPythPrice', pair?.token0.address],
    queryFn: () => getPythPrice(pair!.token0.address, chainId!, version),
    enabled: Boolean(supportsZapV3 && useZap && pair && chainId && version),
  })
  const { data: token1Price = 0 } = useQuery({
    queryKey: ['getPythPrice', pair?.token1.address],
    queryFn: () => getPythPrice(pair!.token1.address, chainId!, version),
    enabled: Boolean(supportsZapV3 && useZap && pair && chainId && version),
  })

  const isFetchingZapOutAmount = isLoadingZapRoute

  // Convert the adapter's amountOut (BigNumber in smallest units) into a
  // float for the existing UI. The native adapter's quoteZapOut and Kyber's
  // route both honor decimals correctly, so a single conversion path works
  // for either source.
  const zapOutEstimatedTokenAmount = useMemo(() => {
    if (!best || !zapOutToken) return undefined
    const decimals = zapOutToken.decimals
    const raw = Number(best.amountOut.toString())
    if (!Number.isFinite(raw)) return undefined
    const amount = raw / 10 ** decimals
    return amount > 0 ? amount : undefined
  }, [best, zapOutToken])

  const handleOpenZapCurrencyModal = useCallback(() => {
    setIsZapCurrencyModalOpen(true)
  }, [])

  const handleCloseZapCurrencyModal = useCallback(() => {
    setIsZapCurrencyModalOpen(false)
  }, [])

  const handleSelectZapCurrency = useCallback((currency: Currency) => {
    setZapOutCurrency(currency)
    setIsZapCurrencyModalOpen(false)
  }, [])

  async function onRemove() {
    try {
      if (!chainId || !library || !account) {
        throw new Error('missing dependencies')
      }

      setAttemptingTxn(true)
      setErrorMessage(undefined)
      if (v4Burn) {
        // V4: Core.removeLiquidity, preflighted and recorded by useV4SendTransaction.
        const hash = await v4Burn.v4.remove()
        setAttemptingTxn(false)
        setTxHash(hash)
      } else if (useZap && supportsZap) {
        // Single dispatch path for both V2 (Kyber) and V3 (native or Kyber):
        // the orchestration hook has already picked the winning adapter via
        // `best.source`; we look it up in the registry and ask it to build
        // calldata. The adapter handles all version-specific contract
        // shape — native zapOut/zapOutETH for V3, Kyber router for V2.
        if (!best) throw new Error('Zap route unavailable')
        const adapter = getZapAggregatorById(best.source)
        if (!adapter) throw new Error(`Zap adapter ${best.source} not registered`)

        const built = await adapter.buildZapOut({
          chainId,
          account,
          quote: best.quote,
          slippageBps: allowedSlippage,
          deadline: deadlineSeconds,
        })

        const signer = typeof library.getSigner === 'function' ? library.getSigner(account) : undefined
        if (!signer) throw new Error('No signer available')

        // Kyber under-estimates gas on multi-hop routes; resolve a live estimate
        // (×1.25) at send time, falling back to the adapter hint. See
        // utils/estimateGasWithMargin.
        const gasLimit = await estimateGasWithMargin(
          signer,
          { to: built.to, data: built.data, value: built.value },
          built.gasLimit,
        )

        const response = await signer.sendTransaction({
          to: built.to,
          data: built.data,
          ...(built.value ? { value: built.value } : {}),
          ...(gasLimit ? { gasLimit } : {}),
          ...beraFeeOverrides(chainId),
        })

        setAttemptingTxn(false)
        if (response) {
          setTxHash(response.hash)
          addTransaction(response, { summary: submittedText })
        }
      } else {
        const response = await removeLiquidity(
          chainId,
          library as any,
          account,
          parsedAmounts,
          deadline as any,
          allowedSlippage,
          approval,
          null, // signatureData, @deprecated
          version,
        )

        setAttemptingTxn(false)
        if (response) {
          setTxHash(response.hash)
          addTransaction(response, { summary: submittedText })
          setTimeout(() => queryClient.invalidateQueries(), 5000)
        }
      }
    } catch (e: any) {
      setAttemptingTxn(false)
      if (isUserRejection(e)) return
      console.error('Remove liquidity failed:', e)
      // Same routing as the success path: surface failure inside the
      // confirm modal via TransactionErrorContent rather than a toast.
      // Zap-side errors include HTTP/API failures from Kyber that don't
      // look like contract reverts, so we keep parseZapError for the
      // useZap branch — same friendlier copy, different decoder.
      const msg = useZap
        ? parseZapError(e)
        : decodeContractError(e, 'Remove liquidity failed. Please try again.') ??
          'Remove liquidity failed. Please try again.'
      setErrorMessage(msg)
    }
  }

  // V2/V3: the pair's price. V4 prices at the oracle, not off its reserves.
  const priceOf = (token: typeof tokenA) =>
    v4Burn ? v4Burn.v4.priceOf(token) : token && pair ? pair.priceOf(token).toSignificant(6) : '-'

  function modalHeader() {
    if (useZap && zapOutCurrency) {
      return (
        <AutoColumn gap={'md'} style={{ marginTop: '20px' }}>
          <RowBetween align="flex-end">
            <Text fontSize={24} fontWeight={500} color={'white'}>
              {formatNumber(zapOutEstimatedTokenAmount, { maximumFractionDigits: 2 })}
            </Text>
            <RowFixed gap="4px">
              <CurrencyLogo currency={zapOutCurrency} size={'24px'} />
              <Text fontSize={24} fontWeight={500} style={{ marginLeft: '10px' }} color={'white'}>
                {zapOutSymbol ?? getTokenSymbol(zapOutCurrency, chainId)}
              </Text>
            </RowFixed>
          </RowBetween>

          <TYPE.italic fontSize={12} color={theme.white} textAlign="left" padding={'12px 0 0 0'} opacity={0.5}>
            {`Output token is estimated. Zap out execution will attempt to convert withdrawn liquidity into ${zapOutSymbol ??
              getTokenSymbol(zapOutCurrency, chainId)}.`}
          </TYPE.italic>
        </AutoColumn>
      )
    }

    return (
      <AutoColumn gap={'md'} style={{ marginTop: '20px' }}>
        <AutoColumn gap="4px">
          <RowBetween align="flex-end">
            <Text fontSize={24} fontWeight={500} color={'white'}>
              {parsedAmounts[Field.CURRENCY_A]?.toSignificant(6)}
            </Text>
            <RowFixed gap="4px">
              <CurrencyLogo currency={currencyA} size={'24px'} />
              <Text fontSize={24} fontWeight={500} style={{ marginLeft: '10px' }} color={'white'}>
                {getTokenSymbol(currencyA, chainId)}
              </Text>
            </RowFixed>
          </RowBetween>
          <RowFixed>
            <Plus size="16" color={theme.white} />
          </RowFixed>
          <RowBetween align="flex-end">
            <Text fontSize={24} fontWeight={500} color={'white'}>
              {parsedAmounts[Field.CURRENCY_B]?.toSignificant(6)}
            </Text>
            <RowFixed gap="4px">
              <CurrencyLogo currency={currencyB} size={'24px'} />
              <Text fontSize={24} fontWeight={500} style={{ marginLeft: '10px' }} color={'white'}>
                {getTokenSymbol(currencyB, chainId)}
              </Text>
            </RowFixed>
          </RowBetween>
        </AutoColumn>

        <TYPE.italic fontSize={12} color={theme.white} textAlign="left" padding={'12px 0 0 0'} opacity={0.5}>
          {`Output is estimated. If the price changes by more than ${allowedSlippage /
            100}% your transaction will revert.`}
        </TYPE.italic>
      </AutoColumn>
    )
  }

  function modalBottom() {
    return (
      <>
        <RowBetween>
          <Text color={theme.white} fontWeight={500} fontSize={16} opacity={0.5}>
            <DoubleCurrencySymbol currency0={currencyA} currency1={currencyB} /> Burned
          </Text>
          <RowFixed>
            <DoubleCurrencyLogo currency0={currencyA} currency1={currencyB} margin={true} />
            <Text fontWeight={500} fontSize={16} color={'white'}>
              {parsedAmounts[Field.LIQUIDITY]?.toSignificant(6)}
            </Text>
          </RowFixed>
        </RowBetween>
        {pair && (
          <>
            <RowBetween>
              <Text color={theme.white} fontWeight={500} fontSize={16} opacity={0.5}>
                Price
              </Text>
              <Text fontWeight={500} fontSize={16} color={theme.white}>
                1 {getTokenSymbol(currencyA, chainId)} = {priceOf(tokenA)}{' '}
                {getTokenSymbol(currencyB, chainId)}
              </Text>
            </RowBetween>
            <RowBetween>
              <div />
              <Text fontWeight={500} fontSize={16} color={theme.white}>
                1 {getTokenSymbol(currencyB, chainId)} = {priceOf(tokenB)}{' '}
                {getTokenSymbol(currencyA, chainId)}
              </Text>
            </RowBetween>
          </>
        )}
        <ButtonPrimary onClick={onRemove}>
          <Text fontWeight={500} fontSize={20}>
            Confirm
          </Text>
        </ButtonPrimary>
      </>
    )
  }

  const zapOutSymbol = useMemo(() => getTokenSymbol(zapOutCurrency, chainId), [zapOutCurrency, chainId])

  const pendingText =
    useZap && zapOutSymbol
      ? `Removing liquidity into ${zapOutSymbol}`
      : `Removing ${parsedAmounts[Field.CURRENCY_A]?.toSignificant(6)}` +
        ` ${getTokenSymbol(currencyA, chainId)} and ${parsedAmounts[Field.CURRENCY_B]?.toSignificant(6)}` +
        ` ${getTokenSymbol(currencyB, chainId)}`
  const submittedText =
    useZap && zapOutSymbol
      ? `Removed liquidity into ${zapOutSymbol}`
      : `Removed ${parsedAmounts[Field.CURRENCY_A]?.toSignificant(6)}` +
        ` ${getTokenSymbol(currencyA, chainId)} and ${parsedAmounts[Field.CURRENCY_B]?.toSignificant(6)}` +
        ` ${getTokenSymbol(currencyB, chainId)}`

  const liquidityPercentChangeCallback = useCallback(
    (value: number) => {
      onUserInput(Field.LIQUIDITY_PERCENT, value.toString())
    },
    [onUserInput],
  )
  const innerLiquidityPercentage = Number.parseInt(parsedAmounts[Field.LIQUIDITY_PERCENT].toFixed(0))

  const oneCurrencyIsWETH = Boolean(
    chainId &&
      ((currencyA && currencyEquals(WETH[chainId], currencyA)) ||
        (currencyB && currencyEquals(WETH[chainId], currencyB))),
  )

  const handleDismissConfirmation = useCallback(() => {
    setShowConfirm(false)
    if (txHash) {
      onUserInput(Field.LIQUIDITY_PERCENT, '0')
    }
    setTxHash('')
    setErrorMessage(undefined)
  }, [onUserInput, txHash])

  return (
    <>
      <AppBody>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
        <AddRemoveTabs creating={false} adding={false} />
        <Wrapper>
          <TransactionConfirmationModal
            isOpen={showConfirm}
            onDismiss={handleDismissConfirmation}
            attemptingTxn={attemptingTxn}
            hash={txHash ? txHash : ''}
            content={() =>
              errorMessage ? (
                <TransactionErrorContent
                  message={errorMessage}
                  onDismiss={handleDismissConfirmation}
                  headerTitle="Remove Liquidity"
                  failedTitle="Remove liquidity failed"
                />
              ) : (
                <ConfirmationModalContent
                  title={'You will receive'}
                  onDismiss={handleDismissConfirmation}
                  topContent={modalHeader}
                  bottomContent={modalBottom}
                />
              )
            }
            pendingText={pendingText}
            submittedText={submittedText}
          />
          <AutoColumn gap="20px">
            <RemoveLiqudityCard>
              <AutoColumn gap="20px">
                <Text fontWeight={500} color={'white'} fontSize={isMobile ? 16 : 18} fontFamily={'Inter'}>
                  Amount
                </Text>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <NumericInput
                    value={innerLiquidityPercentage}
                    onChange={(val) => {
                      onUserInput(Field.LIQUIDITY_PERCENT, val === '' ? '0' : (val as string))
                    }}
                    decimalScale={0}
                    min={0}
                    max={100}
                    suffix="%"
                    style={{ fontSize: 32, fontWeight: 600 }}
                  />

                  <div className="flex items-center gap-2 sm:gap-3">
                    <MaxButton onClick={() => onUserInput(Field.LIQUIDITY_PERCENT, '25')} width="auto">
                      25%
                    </MaxButton>
                    <MaxButton onClick={() => onUserInput(Field.LIQUIDITY_PERCENT, '50')} width="auto">
                      50%
                    </MaxButton>
                    <MaxButton onClick={() => onUserInput(Field.LIQUIDITY_PERCENT, '75')} width="auto">
                      75%
                    </MaxButton>
                    <MaxButton onClick={() => onUserInput(Field.LIQUIDITY_PERCENT, '100')} width="auto">
                      Max
                    </MaxButton>
                  </div>
                </div>

                <Slider value={innerLiquidityPercentage} onChange={liquidityPercentChangeCallback} />
              </AutoColumn>
            </RemoveLiqudityCard>

            <CurrencyInputPanel
              customBalanceText="Your LP tokens: "
              value={formattedAmounts[Field.LIQUIDITY]}
              onUserInput={onLiquidityInput}
              onMax={() => {
                onUserInput(Field.LIQUIDITY_PERCENT, '100')
              }}
              showMaxButton={!atMaxAmount}
              disableCurrencySelect
              currency={pair?.liquidityToken}
              pair={pair}
              id="liquidity-amount"
            />

            <ColumnCenter>
              <ArrowDown size="20" color="#fff" />
            </ColumnCenter>

            <RemoveLiqudityCard>
              <AutoColumn gap="20px">
                <div className="flex flex-wrap justify-between gap-3">
                  <Text fontWeight={500} color={'white'} fontSize={isMobile ? 16 : 18} fontFamily={'Inter'}>
                    Receive
                  </Text>

                  {v4 ? (
                    v4Burn?.v4.isPrivate && <V4PrivateBadge />
                  ) : (
                    <SwitchZap
                      enabled={useZap}
                      version={version}
                      onToggle={() => {
                        setUseZap((prev) => !prev)
                      }}
                    />
                  )}
                </div>

                {useZap && supportsZap ? (
                  <AutoColumn gap="16px">
                    <button
                      type="button"
                      className="flex items-center justify-between w-full px-4 py-2 min-h-12 bg-[#120F0D] border border-[#2F2823] hover:bg-[#2F2823] rounded-lg"
                      onClick={handleOpenZapCurrencyModal}
                    >
                      {zapOutCurrency ? (
                        <>
                          {isFetchingZapOutAmount ? (
                            <Loader stroke="gray" />
                          ) : (
                            <Text fontSize={20} color="white" fontWeight={600}>
                              {zapOutEstimatedTokenAmount
                                ? formatNumber(zapOutEstimatedTokenAmount, { maximumFractionDigits: 2 })
                                : '-'}
                            </Text>
                          )}

                          <div className="flex items-center gap-2">
                            <CurrencyLogo currency={zapOutCurrency} size={'24px'} />
                            <Text color="white" fontWeight={600}>
                              {zapOutSymbol ?? getTokenSymbol(zapOutCurrency, chainId)}
                            </Text>
                          </div>
                        </>
                      ) : (
                        <span className="text-base font-semibold text-white/60">Select token</span>
                      )}
                    </button>
                    {supportsZapV3 && zapOutEstimatedTokenAmount ? (() => {
                      const initUsd = Number(parsedAmounts[Field.CURRENCY_A]?.toExact() || 0) * token0Price +
                                      Number(parsedAmounts[Field.CURRENCY_B]?.toExact() || 0) * token1Price
                      const estUsd = zapOutEstimatedTokenAmount * zapOutTokenPrice
                      const impact = initUsd > 0 ? Math.abs((estUsd - initUsd) / initUsd * 100) : 0
                      return (
                        <div className="flex flex-col gap-1 text-sm text-white/60 px-1">
                          <div className="flex justify-between">
                            <span>Initial value (USD)</span>
                            <span className="text-white">${formatNumber(initUsd, { maximumFractionDigits: 2 })}</span>
                          </div>
                          <div className="flex justify-between">
                            <span>Estimated value after zap</span>
                            <span className="text-white">${formatNumber(estUsd, { maximumFractionDigits: 2 })}</span>
                          </div>
                          <div className="flex justify-between">
                            <span>Price impact</span>
                            <span className="text-[#c4943a]">{impact < 0.01 ? '< 0.01%' : formatNumber(impact, { maximumFractionDigits: 2 }) + '%'}</span>
                          </div>
                        </div>
                      )
                    })() : kyberRouteSummary ? (
                      <ZapRoutePreview routeData={kyberRouteSummary} />
                    ) : null}
                    {/* Per-adapter status strip — only renders when more than
                        one adapter is even possible on this chain/version, so
                        V2 (Kyber-only) stays uncluttered. Mirrors the strip
                        in V3ZapForm so users can see exactly what was tried. */}
                    {zapAttempts.length > 1 && (
                      <div className="flex flex-col gap-1 text-xs text-white/50 px-1 pt-1">
                        {zapAttempts.map((a) => {
                          let detail: string
                          if (a.status === 'loading') detail = 'fetching…'
                          else if (a.status === 'success' && a.candidate && zapOutToken)
                            detail = `≈ ${formatNumber(
                              Number(a.candidate.amountOut.toString()) / 10 ** zapOutToken.decimals,
                              { maximumFractionDigits: 4 },
                            )} ${zapOutToken.symbol ?? ''}`
                          else detail = 'no route'
                          const winner = best?.source === a.source
                          return (
                            <div key={a.source} className="flex justify-between">
                              <span className={winner ? 'text-white' : ''}>
                                {a.sourceName}
                                {winner ? ' (using)' : ''}
                              </span>
                              <span className={winner ? 'text-white' : ''}>{detail}</span>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </AutoColumn>
                ) : (
                  <AutoColumn gap="10px">
                    <RowBetween>
                      <Text fontSize={24} fontWeight={500} color={'white'}>
                        {formattedAmounts[Field.CURRENCY_A] || '-'}
                      </Text>
                      <RowFixed>
                        <CurrencyLogo currency={currencyA} style={{ marginRight: '12px' }} />
                        <Text fontSize={24} fontWeight={500} id="remove-liquidity-tokena-symbol" color={'white'}>
                          {getTokenSymbol(currencyA, chainId)}
                        </Text>
                      </RowFixed>
                    </RowBetween>
                    <RowBetween>
                      <Text fontSize={24} fontWeight={500} color={'white'}>
                        {formattedAmounts[Field.CURRENCY_B] || '-'}
                      </Text>
                      <RowFixed>
                        <CurrencyLogo currency={currencyB} style={{ marginRight: '12px' }} />
                        <Text fontSize={24} fontWeight={500} id="remove-liquidity-tokenb-symbol" color={'white'}>
                          {getTokenSymbol(currencyB, chainId)}
                        </Text>
                      </RowFixed>
                    </RowBetween>
                  </AutoColumn>
                )}
              </AutoColumn>
            </RemoveLiqudityCard>

            {v4Burn?.v4.pool && <V4ClaimFeesCard pool={v4Burn.v4.pool} tokenA={v4Burn.v4.tokenA} tokenB={v4Burn.v4.tokenB} />}

            {pair && (
              <div style={{ display: 'none', padding: '10px 20px', color: 'white' }}>
                <RowBetween>
                  Price:
                  <div>
                    1 {getTokenSymbol(currencyA, chainId)} = {priceOf(tokenA)}{' '}
                    {getTokenSymbol(currencyB, chainId)}
                  </div>
                </RowBetween>
                <RowBetween>
                  <div />
                  <div>
                    1 {getTokenSymbol(currencyB, chainId)} = {priceOf(tokenB)}{' '}
                    {getTokenSymbol(currencyA, chainId)}
                  </div>
                </RowBetween>
              </div>
            )}
            <div style={{ position: 'relative' }}>
              {!account ? (
                <ConnectWallet />
              ) : (
                <RowBetween style={{ gap: '16px' }}>
                  {/* V4 needs no approval step (the Core burns the LP tokens itself) */}
                  {!v4 && <ButtonConfirmed
                    onClick={approveCallback}
                    confirmed={approval === ApprovalState.APPROVED}
                    disabled={approval !== ApprovalState.NOT_APPROVED}
                    fontWeight={500}
                    fontSize={16}
                  >
                    {approval === ApprovalState.PENDING ? (
                      <Dots>Approving</Dots>
                    ) : approval === ApprovalState.APPROVED ? (
                      'Approved'
                    ) : approval === ApprovalState.UNKNOWN ? (
                      // The allowance read hasn't landed (or there's no amount yet), so
                      // the button is disabled and approveCallback would return silently.
                      // Labelling it "Approve" made that read as a broken app — reported
                      // on Robinhood 2026-10-22 as "ấn approve không chạy gì cả". Say it
                      // is still loading instead. Swap and AddLiquidity don't need this:
                      // they only render their approve buttons once the state is known.
                      <Dots>Loading</Dots>
                    ) : (
                      'Approve'
                    )}
                  </ButtonConfirmed>}

                  <ButtonError
                    onClick={() => {
                      setShowConfirm(true)
                    }}
                    disabled={!isValid || !approved}
                    error={!isValid}
                    fontWeight={500}
                    fontSize={16}
                  >
                    {combinedError ? (
                      combinedError === 'Fetching zap route' ? (
                        <Dots>Loading</Dots>
                      ) : (
                        combinedError
                      )
                    ) : (
                      'Remove'
                    )}
                  </ButtonError>
                </RowBetween>
              )}
            </div>
          </AutoColumn>
        </Wrapper>
        {pair && (!v4Burn || v4Burn.v4.hasPosition) && (
          <MinimalInfoCard showUnwrapped={v4 || oneCurrencyIsWETH} pair={pair} />
        )}
        </div>
      </AppBody>

      <CurrencySearchModal
        isOpen={isZapCurrencyModalOpen}
        onDismiss={handleCloseZapCurrencyModal}
        onCurrencySelect={handleSelectZapCurrency}
        selectedCurrency={zapOutCurrency ?? undefined}
        showCommonBases
      />
    </>
  )
}
