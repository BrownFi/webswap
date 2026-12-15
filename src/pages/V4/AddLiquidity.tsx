import { useCallback, useMemo, useState } from 'react'
import { Currency, Token, TokenAmount } from '@brownfi/sdk'
import { useQueryClient } from '@tanstack/react-query'
import { Plus } from 'react-feather'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { formatEther, type Address } from 'viem'
import { ButtonError, ButtonPrimary } from 'components/Button'
import { AutoColumn, ColumnCenter } from 'components/Column'
import ConnectWallet from 'components/ConnectWallet'
import { CurrencyInputPanel } from 'components/CurrencyInputPanel'
import { DoubleCurrencyLogo, DoubleCurrencySymbol } from 'components/DoubleLogo'
import { AddRemoveTabs } from 'components/NavigationTabs'
import { RowBetween } from 'components/Row'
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
  useV4AddPreview,
  useV4DepositAccess,
  useV4Pool,
  useV4PoolForTokens,
  useV4Pools,
  useV4SendTransaction,
  useV4UsdPrices,
} from 'hooks/useV4'
import {
  V4_DEPOSIT_MODE,
  buildV4AddLiquidityTx,
  getV4Deployment,
  minAfterSlippage,
  v4DepositGate,
  v4ErrorLabel,
  type V4Pool,
} from 'lib/sdk/v4'
import { AppBody } from 'pages/AppBody'
import { Dots, Wrapper } from 'pages/Pool/styleds'
import { tryParseAmount } from 'state/swap/hooks'
import { useIsExpertMode, useUserSlippageTolerance } from 'state/user/hooks'
import { useTokenBalances } from 'state/wallet/hooks'
import { getTokenSymbol } from 'utils'
import { decodeContractError } from 'utils/decodeContractError'
import { wrappedCurrency } from 'utils/wrappedCurrency'
import { isUserRejection } from 'utils/zapErrors'
import { deadlineOf, formatAmount, muted, toInputValue, useV4PoolTokens } from './helpers'
import { DetailRow, V4Notice } from './shared'

/**
 * "Take whatever the other side needs": the Lens sizes a deposit at the oracle
 * price from two maxima, so leaving one side open returns the matching amount of
 * the other token for what the user typed (BFV4Curve.deposit caps it at uint128).
 */
const OPEN_SIDE = 2n ** 127n

type Side = 'base' | 'quote'

/** Every V4 pool, to pick one when the URL names no pair (or a pair without a pool). */
function PoolChooser({ pools }: { pools: V4Pool[] }) {
  return (
    <AutoColumn gap="12px" data-testid="v4-add-chooser">
      <span style={{ fontFamily: 'Inter', fontSize: 14, color: muted }}>Choose a pool to add liquidity to</span>
      {pools.map((pool) => (
        <PoolChoice key={pool.id} pool={pool} />
      ))}
    </AutoColumn>
  )
}

function PoolChoice({ pool }: { pool: V4Pool }) {
  const { base, quote } = useV4PoolTokens(pool)
  return (
    <Link
      to={`/add/${pool.base}/${pool.quote}?pool=${pool.id}`}
      className="no-underline flex items-center gap-3 px-4 py-3 bg-[#120F0D] border border-[#2F2823] hover:bg-[#2F2823] rounded-lg"
    >
      <DoubleCurrencyLogo currency0={base} currency1={quote} size={24} margin />
      <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: 16, color: '#FBFBFD' }}>
        {base?.symbol ?? '…'}/{quote?.symbol ?? '…'}
      </span>
    </Link>
  )
}

export default function V4AddLiquidity() {
  const { currencyIdA, currencyIdB } = useParams<{ currencyIdA?: string; currencyIdB?: string }>()
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const { account, chainId } = useActiveWeb3React()
  const deployment = getV4Deployment(chainId)
  const queryClient = useQueryClient()
  const expertMode = useIsExpertMode()
  const [allowedSlippage] = useUserSlippageTolerance()
  const deadline = useTransactionDeadline()
  const sendTransaction = useV4SendTransaction()

  // ---- which pool: ?pool=<id> when given (pool list / detail links), else the pair in the path.
  // ETH in the path means WETH: V4 pools hold the ERC-20 and the Router takes no native ETH.
  const tokenA = wrappedCurrency(useCurrency(currencyIdA) ?? undefined, chainId)
  const tokenB = wrappedCurrency(useCurrency(currencyIdB) ?? undefined, chainId)
  const { data: pools, isLoading: poolsLoading } = useV4Pools(chainId)
  const byId = useV4Pool(chainId, searchParams.get('pool') ?? undefined).pool
  const byTokens = useV4PoolForTokens(chainId, tokenA?.address, tokenB?.address).pool
  const pool = byId ?? byTokens
  const { base, quote } = useV4PoolTokens(pool)
  const usd = useV4UsdPrices(chainId, pool)

  // ---- amounts: the user types one side, the Lens returns the other at the oracle price
  const [{ side, typed }, setInput] = useState<{ side: Side; typed: string }>({ side: 'base', typed: '' })
  const typedToken = side === 'base' ? base : quote
  const typedRaw = useMemo(() => {
    const parsed = tryParseAmount(typed, typedToken)
    return parsed ? BigInt(parsed.raw.toString()) : undefined
  }, [typed, typedToken])
  const debouncedRaw = useDebounce(typedRaw, 300)
  const previewQuery = useV4AddPreview({
    chainId,
    pool,
    maxBase: debouncedRaw === undefined ? undefined : side === 'base' ? debouncedRaw : OPEN_SIDE,
    maxQuote: debouncedRaw === undefined ? undefined : side === 'quote' ? debouncedRaw : OPEN_SIDE,
  })
  const preview = previewQuery.data && typedRaw !== undefined && typedRaw === debouncedRaw ? previewQuery.data : undefined
  const previewing = !!pool && typedRaw !== undefined && !preview && !previewQuery.isError
  const baseIn = preview?.baseIn
  const quoteIn = preview?.quoteIn
  const tooSmall = !!preview && preview.shares === 0n

  // ---- balances, approvals (both tokens → Router), access
  const tokenList = useMemo(() => [base, quote], [base, quote])
  const tokenBalances = useTokenBalances(account ?? undefined, tokenList)
  const baseBalance = base ? tokenBalances[base.address] : undefined
  const quoteBalance = quote ? tokenBalances[quote.address] : undefined
  const amountOf = (token: Token | undefined, raw: bigint | undefined) =>
    token && raw !== undefined && raw > 0n ? new TokenAmount(token, raw.toString()) : undefined
  const baseAmount = useMemo(() => amountOf(base, baseIn), [base, baseIn])
  const quoteAmount = useMemo(() => amountOf(quote, quoteIn), [quote, quoteIn])
  const [approvalBase, approveBase] = useApproveCallback(baseAmount, deployment?.router)
  const [approvalQuote, approveQuote] = useApproveCallback(quoteAmount, deployment?.router)
  const { data: access, isLoading: accessLoading } = useV4DepositAccess(chainId, pool?.id, account)
  const gate = v4DepositGate(access)
  const blocked = !!account && !!access && !gate.allowed

  const baseSymbol = getTokenSymbol(base, chainId) ?? ''
  const quoteSymbol = getTokenSymbol(quote, chainId) ?? ''
  const short = (balance: TokenAmount | undefined, raw: bigint | undefined) =>
    !!balance && raw !== undefined && BigInt(balance.raw.toString()) < raw

  const error: string | undefined = !pool
    ? poolsLoading
      ? undefined
      : 'No V4 pool for this pair'
    : blocked
    ? gate.blockedBy === 'router'
      ? 'Deposits not enabled yet'
      : 'Private pool — no access'
    : typedRaw === undefined
    ? 'Enter an amount'
    : previewQuery.isError && !preview
    ? v4ErrorLabel(previewQuery.error) ?? 'Preview unavailable'
    : tooSmall
    ? 'Amount too small'
    : short(baseBalance, baseIn)
    ? `Insufficient ${baseSymbol} balance`
    : short(quoteBalance, quoteIn)
    ? `Insufficient ${quoteSymbol} balance`
    : undefined
  const isValid = !error && !!preview && !!account && gate.allowed

  // ---- confirm + send
  const [{ showConfirm, attemptingTxn, errorMessage, txHash }, setTxState] = useState<{
    showConfirm: boolean
    attemptingTxn: boolean
    errorMessage: string | undefined
    txHash: string | undefined
  }>({ showConfirm: false, attemptingTxn: false, errorMessage: undefined, txHash: undefined })

  const onAdd = useCallback(async () => {
    if (!deployment || !pool || !preview || !account) return
    setTxState({ showConfirm: true, attemptingTxn: true, errorMessage: undefined, txHash: undefined })
    try {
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
      const hash = await sendTransaction(
        tx,
        `Add ${toInputValue(preview.baseIn, base)} ${baseSymbol} and ${toInputValue(preview.quoteIn, quote)} ${quoteSymbol} on V4`,
      )
      setTxState({ showConfirm: true, attemptingTxn: false, errorMessage: undefined, txHash: hash })
    } catch (err) {
      if (isUserRejection(err)) {
        setTxState({ showConfirm: false, attemptingTxn: false, errorMessage: undefined, txHash: undefined })
        return
      }
      console.error('V4 add liquidity failed', err)
      setTxState({
        showConfirm: true,
        attemptingTxn: false,
        errorMessage: decodeContractError(err, 'Add liquidity failed. Please try again.') ?? 'Add liquidity failed. Please try again.',
        txHash: undefined,
      })
    }
  }, [deployment, pool, preview, account, queryClient, chainId, allowedSlippage, deadline, sendTransaction, base, quote, baseSymbol, quoteSymbol])

  const handleDismiss = useCallback(() => {
    setTxState((s) => ({ ...s, showConfirm: false, errorMessage: undefined }))
    if (txHash) setInput((s) => ({ ...s, typed: '' }))
  }, [txHash])

  // Choosing a token in a panel moves to that pair's page, like the V2/V3 screen.
  const handleSelect = useCallback(
    (which: Side, currency: Currency) => {
      const picked = wrappedCurrency(currency, chainId)
      const other = which === 'base' ? quote ?? tokenB : base ?? tokenA
      if (!picked) return
      if (!other || other.address === picked.address) navigate(`/add/${picked.address}`)
      else navigate(which === 'base' ? `/add/${picked.address}/${other.address}` : `/add/${other.address}/${picked.address}`)
    },
    [chainId, base, quote, tokenA, tokenB, navigate],
  )

  const poolShare =
    pool && preview && pool.lpSupply + preview.shares > 0n
      ? Number((preview.shares * 1_000_000n) / (pool.lpSupply + preview.shares)) / 10_000
      : undefined
  const depositUsd =
    usd.baseUsd !== undefined && usd.quoteUsd !== undefined && preview && pool
      ? (Number(preview.baseIn) / 10 ** pool.baseDecimals) * usd.baseUsd + (Number(preview.quoteIn) / 10 ** pool.quoteDecimals) * usd.quoteUsd
      : undefined

  const summary = preview && pool && (
    <AutoColumn gap="8px" data-testid="v4-add-summary">
      <DetailRow label="LP tokens you receive">{formatAmount(preview.shares, 18)}</DetailRow>
      <DetailRow label={`Minimum (${allowedSlippage / 100}% slippage)`}>
        {formatAmount(minAfterSlippage(preview.shares, allowedSlippage), 18)}
      </DetailRow>
      <DetailRow label="Share of pool">{poolShare === undefined ? '-' : `${poolShare < 0.01 ? '< 0.01' : poolShare.toFixed(2)}%`}</DetailRow>
      {depositUsd !== undefined && <DetailRow label="Deposit value">${depositUsd.toFixed(2)}</DetailRow>}
      <DetailRow label="Oracle update fee">{preview.update.fee === 0n ? 'Free' : `${formatEther(preview.update.fee)} ETH`}</DetailRow>
    </AutoColumn>
  )

  const needApprove = (state: ApprovalState) => state === ApprovalState.NOT_APPROVED || state === ApprovalState.PENDING
  const candidates = tokenA && tokenB ? (pools ?? []).filter((p) => p.id !== pool?.id) : pools ?? []

  return (
    <AppBody>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }} data-testid="v4-add">
        <AddRemoveTabs creating={false} adding={true} />

        <div className="flex flex-wrap justify-between items-center" style={{ gap: '16px' }}>
          {pool ? (
            <div className="flex items-center gap-3">
              <DoubleCurrencyLogo currency0={base} currency1={quote} size={24} margin />
              <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '20px', lineHeight: '30px', color: '#FBFBFD' }}>
                <DoubleCurrencySymbol currency0={base} currency1={quote} />
              </span>
              {access?.mode === V4_DEPOSIT_MODE.RESTRICTED && (
                <span className="px-2 py-0.5 rounded text-[12px]" style={{ background: '#2F2823', color: '#D8A072', fontFamily: 'Inter', fontWeight: 500 }}>
                  Private pool
                </span>
              )}
            </div>
          ) : (
            <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '20px', color: muted }}>
              {poolsLoading ? 'Loading pool...' : tokenA && tokenB ? 'No V4 pool for this pair' : 'Select a pool'}
            </span>
          )}
        </div>

        {!pool && !poolsLoading && (
          <>
            {tokenA && tokenB && (
              <V4Notice testId="v4-add-no-pool">
                There is no BrownFi V4 pool for this pair. V4 pools are created by registered curators, not from this screen.
              </V4Notice>
            )}
            {candidates.length > 0 ? (
              <PoolChooser pools={candidates} />
            ) : (
              <span style={{ fontFamily: 'Inter', fontSize: 14, color: muted }}>No V4 pool exists on this network yet.</span>
            )}
          </>
        )}

        {pool && (
          <Wrapper>
            <TransactionConfirmationModal
              isOpen={showConfirm}
              onDismiss={handleDismiss}
              attemptingTxn={attemptingTxn}
              hash={txHash}
              pendingText={`Supplying ${toInputValue(baseIn, base)} ${baseSymbol} and ${toInputValue(quoteIn, quote)} ${quoteSymbol}`}
              content={() =>
                errorMessage ? (
                  <TransactionErrorContent
                    message={errorMessage}
                    onDismiss={handleDismiss}
                    headerTitle="Add Liquidity"
                    failedTitle="Add liquidity failed"
                  />
                ) : (
                  <ConfirmationModalContent
                    title="You will receive"
                    onDismiss={handleDismiss}
                    topContent={() => (
                      <AutoColumn gap="12px" style={{ marginTop: 12 }}>
                        <span style={{ fontSize: 32, fontWeight: 600, color: 'white' }}>{formatAmount(preview?.shares, 18)}</span>
                        <span style={{ fontSize: 16, color: '#CFC7C1' }}>
                          {baseSymbol}/{quoteSymbol} V4 LP tokens
                        </span>
                        <span style={{ fontSize: 13, color: muted, lineHeight: '18px' }}>
                          The pool takes both tokens at the oracle price. Anything it does not use is returned in the same transaction.
                        </span>
                      </AutoColumn>
                    )}
                    bottomContent={() => (
                      <AutoColumn gap="16px">
                        <DetailRow label={`${baseSymbol} deposited (up to)`}>{toInputValue(baseIn, base)}</DetailRow>
                        <DetailRow label={`${quoteSymbol} deposited (up to)`}>{toInputValue(quoteIn, quote)}</DetailRow>
                        {summary}
                        <ButtonPrimary onClick={onAdd}>Confirm Supply</ButtonPrimary>
                      </AutoColumn>
                    )}
                  />
                )
              }
            />
            <AutoColumn gap="20px">
              {blocked && gate.message && <V4Notice testId="v4-add-access">{gate.message}</V4Notice>}
              <CurrencyInputPanel
                value={side === 'base' ? typed : toInputValue(baseIn, base)}
                onUserInput={(value) => setInput({ side: 'base', typed: value })}
                onMax={() => baseBalance && setInput({ side: 'base', typed: baseBalance.toExact() })}
                onCurrencySelect={(currency) => handleSelect('base', currency)}
                showMaxButton={!!baseBalance && baseBalance.greaterThan('0')}
                currency={base}
                id="add-liquidity-input-tokena"
                showCommonBases
                balanceUsdPrice={usd.baseUsd}
                loading={side === 'quote' && previewing}
              />
              <ColumnCenter>
                <Plus size="24" color="#fff" />
              </ColumnCenter>
              <CurrencyInputPanel
                value={side === 'quote' ? typed : toInputValue(quoteIn, quote)}
                onUserInput={(value) => setInput({ side: 'quote', typed: value })}
                onMax={() => quoteBalance && setInput({ side: 'quote', typed: quoteBalance.toExact() })}
                onCurrencySelect={(currency) => handleSelect('quote', currency)}
                showMaxButton={!!quoteBalance && quoteBalance.greaterThan('0')}
                currency={quote}
                id="add-liquidity-input-tokenb"
                showCommonBases
                balanceUsdPrice={usd.quoteUsd}
                loading={side === 'base' && previewing}
              />

              {summary}

              {!account ? (
                <ConnectWallet />
              ) : (
                <AutoColumn gap="md">
                  {isValid && (needApprove(approvalBase) || needApprove(approvalQuote)) && (
                    <RowBetween>
                      {approvalBase !== ApprovalState.APPROVED && (
                        <ButtonPrimary
                          onClick={approveBase}
                          disabled={approvalBase === ApprovalState.PENDING}
                          width={approvalQuote !== ApprovalState.APPROVED ? '48%' : '100%'}
                        >
                          {approvalBase === ApprovalState.PENDING ? <Dots>Approving {baseSymbol}</Dots> : 'Approve ' + baseSymbol}
                        </ButtonPrimary>
                      )}
                      {approvalQuote !== ApprovalState.APPROVED && (
                        <ButtonPrimary
                          onClick={approveQuote}
                          disabled={approvalQuote === ApprovalState.PENDING}
                          width={approvalBase !== ApprovalState.APPROVED ? '48%' : '100%'}
                        >
                          {approvalQuote === ApprovalState.PENDING ? <Dots>Approving {quoteSymbol}</Dots> : 'Approve ' + quoteSymbol}
                        </ButtonPrimary>
                      )}
                    </RowBetween>
                  )}
                  <ButtonError
                    onClick={() => (expertMode ? void onAdd() : setTxState({ showConfirm: true, attemptingTxn: false, errorMessage: undefined, txHash: undefined }))}
                    disabled={!isValid || approvalBase !== ApprovalState.APPROVED || approvalQuote !== ApprovalState.APPROVED}
                    error={!!error && typedRaw !== undefined}
                    data-testid="v4-add-submit"
                  >
                    {error ?? (previewing || accessLoading ? <Dots>Loading</Dots> : 'Supply')}
                  </ButtonError>
                </AutoColumn>
              )}
            </AutoColumn>
          </Wrapper>
        )}
      </div>
    </AppBody>
  )
}
