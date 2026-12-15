/**
 * The details of a BrownFi V4 route, in the components and type of the V2/V3
 * details (AdvancedSwapDetails / SwapModalHeader / SwapModalFooter): the rows below
 * the swap form, and the header + footer of the confirm modal.
 *
 * A V4 route is a Router quote, not an SDK Trade, so these read `route.v4`
 * (hooks/useV4SwapRoute). A value V4 cannot give is shown as "-".
 */
import { useContext, useState } from 'react'
import { Repeat } from 'react-feather'
import { ThemeContext } from 'styled-components'
import { formatEther } from 'viem'
import { ButtonError } from 'components/Button'
import { AutoColumn } from 'components/Column'
import QuestionHelper from 'components/QuestionHelper'
import { AutoRow, RowBetween, RowFixed } from 'components/Row'
import { useActiveWeb3React } from 'hooks'
import type { UnifiedRoute } from 'hooks/useBestSwapRoute'
import {
  formatV4ExecutionPrice,
  formatV4ImpactPercent,
  v4ImpactSeverity,
  type V4RouteDetails,
} from 'hooks/useV4SwapRoute'
import { v4RateToPercent } from 'lib/sdk/v4'
import { getNativeToken, getTokenSymbol } from 'utils'
import { SwapModalHeaderView } from './SwapModalHeader'
import { ErrorText, StyledBalanceMaxMini, SwapCallbackError } from './styleds'

const rowText = { fontFamily: 'Inter', fontSize: '14px', fontWeight: 500, color: '#C4B89A' } as const

function V4DetailRows({ details, route }: { details: V4RouteDetails; route: UnifiedRoute }) {
  const { chainId } = useActiveWeb3React()
  const { exactIn, limit, pool, quote, priceImpact } = details
  const oracleFee = quote.update.fee

  return (
    <AutoColumn gap="8px" style={{ padding: '0 0px' }} data-testid="v4-swap-details">
      <RowBetween>
        <RowFixed>
          <span style={rowText}>{exactIn ? 'Minimum received' : 'Maximum sold'}</span>
          <QuestionHelper text="Your transaction will revert if there is a large, unfavorable price movement before it is confirmed." />
        </RowFixed>
        <span style={rowText}>
          {limit.toSignificant(4)} {getTokenSymbol(limit.token, chainId)}
        </span>
      </RowBetween>
      <RowBetween>
        <RowFixed>
          <span style={rowText}>Price impact (incl. fee)</span>
          <QuestionHelper text="The difference between your trading price and the oracle price. On V4 it includes the pool fee." />
        </RowFixed>
        <ErrorText fontWeight={500} fontSize={14} severity={v4ImpactSeverity(priceImpact)}>
          {formatV4ImpactPercent(priceImpact)}
        </ErrorText>
      </RowBetween>
      <RowBetween>
        <RowFixed>
          <span style={rowText}>Pool fee</span>
          <QuestionHelper text="The pool's swap fee. The quoted amounts already include it." />
        </RowFixed>
        <span style={rowText}>{v4RateToPercent(pool.params.fee)}%</span>
      </RowBetween>
      <RowBetween>
        <RowFixed>
          <span style={rowText}>Oracle update fee</span>
          <QuestionHelper text="Paid with the swap to refresh the oracle prices the pool trades at." />
        </RowFixed>
        <span style={rowText}>
          {oracleFee === 0n ? 'Free' : `${formatEther(oracleFee)} ${chainId ? getNativeToken(chainId) : 'ETH'}`}
        </span>
      </RowBetween>
      <RowBetween>
        <RowFixed>
          <span style={rowText}>Route</span>
        </RowFixed>
        <span style={rowText}>{route.sourceName}</span>
      </RowBetween>
    </AutoColumn>
  )
}

/** Below the swap form — where AdvancedSwapDetailsDropdown sits for a V2/V3 trade. */
export function V4SwapDetails({ route }: { route: UnifiedRoute | null | undefined }) {
  if (!route?.v4) return null
  return (
    <div style={{ width: '100%', padding: '0' }}>
      <AutoColumn gap="0px" style={{ width: '100%' }}>
        <V4DetailRows details={route.v4} route={route} />
      </AutoColumn>
    </div>
  )
}

/** Confirm modal, top: the same amount cards as a V2/V3 trade. */
export function V4SwapModalHeader({ route, recipient }: { route: UnifiedRoute; recipient: string | null }) {
  const { chainId } = useActiveWeb3React()
  const theme = useContext(ThemeContext)
  const details = route.v4
  if (!details) return null
  const { inputAmount, outputAmount, limit, exactIn, priceImpact } = details

  return (
    <SwapModalHeaderView
      inputText={`${inputAmount.toSignificant(6)} ${getTokenSymbol(inputAmount.token, chainId)}`}
      inputCurrency={inputAmount.token}
      inputColor="white"
      outputText={`${outputAmount.toSignificant(6)} ${getTokenSymbol(outputAmount.token, chainId)}`}
      outputCurrency={outputAmount.token}
      outputColor={v4ImpactSeverity(priceImpact) > 2 ? theme.red1 : 'white'}
      exactIn={exactIn}
      boundText={`${limit.toSignificant(6)} ${getTokenSymbol(limit.token, chainId)}`}
      recipient={recipient}
      // The modal shows the quote snapshot taken when it opened; there is no newer one to accept.
      showAcceptChanges={false}
      onAcceptChanges={() => undefined}
    />
  )
}

/** Confirm modal, bottom: price, the V4 detail rows and the confirm button. */
export function V4SwapModalFooter({
  route,
  onConfirm,
  swapErrorMessage,
}: {
  route: UnifiedRoute
  onConfirm: () => void
  swapErrorMessage: string | undefined
}) {
  const { chainId } = useActiveWeb3React()
  const [showInverted, setShowInverted] = useState<boolean>(false)
  const details = route.v4
  if (!details) return null
  const severity = v4ImpactSeverity(details.priceImpact)

  return (
    <>
      <AutoColumn gap="8px">
        <RowBetween align="center" className="!mb-[4px]">
          <span style={rowText}>Price</span>
          <span style={{ ...rowText, display: 'flex', alignItems: 'center', textAlign: 'right', paddingLeft: '10px' }}>
            {formatV4ExecutionPrice(
              details,
              showInverted,
              getTokenSymbol(details.inputAmount.token, chainId) ?? '',
              getTokenSymbol(details.outputAmount.token, chainId) ?? '',
            )}
            <StyledBalanceMaxMini onClick={() => setShowInverted(!showInverted)}>
              <Repeat size={14} />
            </StyledBalanceMaxMini>
          </span>
        </RowBetween>
        <V4DetailRows details={details} route={route} />
      </AutoColumn>

      <AutoRow>
        <ButtonError onClick={onConfirm} error={severity > 2} style={{ margin: '10px 0 0 0' }} id="confirm-swap-or-send">
          <span style={{ fontFamily: 'Inter', fontSize: '16px', fontWeight: 500, color: '#FFFFFF' }}>
            {severity > 2 ? 'Swap Anyway' : 'Confirm Swap'}
          </span>
        </ButtonError>

        {swapErrorMessage ? <SwapCallbackError error={swapErrorMessage} /> : null}
      </AutoRow>
    </>
  )
}
