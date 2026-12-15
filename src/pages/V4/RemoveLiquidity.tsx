import { useCallback, useState } from 'react'
import { isMobile } from 'react-device-detect'
import { ArrowDown } from 'react-feather'
import { useParams, useSearchParams } from 'react-router-dom'
import { ButtonError, ButtonPrimary } from 'components/Button'
import { RemoveLiqudityCard } from 'components/Card'
import { AutoColumn, ColumnCenter } from 'components/Column'
import ConnectWallet from 'components/ConnectWallet'
import { CurrencyLogo } from 'components/CurrencyLogo'
import { DoubleCurrencyLogo, DoubleCurrencySymbol } from 'components/DoubleLogo'
import { AddRemoveTabs } from 'components/NavigationTabs'
import NumericInput from 'components/NumericInput'
import { Text } from 'components/Rebass'
import { RowBetween, RowFixed } from 'components/Row'
import Slider from 'components/Slider'
import {
  ConfirmationModalContent,
  TransactionConfirmationModal,
  TransactionErrorContent,
} from 'components/TransactionConfirmationModal'
import { useActiveWeb3React } from 'hooks'
import { useCurrency } from 'hooks/Tokens'
import useTransactionDeadline from 'hooks/useTransactionDeadline'
import { useV4Pool, useV4PoolForTokens, useV4Pools, useV4Position, useV4SendTransaction } from 'hooks/useV4'
import {
  buildV4ClaimFeesTx,
  buildV4RemoveLiquidityTx,
  getV4Deployment,
  minAfterSlippage,
  v4RemovePreview,
  v4SharesForPercent,
} from 'lib/sdk/v4'
import { AppBody } from 'pages/AppBody'
import { Dots, MaxButton, Wrapper } from 'pages/Pool/styleds'
import { useUserSlippageTolerance } from 'state/user/hooks'
import { getTokenSymbol } from 'utils'
import { decodeContractError } from 'utils/decodeContractError'
import { wrappedCurrency } from 'utils/wrappedCurrency'
import { isUserRejection } from 'utils/zapErrors'
import { deadlineOf, formatAmount, muted, toInputValue, useV4PoolTokens } from './helpers'
import { DetailRow, V4Notice } from './shared'

/**
 * Remove liquidity and claim fees on V4. Both go straight to the Core: a removal is
 * a pro-rata cut of the reserves, so it needs no oracle price, no Pyth update and
 * no value — and no LP-token approval, because the Core burns the shares itself.
 * A removal also pays the position's pending LP fees.
 */
export default function V4RemoveLiquidity() {
  const { currencyIdA, currencyIdB } = useParams<{ currencyIdA: string; currencyIdB: string }>()
  const [searchParams] = useSearchParams()
  const { account, chainId } = useActiveWeb3React()
  const deployment = getV4Deployment(chainId)
  const [allowedSlippage] = useUserSlippageTolerance()
  const deadline = useTransactionDeadline()
  const sendTransaction = useV4SendTransaction()

  const tokenA = wrappedCurrency(useCurrency(currencyIdA) ?? undefined, chainId)
  const tokenB = wrappedCurrency(useCurrency(currencyIdB) ?? undefined, chainId)
  const { isLoading: poolsLoading } = useV4Pools(chainId)
  const byId = useV4Pool(chainId, searchParams.get('pool') ?? undefined).pool
  const byTokens = useV4PoolForTokens(chainId, tokenA?.address, tokenB?.address).pool
  const pool = byId ?? byTokens
  const { base, quote } = useV4PoolTokens(pool)
  const { data: position, isLoading: positionLoading } = useV4Position(chainId, pool, account)

  const [percent, setPercent] = useState(0)
  const shares = position ? v4SharesForPercent(position.shares, percent) : 0n
  const receive = pool ? v4RemovePreview(pool, shares) : { base: 0n, quote: 0n }
  const hasFees = !!position && (position.claimableBase > 0n || position.claimableQuote > 0n)
  const baseSymbol = getTokenSymbol(base, chainId) ?? ''
  const quoteSymbol = getTokenSymbol(quote, chainId) ?? ''

  const error: string | undefined = !pool
    ? poolsLoading
      ? undefined
      : 'No V4 pool for this pair'
    : !position
    ? undefined
    : position.shares === 0n
    ? 'No liquidity to remove'
    : shares === 0n
    ? 'Enter an amount'
    : undefined
  const isValid = !!pool && !!position && shares > 0n

  const [{ showConfirm, attemptingTxn, errorMessage, txHash, action }, setTxState] = useState<{
    showConfirm: boolean
    attemptingTxn: boolean
    errorMessage: string | undefined
    txHash: string | undefined
    action: 'remove' | 'claim'
  }>({ showConfirm: false, attemptingTxn: false, errorMessage: undefined, txHash: undefined, action: 'remove' })

  const run = useCallback(
    async (which: 'remove' | 'claim') => {
      if (!deployment || !pool || !account) return
      setTxState({ showConfirm: true, attemptingTxn: true, errorMessage: undefined, txHash: undefined, action: which })
      try {
        const hash =
          which === 'claim'
            ? await sendTransaction(buildV4ClaimFeesTx(deployment, pool.id), `Claim ${baseSymbol}/${quoteSymbol} V4 fees`)
            : await sendTransaction(
                buildV4RemoveLiquidityTx(deployment, {
                  poolId: pool.id,
                  shares,
                  expectedBase: receive.base,
                  expectedQuote: receive.quote,
                  slippageBps: allowedSlippage,
                  deadline: deadlineOf(deadline),
                }),
                `Remove ${toInputValue(receive.base, base)} ${baseSymbol} and ${toInputValue(receive.quote, quote)} ${quoteSymbol} on V4`,
              )
        setTxState({ showConfirm: true, attemptingTxn: false, errorMessage: undefined, txHash: hash, action: which })
      } catch (err) {
        if (isUserRejection(err)) {
          setTxState({ showConfirm: false, attemptingTxn: false, errorMessage: undefined, txHash: undefined, action: which })
          return
        }
        console.error(`V4 ${which} failed`, err)
        const fallback = which === 'claim' ? 'Claim failed. Please try again.' : 'Remove liquidity failed. Please try again.'
        setTxState({
          showConfirm: true,
          attemptingTxn: false,
          errorMessage: decodeContractError(err, fallback) ?? fallback,
          txHash: undefined,
          action: which,
        })
      }
    },
    [deployment, pool, account, sendTransaction, baseSymbol, quoteSymbol, shares, receive.base, receive.quote, allowedSlippage, deadline, base, quote],
  )

  const handleDismiss = useCallback(() => {
    setTxState((s) => ({ ...s, showConfirm: false, errorMessage: undefined }))
    if (txHash) setPercent(0)
  }, [txHash])

  const title = action === 'claim' ? 'Claim Fees' : 'Remove Liquidity'
  const feeLines = position && pool && (
    <>
      <DetailRow label={`Unclaimed ${baseSymbol} fees`} testId="v4-claimable-base">
        {formatAmount(position.claimableBase, pool.baseDecimals, 8)}
      </DetailRow>
      <DetailRow label={`Unclaimed ${quoteSymbol} fees`} testId="v4-claimable-quote">
        {formatAmount(position.claimableQuote, pool.quoteDecimals, 8)}
      </DetailRow>
    </>
  )

  return (
    <AppBody>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }} data-testid="v4-remove">
        <AddRemoveTabs creating={false} adding={false} />
        <div className="flex items-center gap-3">
          {pool ? (
            <>
              <DoubleCurrencyLogo currency0={base} currency1={quote} size={24} margin />
              <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '20px', lineHeight: '30px', color: '#FBFBFD' }}>
                <DoubleCurrencySymbol currency0={base} currency1={quote} />
              </span>
            </>
          ) : (
            <span style={{ fontFamily: 'Inter', fontWeight: 600, fontSize: '20px', color: muted }}>
              {poolsLoading ? 'Loading pool...' : 'No V4 pool for this pair'}
            </span>
          )}
        </div>

        {pool && (
          <Wrapper>
            <TransactionConfirmationModal
              isOpen={showConfirm}
              onDismiss={handleDismiss}
              attemptingTxn={attemptingTxn}
              hash={txHash}
              pendingText={
                action === 'claim'
                  ? `Claiming ${baseSymbol}/${quoteSymbol} fees`
                  : `Removing ${toInputValue(receive.base, base)} ${baseSymbol} and ${toInputValue(receive.quote, quote)} ${quoteSymbol}`
              }
              content={() =>
                errorMessage ? (
                  <TransactionErrorContent
                    message={errorMessage}
                    onDismiss={handleDismiss}
                    headerTitle={title}
                    failedTitle={action === 'claim' ? 'Claim failed' : 'Remove liquidity failed'}
                  />
                ) : (
                  <ConfirmationModalContent
                    title="You will receive"
                    onDismiss={handleDismiss}
                    topContent={() => (
                      <AutoColumn gap="12px" style={{ marginTop: 12 }}>
                        <RowBetween>
                          <span style={{ fontSize: 24, fontWeight: 500, color: 'white' }}>{toInputValue(receive.base, base)}</span>
                          <span style={{ fontSize: 24, fontWeight: 500, color: 'white' }}>{baseSymbol}</span>
                        </RowBetween>
                        <RowBetween>
                          <span style={{ fontSize: 24, fontWeight: 500, color: 'white' }}>{toInputValue(receive.quote, quote)}</span>
                          <span style={{ fontSize: 24, fontWeight: 500, color: 'white' }}>{quoteSymbol}</span>
                        </RowBetween>
                      </AutoColumn>
                    )}
                    bottomContent={() => (
                      <AutoColumn gap="12px">
                        <DetailRow label="LP tokens burned">{formatAmount(shares, 18)}</DetailRow>
                        <DetailRow label={`Minimum ${baseSymbol} (${allowedSlippage / 100}% slippage)`}>
                          {toInputValue(minAfterSlippage(receive.base, allowedSlippage), base)}
                        </DetailRow>
                        <DetailRow label={`Minimum ${quoteSymbol} (${allowedSlippage / 100}% slippage)`}>
                          {toInputValue(minAfterSlippage(receive.quote, allowedSlippage), quote)}
                        </DetailRow>
                        {hasFees && feeLines}
                        <ButtonPrimary onClick={() => run('remove')}>Confirm</ButtonPrimary>
                      </AutoColumn>
                    )}
                  />
                )
              }
            />

            <AutoColumn gap="20px">
              <RemoveLiqudityCard>
                <AutoColumn gap="20px">
                  <RowBetween>
                    <Text fontWeight={500} color="white" fontSize={isMobile ? 16 : 18} fontFamily="Inter">
                      Amount
                    </Text>
                    <span style={{ fontFamily: 'Inter', fontSize: 14, color: '#CFC7C1' }} data-testid="v4-remove-lp-balance">
                      Your LP tokens: {positionLoading && account ? '…' : formatAmount(position?.shares ?? 0n, 18)}
                    </span>
                  </RowBetween>
                  <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                    <NumericInput
                      value={percent}
                      onChange={(value) => setPercent(Math.min(100, Math.max(0, Number(value) || 0)))}
                      decimalScale={0}
                      min={0}
                      max={100}
                      suffix="%"
                      style={{ fontSize: 32, fontWeight: 600 }}
                    />
                    <div className="flex items-center gap-2 sm:gap-3">
                      {[25, 50, 75, 100].map((p) => (
                        <MaxButton key={p} onClick={() => setPercent(p)} width="auto">
                          {p === 100 ? 'Max' : `${p}%`}
                        </MaxButton>
                      ))}
                    </div>
                  </div>
                  <Slider value={percent} onChange={setPercent} />
                </AutoColumn>
              </RemoveLiqudityCard>

              <ColumnCenter>
                <ArrowDown size="20" color="#fff" />
              </ColumnCenter>

              <RemoveLiqudityCard>
                <AutoColumn gap="20px">
                  <Text fontWeight={500} color="white" fontSize={isMobile ? 16 : 18} fontFamily="Inter">
                    Receive
                  </Text>
                  <AutoColumn gap="10px">
                    {[
                      { token: base, raw: receive.base, symbol: baseSymbol, id: 'remove-liquidity-tokena-symbol' },
                      { token: quote, raw: receive.quote, symbol: quoteSymbol, id: 'remove-liquidity-tokenb-symbol' },
                    ].map(({ token, raw, symbol, id }) => (
                      <RowBetween key={id}>
                        <Text fontSize={24} fontWeight={500} color="white">
                          {shares > 0n ? toInputValue(raw, token) : '-'}
                        </Text>
                        <RowFixed>
                          <CurrencyLogo currency={token} style={{ marginRight: '12px' }} />
                          <Text fontSize={24} fontWeight={500} id={id} color="white">
                            {symbol}
                          </Text>
                        </RowFixed>
                      </RowBetween>
                    ))}
                  </AutoColumn>
                </AutoColumn>
              </RemoveLiqudityCard>

              {account && position && (
                <RemoveLiqudityCard>
                  <AutoColumn gap="12px">
                    <RowBetween>
                      <Text fontWeight={500} color="white" fontSize={isMobile ? 16 : 18} fontFamily="Inter">
                        Unclaimed fees
                      </Text>
                      <MaxButton width="auto" onClick={() => run('claim')} disabled={!hasFees} style={{ opacity: hasFees ? 1 : 0.5 }} data-testid="v4-claim">
                        Claim fees
                      </MaxButton>
                    </RowBetween>
                    {feeLines}
                    <span style={{ fontFamily: 'Inter', fontSize: 13, color: muted }}>
                      Removing liquidity also pays out these fees in the same transaction.
                    </span>
                  </AutoColumn>
                </RemoveLiqudityCard>
              )}

              {!account ? (
                <ConnectWallet />
              ) : (
                <ButtonError
                  onClick={() => setTxState({ showConfirm: true, attemptingTxn: false, errorMessage: undefined, txHash: undefined, action: 'remove' })}
                  disabled={!isValid}
                  error={!!error && percent > 0}
                  fontWeight={500}
                  fontSize={16}
                  data-testid="v4-remove-submit"
                >
                  {error ?? (positionLoading ? <Dots>Loading</Dots> : 'Remove')}
                </ButtonError>
              )}
              <V4Notice>
                No approval step: BrownFi V4 burns your LP tokens directly when you remove. You receive both tokens of the pool
                (WETH stays WETH).
              </V4Notice>
            </AutoColumn>
          </Wrapper>
        )}
      </div>
    </AppBody>
  )
}
