import { useCallback, useState } from 'react'
import { isMobile } from 'react-device-detect'
import type { Token } from '@brownfi/sdk'
import { RemoveLiqudityCard } from 'components/Card'
import { AutoColumn } from 'components/Column'
import { CurrencyLogo } from 'components/CurrencyLogo'
import { Text } from 'components/Rebass'
import { RowBetween, RowFixed } from 'components/Row'
import { TransactionConfirmationModal, TransactionErrorContent } from 'components/TransactionConfirmationModal'
import { useActiveWeb3React } from 'hooks'
import { useV4Position, useV4SendTransaction } from 'hooks/useV4'
import { buildV4ClaimFeesTx, getV4Deployment, type V4Pool } from 'lib/sdk/v4'
import { MaxButton } from 'pages/Pool/styleds'
import { formatAmount } from 'pages/V4/helpers'
import { getTokenSymbol } from 'utils'
import { decodeContractError } from 'utils/decodeContractError'
import { isUserRejection } from 'utils/zapErrors'

const CLAIM_FAILED = 'Claim failed. Please try again.'

/**
 * LP fees waiting in the V4 Core for this wallet, with Core.claimFees. V2/V3 pools
 * compound fees into the reserves, so only V4 has this card; a removal pays the
 * same fees out in its own transaction.
 */
export function V4ClaimFeesCard({ pool, tokenA, tokenB }: { pool: V4Pool; tokenA?: Token; tokenB?: Token }) {
  const { account, chainId } = useActiveWeb3React()
  const { data: position } = useV4Position(chainId, pool, account)
  const sendTransaction = useV4SendTransaction()
  const [{ open, attempting, hash, failure }, setTx] = useState<{
    open: boolean
    attempting: boolean
    hash: string
    failure: string | undefined
  }>({ open: false, attempting: false, hash: '', failure: undefined })

  const [base, quote] = tokenA?.address.toLowerCase() === pool.base.toLowerCase() ? [tokenA, tokenB] : [tokenB, tokenA]
  const baseSymbol = getTokenSymbol(base, chainId) ?? ''
  const quoteSymbol = getTokenSymbol(quote, chainId) ?? ''
  const hasFees = !!position && (position.claimableBase > 0n || position.claimableQuote > 0n)

  const claim = useCallback(async () => {
    const deployment = getV4Deployment(chainId)
    if (!deployment) return
    setTx({ open: true, attempting: true, hash: '', failure: undefined })
    try {
      const sent = await sendTransaction(buildV4ClaimFeesTx(deployment, pool.id), `Claim ${baseSymbol}/${quoteSymbol} fees`)
      setTx({ open: true, attempting: false, hash: sent, failure: undefined })
    } catch (err) {
      if (isUserRejection(err)) return setTx({ open: false, attempting: false, hash: '', failure: undefined })
      console.error('V4 claim fees failed', err)
      setTx({ open: true, attempting: false, hash: '', failure: decodeContractError(err, CLAIM_FAILED) ?? CLAIM_FAILED })
    }
  }, [chainId, sendTransaction, pool.id, baseSymbol, quoteSymbol])

  const dismiss = useCallback(() => setTx({ open: false, attempting: false, hash: '', failure: undefined }), [])

  if (!account || !position) return null
  const rows = [
    { token: base, symbol: baseSymbol, raw: position.claimableBase, decimals: pool.baseDecimals, testId: 'v4-claimable-base' },
    { token: quote, symbol: quoteSymbol, raw: position.claimableQuote, decimals: pool.quoteDecimals, testId: 'v4-claimable-quote' },
  ]
  return (
    <RemoveLiqudityCard>
      <TransactionConfirmationModal
        isOpen={open}
        onDismiss={dismiss}
        attemptingTxn={attempting}
        hash={hash}
        content={() => (
          <TransactionErrorContent
            message={failure ?? CLAIM_FAILED}
            onDismiss={dismiss}
            headerTitle="Claim Fees"
            failedTitle="Claim failed"
          />
        )}
        pendingText={`Claiming ${baseSymbol}/${quoteSymbol} fees`}
        submittedText={`Claimed ${baseSymbol}/${quoteSymbol} fees`}
      />
      <AutoColumn gap="20px">
        <div className="flex flex-wrap justify-between gap-3">
          <Text fontWeight={500} color={'white'} fontSize={isMobile ? 16 : 18} fontFamily={'Inter'}>
            Unclaimed fees
          </Text>
          <MaxButton width="auto" onClick={claim} disabled={!hasFees} style={{ opacity: hasFees ? 1 : 0.5 }} data-testid="v4-claim">
            Claim fees
          </MaxButton>
        </div>
        <AutoColumn gap="10px">
          {rows.map(({ token, symbol, raw, decimals, testId }) => (
            <RowBetween key={testId}>
              <Text fontSize={24} fontWeight={500} color={'white'} data-testid={testId}>
                {formatAmount(raw, decimals, 8)}
              </Text>
              <RowFixed>
                <CurrencyLogo currency={token} style={{ marginRight: '12px' }} />
                <Text fontSize={24} fontWeight={500} color={'white'}>
                  {symbol}
                </Text>
              </RowFixed>
            </RowBetween>
          ))}
        </AutoColumn>
      </AutoColumn>
    </RemoveLiqudityCard>
  )
}
