import { isV3Like } from '@brownfi/sdk'
import { addLiquidity, Currency, currencyEquals, getRouterAddress, TokenAmount, WETH } from '@brownfi/sdk'
import { ButtonError, ButtonPrimary } from 'components/Button'
import { LightCard } from 'components/Card'
import { AutoColumn, ColumnCenter } from 'components/Column'
import { CurrencyInputPanel } from 'components/CurrencyInputPanel'
import { DoubleCurrencyLogo, DoubleCurrencySymbol } from 'components/DoubleLogo'
import { AddRemoveTabs } from 'components/NavigationTabs'
import { MinimalInfoCard } from 'components/pool/MinimalInfoCard'
import Row, { RowBetween, RowFlat } from 'components/Row'
import { ConfirmationModalContent, TransactionConfirmationModal, TransactionErrorContent } from 'components/TransactionConfirmationModal'
import { useCallback, useMemo, useState } from 'react'
import { Plus } from 'react-feather'
import { useNavigate, useParams, useLocation } from 'react-router-dom'
import { Text } from 'components/Rebass'

import { PairState } from 'data/Reserves'
import { useActiveWeb3React } from 'hooks'
import { useCurrency } from 'hooks/Tokens'
import { ApprovalState, useApproveCallback } from 'hooks/useApproveCallback'
import useTransactionDeadline from 'hooks/useTransactionDeadline'
import { Field } from 'state/mint/actions'
import { useDerivedMintInfo, useMintActionHandlers, useMintState } from 'state/mint/hooks'
import { useTransactionAdder } from 'state/transactions/hooks'

import ConnectWallet from 'components/ConnectWallet'
import UnsupportedCurrencyFooter from 'components/swap/UnsupportedCurrencyFooter'
import { useQueryClient } from '@tanstack/react-query'
import { useIsTransactionUnsupported } from 'hooks/Trades'
import { usePythPrices } from 'hooks/usePythPrices'
import { useHermesPrices } from 'hooks/useHermesPrices'
import { useVersion } from 'hooks/useVersion'
import { useV4MintInfo } from 'hooks/useV4Liquidity'
import { isV4 } from 'lib/sdk/constants/addresses'
import { V4Notice } from 'pages/V4/shared'
import { decodeContractError } from 'utils/decodeContractError'
import { isUserRejection } from 'utils/zapErrors'
import { AppBody } from 'pages/AppBody'
import { Dots, Wrapper } from 'pages/Pool/styleds'
import { useIsExpertMode, useUserSlippageTolerance } from 'state/user/hooks'
import { TYPE } from 'theme'
import { getTokenSymbol } from 'utils'
import { currencyId } from 'utils/currencyId'
import { maxAmountSpend } from 'utils/maxAmountSpend'
import { ConfirmAddModalBottom } from './ConfirmAddModalBottom'
import { PoolPriceBar } from './PoolPriceBar'
import { V4PrivateBadge } from './V4PrivateBadge'
import { SwitchZap } from './Zap/SwitchZap'
import { getApprovalBuffer } from './utils'
import { ZapForm } from './Zap/ZapForm'
import { V3ZapForm } from './Zap/V3ZapForm'
import { unwrappedToken, wrappedCurrency } from 'utils/wrappedCurrency'
import { useTvlGate } from 'hooks/useTvlGate'
import { tvlGateMessage, isAddOverCap, poolTvlFromReserves } from 'config/tvlGate'
import { useToast } from 'containers/ToastProvider'

export default function AddLiquidity() {
  const { currencyIdA, currencyIdB } = useParams<{ currencyIdA?: string; currencyIdB?: string }>()
  const navigate = useNavigate()
  const location = useLocation()
  const { account, chainId, library } = useActiveWeb3React()
  const { version } = useVersion({ chainId })
  const queryClient = useQueryClient()
  const addTransaction = useTransactionAdder()

  const [useZap, setUseZap] = useState(false)

  const currencyA = useCurrency(currencyIdA)
  const currencyB = useCurrency(currencyIdB)

  // BrownFi V4 (OP Mainnet): the same screen, fed by the V4 read layer instead of a
  // pair contract. `v4Mint` has the shape of useDerivedMintInfo; on a V4 chain every
  // V2/V3 hook below is handed no currencies, so none of them reads anything.
  const v4 = isV4(version)
  const v4Mint = useV4MintInfo(v4, currencyA ?? undefined, currencyB ?? undefined)
  const v3CurrencyA = v4 ? undefined : currencyA ?? undefined
  const v3CurrencyB = v4 ? undefined : currencyB ?? undefined
  const zapOn = useZap && !v4 // V4 has no zap: the toggle is not rendered there

  // Hermes-direct sizing: the router self-updates the on-chain oracle from the
  // fresh Hermes blob inside the add tx, so the contract always executes at the
  // live price. Size the amounts from that SAME live Hermes price so the FE's
  // preview equals the contract's execution on every chain — independent of any
  // on-chain oracle's staleness or whether a keeper is running. Fall back to the
  // on-chain oracle read when Hermes hasn't returned both sides.
  const onChainPrices = usePythPrices({ currencyA: v3CurrencyA, currencyB: v3CurrencyB, chainId })
  const hermesPrices = useHermesPrices({ currencyA: v3CurrencyA, currencyB: v3CurrencyB, chainId, version })
  const pythPrices =
    hermesPrices[Field.CURRENCY_A] > 0 && hermesPrices[Field.CURRENCY_B] > 0 ? hermesPrices : onChainPrices
  const hasPythPrices = pythPrices.CURRENCY_A + pythPrices.CURRENCY_B > 0

  const oneCurrencyIsWETH = Boolean(
    chainId &&
      ((currencyA && currencyEquals(currencyA, WETH[chainId])) ||
        (currencyB && currencyEquals(currencyB, WETH[chainId]))),
  )

  const expertMode = useIsExpertMode()

  // mint state
  const { independentField, typedValue, otherTypedValue } = useMintState()
  const v3Mint = useDerivedMintInfo(v3CurrencyA, v3CurrencyB, version >= 2 ? pythPrices : undefined)
  const {
    dependentField,
    currencies,
    pair,
    pairState,
    currencyBalances,
    parsedAmounts,
    price,
    noLiquidity,
    requiresPoolCreation,
    liquidityMinted,
    poolTokenPercentage,
    error,
  } = v4Mint ?? v3Mint

  // Per-pool TVL cap gate for the non-zap add path (the zap forms gate themselves).
  // Blocks the add on click (Approve + Supply) with a notice when it would push the
  // pool past its cap (+ tolerance) — no button disable. No-op for un-gated pools.
  const { createToast } = useToast()
  const tvlGate = useTvlGate(v4 ? undefined : pair ?? undefined)
  // USD value of this two-sided add = each side's amount × its price. Compared with
  // the current TVL against cap × (1 + tolerance).
  const addValueUsd =
    Number(parsedAmounts[Field.CURRENCY_A]?.toExact() ?? 0) * (pythPrices.CURRENCY_A || 0) +
    Number(parsedAmounts[Field.CURRENCY_B]?.toExact() ?? 0) * (pythPrices.CURRENCY_B || 0)
  // Fresh pool TVL from on-chain reserves (usePair multicall, refreshes within a block of
  // an add) × live prices — preferred over the lagging indexer TVL so a rapid second add
  // can't slip past the cap. pythPrices are keyed to the user's A/B order; map each pool
  // token to its price by address. Falls back to the indexer TVL when unavailable.
  const currentTvl = useMemo(() => {
    if (!pair) return tvlGate.tvl
    const wrappedA = wrappedCurrency(currencyA ?? undefined, chainId)
    const priceOf = (token: typeof pair.token0) =>
      wrappedA && token.address.toLowerCase() === wrappedA.address.toLowerCase()
        ? pythPrices.CURRENCY_A || 0
        : pythPrices.CURRENCY_B || 0
    const fresh = poolTvlFromReserves(
      pair.reserve0.toExact(),
      priceOf(pair.token0),
      pair.reserve1.toExact(),
      priceOf(pair.token1),
    )
    return fresh ?? tvlGate.tvl
  }, [pair, currencyA, chainId, pythPrices.CURRENCY_A, pythPrices.CURRENCY_B, tvlGate.tvl])
  const addBlocked = isAddOverCap(tvlGate.cap, currentTvl, addValueUsd)

  const dependentAmount = (+typedValue * pythPrices[independentField]) / pythPrices[dependentField] || 0

  const formattedPythAmounts = {
    [independentField]: typedValue,
    [dependentField]:
      noLiquidity && !hasPythPrices ? otherTypedValue : dependentAmount === 0 ? '' : dependentAmount.toPrecision(6),
  }

  const { onFieldAInput, onFieldBInput } = useMintActionHandlers(noLiquidity)
  const [exactFieldInput, setExactFieldInput] = useState<Field | undefined>(undefined)

  const isValid = !error

  // modal and loading
  const [showConfirm, setShowConfirm] = useState<boolean>(false)
  const [attemptingTxn, setAttemptingTxn] = useState<boolean>(false) // clicked confirm
  // In-modal failure message. Pre-submission reverts (wallet rejection, gas
  // estimation failure, contract revert during simulation) never produce a
  // tx hash, so the TransactionConfirmationModal falls back to `content()`.
  // Routing the error through this state — same pattern as Swap's
  // `swapErrorMessage` — lets the modal show TransactionErrorContent
  // instead of dumping the user back at the form review.
  const [errorMessage, setErrorMessage] = useState<string | undefined>(undefined)

  // txn values
  const deadline = useTransactionDeadline() // custom from users settings
  const [allowedSlippage] = useUserSlippageTolerance() // custom from users
  const [txHash, setTxHash] = useState<string>('')

  // get formatted amounts
  const formattedAmounts = {
    [independentField]: typedValue,
    [dependentField]:
      noLiquidity && !hasPythPrices
        ? otherTypedValue
        : version === 2
        ? formattedPythAmounts[dependentField]
        : parsedAmounts[dependentField]?.toSignificant(6) ?? '',
  }

  // get the max amounts user can add
  const maxAmounts: { [field in Field]?: TokenAmount } = [Field.CURRENCY_A, Field.CURRENCY_B].reduce(
    (accumulator, field) => {
      return {
        ...accumulator,
        [field]: maxAmountSpend(currencyBalances[field]),
      }
    },
    {},
  )

  const atMaxAmounts: { [field in Field]?: TokenAmount } = [Field.CURRENCY_A, Field.CURRENCY_B].reduce(
    (accumulator, field) => {
      return {
        ...accumulator,
        [field]: maxAmounts[field]?.equalTo(parsedAmounts[field] ?? '0'),
      }
    },
    {},
  )

  const parsedAmountAForApproval = parsedAmounts[Field.CURRENCY_A]
  const parsedAmountBForApproval = parsedAmounts[Field.CURRENCY_B]
  const approvalAmountA = useMemo(() => getApprovalBuffer(parsedAmountAForApproval), [parsedAmountAForApproval])
  const approvalAmountB = useMemo(() => getApprovalBuffer(parsedAmountBForApproval), [parsedAmountBForApproval])

  // check whether the user has approved the router on the tokens
  const routerAddress = v4Mint ? v4Mint.v4.router : getRouterAddress(chainId || 0, version)
  const [approvalA, approveACallback] = useApproveCallback(approvalAmountA, routerAddress)
  const [approvalB, approveBCallback] = useApproveCallback(approvalAmountB, routerAddress)

  async function onAdd() {
    // Defense-in-depth: also gate here (not just the button) so a TVL cross while
    // the confirm modal is open can't slip an add through.
    if (addBlocked) {
      createToast(tvlGateMessage(tvlGate.cap, currentTvl), 'error')
      return
    }
    try {
      const { [Field.CURRENCY_A]: parsedAmountA, [Field.CURRENCY_B]: parsedAmountB } = parsedAmounts
      setAttemptingTxn(true)
      setErrorMessage(undefined)
      if (v4Mint) {
        // V4: Router.addLiquidity, preflighted and recorded by useV4SendTransaction.
        const hash = await v4Mint.v4.supply()
        setAttemptingTxn(false)
        setTxHash(hash)
        return
      }
      const response = await addLiquidity(
        chainId,
        library as any,
        account as string,
        parsedAmountA,
        parsedAmountB,
        exactFieldInput,
        deadline as any,
        // Pass `requiresPoolCreation` (factory has no pair) rather than
        // `noLiquidity` (pool exists but empty) so the SDK only zeroes out
        // slippage when the V2 router will actually run the first-mint
        // path. V3 empty pools still go through Pyth-driven amount
        // recomputation, and zero slippage there reverts `InsufficientBAmount`
        // on harmless integer-precision deltas between FE and router.
        requiresPoolCreation ?? false,
        allowedSlippage,
        version,
      )

      if (response) {
        setAttemptingTxn(false)
        setTxHash(response.hash)
        addTransaction(response, {
          summary: `Add ${parsedAmountA?.toSignificant(3)} ${getTokenSymbol(currencies[Field.CURRENCY_A], chainId)} and ${parsedAmountB?.toSignificant(3)} ${getTokenSymbol(currencies[Field.CURRENCY_B], chainId)}`,
        })
        setTimeout(() => queryClient.invalidateQueries(), 5000)
      }
    } catch (error) {
      setAttemptingTxn(false)
      if (isUserRejection(error)) return
      console.error(error)
      // Surface decoded failure in the open modal, NOT a toast. The modal
      // is already showing the user's "confirming…" state — popping a toast
      // outside it while the modal silently drops back to the form view
      // produces a confusing two-surface UX. Matches Swap's pattern.
      const msg = decodeContractError(error, 'Add liquidity failed. Please try again.')
      if (msg) setErrorMessage(msg)
    }
  }

  const modalHeader = () => {
    // Show the "you are initializing this pair" card only when the user is
    // actually deploying the pool contract (V2 first-mint). V3 empty pools
    // are EXISTS-but-zero-supply and should go through the normal "you will
    // receive N LP tokens" header instead.
    return requiresPoolCreation ? (
      <AutoColumn gap="20px">
        <LightCard borderRadius="16px" style={{ marginTop: '20px' }}>
          <RowFlat className="px-2">
            <Text fontSize="36px" fontWeight={600} lineHeight="42px" marginRight={10} color="white">
              <DoubleCurrencySymbol
                currency0={currencies[Field.CURRENCY_A]}
                currency1={currencies[Field.CURRENCY_B]}
              />
            </Text>
            <DoubleCurrencyLogo
              currency0={currencies[Field.CURRENCY_A]}
              currency1={currencies[Field.CURRENCY_B]}
              size={30}
            />
          </RowFlat>
        </LightCard>
      </AutoColumn>
    ) : (
      <AutoColumn gap="20px">
        <RowFlat style={{ marginTop: '20px' }}>
          <span style={{ fontFamily: 'Inter', fontSize: '48px', fontWeight: 600, lineHeight: '42px', marginRight: '10px', color: '#FBFBFD' }}>
            {liquidityMinted?.toSignificant(6)}
          </span>
          <DoubleCurrencyLogo
            currency0={currencies[Field.CURRENCY_A]}
            currency1={currencies[Field.CURRENCY_B]}
            size={30}
          />
        </RowFlat>
        <Row>
          <span style={{ fontFamily: 'Inter', fontSize: '24px', fontWeight: 600, color: '#FBFBFD' }}>
            <DoubleCurrencySymbol
              currency0={currencies[Field.CURRENCY_A]}
              currency1={currencies[Field.CURRENCY_B]}
            />
            {' Pool Tokens'}
          </span>
        </Row>
        <span style={{ fontFamily: 'Inter', fontSize: '12px', fontStyle: 'italic', color: '#978A80', textAlign: 'left', padding: '8px 0 0 0' }}>
          {`Output is estimated. If the price changes by more than ${allowedSlippage /
            100}% your transaction will revert.`}
        </span>
      </AutoColumn>
    )
  }

  const modalBottom = () => {
    return (
      <ConfirmAddModalBottom
        price={price}
        currencies={currencies}
        parsedAmounts={parsedAmounts}
        // `noLiquidity` (zero-supply pool, including V3 pre-deployed) still
        // drives the "Share of Pool: 100%" first-LP display. The button label,
        // however, follows `requiresPoolCreation` so users on a V3 empty pool
        // see "Confirm Supply" rather than "Create Pool & Supply".
        noLiquidity={noLiquidity}
        requiresPoolCreation={requiresPoolCreation}
        onAdd={onAdd}
        poolTokenPercentage={poolTokenPercentage}
      />
    )
  }

  const pendingText = `Supplying ${parsedAmounts[Field.CURRENCY_A]?.toSignificant(6)} ${getTokenSymbol(
    currencies[Field.CURRENCY_A],
    chainId,
  )} and ${parsedAmounts[Field.CURRENCY_B]?.toSignificant(6)} ${getTokenSymbol(currencies[Field.CURRENCY_B], chainId)}`
  const submittedText = `Supplied ${parsedAmounts[Field.CURRENCY_A]?.toSignificant(6)} ${getTokenSymbol(
    currencies[Field.CURRENCY_A],
    chainId,
  )} and ${parsedAmounts[Field.CURRENCY_B]?.toSignificant(6)} ${getTokenSymbol(currencies[Field.CURRENCY_B], chainId)}`

  const handleCurrencyASelect = useCallback(
    (currencyA: Currency) => {
      if (v4Mint) {
        const path = v4Mint.v4.selectPath(Field.CURRENCY_A, currencyA)
        if (path) navigate(path)
        return
      }
      const newCurrencyIdA = currencyId(currencyA)
      if (newCurrencyIdA === currencyIdB) {
        navigate(`/add/${currencyIdB}/${currencyIdA}`)
      } else {
        navigate(`/add/${newCurrencyIdA}/${currencyIdB}`)
      }
    },
    [currencyIdB, navigate, currencyIdA, v4Mint],
  )
  const handleCurrencyBSelect = useCallback(
    (currencyB: Currency) => {
      if (v4Mint) {
        const path = v4Mint.v4.selectPath(Field.CURRENCY_B, currencyB)
        if (path) navigate(path)
        return
      }
      const newCurrencyIdB = currencyId(currencyB)
      if (currencyIdA === newCurrencyIdB) {
        if (currencyIdB) {
          navigate(`/add/${currencyIdB}/${newCurrencyIdB}`)
        } else {
          navigate(`/add/${newCurrencyIdB}`)
        }
      } else {
        navigate(`/add/${currencyIdA ? currencyIdA : 'ETH'}/${newCurrencyIdB}`)
      }
    },
    [currencyIdA, navigate, currencyIdB, v4Mint],
  )

  const handleDismissConfirmation = useCallback(() => {
    setShowConfirm(false)
    // if there was a tx hash, we want to clear the input
    if (txHash) {
      onFieldAInput('')
    }
    setTxHash('')
    // Clear any failure message so the next confirm opens fresh on the
    // review screen instead of replaying the previous error.
    setErrorMessage(undefined)
  }, [onFieldAInput, txHash])

  const isCreate = !v4 && location.pathname.includes('/create')

  const addIsUnsupported = useIsTransactionUnsupported(currencies?.CURRENCY_A, currencies?.CURRENCY_B)

  // V4 pools hold WETH and the Router takes no native ETH, so WETH is shown as WETH there.
  const currency0 = pair ? (v4 ? pair.token0 : unwrappedToken(pair.token0)) : undefined
  const currency1 = pair ? (v4 ? pair.token1 : unwrappedToken(pair.token1)) : undefined

  return (
    <>
      <AppBody>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
        <AddRemoveTabs creating={isCreate} adding={true} />

        <div className="flex flex-wrap justify-between items-center" style={{ padding: '0', gap: '16px' }}>
          {pair ? (
            <div className="flex items-center gap-3">
              <DoubleCurrencyLogo currency0={currency0} currency1={currency1} size={24} margin />
              <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '20px', lineHeight: '30px', color: '#FBFBFD' }}>
                <DoubleCurrencySymbol currency0={currency0} currency1={currency1} />
              </span>
              {v4Mint?.v4.isPrivate && <V4PrivateBadge />}
            </div>
          ) : pairState === PairState.LOADING ? (
            <div className="flex items-center gap-3">
              {currencies[Field.CURRENCY_A] && currencies[Field.CURRENCY_B] && (
                <DoubleCurrencyLogo currency0={currencies[Field.CURRENCY_A]} currency1={currencies[Field.CURRENCY_B]} size={24} margin />
              )}
              <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '20px', lineHeight: '30px', color: '#978A80' }}>
                {currencies[Field.CURRENCY_A] && currencies[Field.CURRENCY_B] ? (
                  <DoubleCurrencySymbol currency0={currencies[Field.CURRENCY_A]} currency1={currencies[Field.CURRENCY_B]} />
                ) : (
                  'Loading pool...'
                )}
              </span>
            </div>
          ) : pairState === PairState.NOT_EXISTS && currencies[Field.CURRENCY_A] && currencies[Field.CURRENCY_B] ? (
            <div className="flex items-center gap-3">
              <DoubleCurrencyLogo currency0={currencies[Field.CURRENCY_A]} currency1={currencies[Field.CURRENCY_B]} size={24} margin />
              <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '20px', lineHeight: '30px', color: '#FBFBFD' }}>
                <DoubleCurrencySymbol currency0={currencies[Field.CURRENCY_A]} currency1={currencies[Field.CURRENCY_B]} />
              </span>
            </div>
          ) : (
            <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '20px', color: '#978A80' }}>
              - Invalid Pool -
            </span>
          )}
          {!v4 && (
            <div className="ml-auto">
              <SwitchZap enabled={useZap} onToggle={() => setUseZap((prev) => !prev)} version={version} />
            </div>
          )}
        </div>

        {zapOn && isV3Like(version) && pair ? (
          <Wrapper>
            <V3ZapForm pair={pair} pairState={pairState} currencies={currencies} allowedSlippage={allowedSlippage} />
          </Wrapper>
        ) : zapOn && pair ? (
          <Wrapper>
            <ZapForm pair={pair} pairState={pairState} currencies={currencies} allowedSlippage={allowedSlippage} />
          </Wrapper>
        ) : (
          <Wrapper>
            <TransactionConfirmationModal
              isOpen={showConfirm}
              onDismiss={handleDismissConfirmation}
              attemptingTxn={attemptingTxn}
              hash={txHash}
              content={() =>
                // Swap-style failure surface: when a pre-submission error
                // settled into `errorMessage`, render the failed view in
                // place of the review form so the user sees the failure
                // where they expected the success.
                errorMessage ? (
                  <TransactionErrorContent
                    message={errorMessage}
                    onDismiss={handleDismissConfirmation}
                    headerTitle="Add Liquidity"
                    failedTitle="Add liquidity failed"
                  />
                ) : (
                  <ConfirmationModalContent
                    title={requiresPoolCreation ? 'You are creating a pool' : 'You will receive'}
                    onDismiss={handleDismissConfirmation}
                    topContent={modalHeader}
                    bottomContent={modalBottom}
                  />
                )
              }
              pendingText={pendingText}
              submittedText={submittedText}
              currencyToAdd={pair?.liquidityToken}
            />
            <AutoColumn gap="20px">
              {v4Mint?.v4.notice && <V4Notice testId="v4-add-access">{v4Mint.v4.notice}</V4Notice>}
              <CurrencyInputPanel
                value={formattedAmounts[Field.CURRENCY_A]}
                onUserInput={(value) => {
                  onFieldAInput(value)
                  setExactFieldInput(Field.CURRENCY_A)
                }}
                onMax={() => {
                  onFieldAInput(maxAmounts[Field.CURRENCY_A]?.toExact() ?? '')
                  setExactFieldInput(Field.CURRENCY_A)
                }}
                onCurrencySelect={handleCurrencyASelect}
                showMaxButton={!atMaxAmounts[Field.CURRENCY_A]}
                currency={currencies[Field.CURRENCY_A]}
                id="add-liquidity-input-tokena"
                showCommonBases
              />
              <ColumnCenter>
                <Plus size="24" color="#fff" />
              </ColumnCenter>
              <CurrencyInputPanel
                value={formattedAmounts[Field.CURRENCY_B]}
                onUserInput={(value) => {
                  onFieldBInput(value)
                  setExactFieldInput(Field.CURRENCY_B)
                }}
                onCurrencySelect={handleCurrencyBSelect}
                onMax={() => {
                  onFieldBInput(maxAmounts[Field.CURRENCY_B]?.toExact() ?? '')
                  setExactFieldInput(Field.CURRENCY_B)
                }}
                showMaxButton={!atMaxAmounts[Field.CURRENCY_B]}
                currency={currencies[Field.CURRENCY_B]}
                id="add-liquidity-input-tokenb"
                showCommonBases
              />
              {currencies[Field.CURRENCY_A] && currencies[Field.CURRENCY_B] && pairState !== PairState.INVALID && (
                <div>
                  <PoolPriceBar
                    currencies={currencies}
                    poolTokenPercentage={poolTokenPercentage}
                    noLiquidity={noLiquidity}
                    price={price}
                  />
                </div>
              )}

              {addIsUnsupported ? (
                <ButtonPrimary disabled={true}>
                  <TYPE.main mb="4px">Unsupported Asset</TYPE.main>
                </ButtonPrimary>
              ) : !account ? (
                <ConnectWallet />
              ) : (
                <AutoColumn gap={'md'}>
                  {(approvalA === ApprovalState.NOT_APPROVED ||
                    approvalA === ApprovalState.PENDING ||
                    approvalB === ApprovalState.NOT_APPROVED ||
                    approvalB === ApprovalState.PENDING) &&
                    isValid && (
                      <RowBetween>
                        {approvalA !== ApprovalState.APPROVED && (
                          <ButtonPrimary
                            onClick={() => {
                              if (addBlocked) {
                                createToast(tvlGateMessage(tvlGate.cap, currentTvl), 'error')
                                return
                              }
                              approveACallback()
                            }}
                            disabled={approvalA === ApprovalState.PENDING}
                            width={approvalB !== ApprovalState.APPROVED ? '48%' : '100%'}
                          >
                            {approvalA === ApprovalState.PENDING ? (
                              <Dots>Approving {getTokenSymbol(currencies[Field.CURRENCY_A], chainId)}</Dots>
                            ) : (
                              'Approve ' + getTokenSymbol(currencies[Field.CURRENCY_A], chainId)
                            )}
                          </ButtonPrimary>
                        )}
                        {approvalB !== ApprovalState.APPROVED && (
                          <ButtonPrimary
                            onClick={() => {
                              if (addBlocked) {
                                createToast(tvlGateMessage(tvlGate.cap, currentTvl), 'error')
                                return
                              }
                              approveBCallback()
                            }}
                            disabled={approvalB === ApprovalState.PENDING}
                            width={approvalA !== ApprovalState.APPROVED ? '48%' : '100%'}
                          >
                            {approvalB === ApprovalState.PENDING ? (
                              <Dots>Approving {getTokenSymbol(currencies[Field.CURRENCY_B], chainId)}</Dots>
                            ) : (
                              'Approve ' + getTokenSymbol(currencies[Field.CURRENCY_B], chainId)
                            )}
                          </ButtonPrimary>
                        )}
                      </RowBetween>
                    )}
                  <ButtonError
                    onClick={() => {
                      if (addBlocked) {
                        createToast(tvlGateMessage(tvlGate.cap, currentTvl), 'error')
                        return
                      }
                      expertMode ? onAdd() : setShowConfirm(true)
                    }}
                    disabled={
                      !isValid ||
                      !!v4Mint?.v4.pending ||
                      approvalA !== ApprovalState.APPROVED ||
                      approvalB !== ApprovalState.APPROVED
                    }
                    error={!isValid && !!parsedAmounts[Field.CURRENCY_A] && !!parsedAmounts[Field.CURRENCY_B]}
                  >
                    {error ?? (v4Mint?.v4.pending ? <Dots>Loading</Dots> : 'Supply')}
                  </ButtonError>
                </AutoColumn>
              )}
            </AutoColumn>
          </Wrapper>
        )}

        {!addIsUnsupported ? (
          // The card's "no position yet" text quotes the pair contract's trading fee, which a
          // V4 pool does not have — on V4 the card shows only once there is a position.
          pair && !noLiquidity && pairState !== PairState.INVALID && (!v4Mint || v4Mint.v4.hasPosition) ? (
            <MinimalInfoCard showUnwrapped={v4 || oneCurrencyIsWETH} pair={pair} />
          ) : null
        ) : (
          <UnsupportedCurrencyFooter
            show={addIsUnsupported}
            currencies={[currencies.CURRENCY_A, currencies.CURRENCY_B]}
          />
        )}
        </div>
      </AppBody>
    </>
  )
}
