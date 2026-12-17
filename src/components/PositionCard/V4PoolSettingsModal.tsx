import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import type { Address, Hex } from 'viem'

import { ButtonPrimary } from 'components/Button'
import { Modal } from 'components/Modal'
import { Text } from 'components/Rebass'
import { RowBetween } from 'components/Row'
import { useToast } from 'containers/ToastProvider'
import { useActiveWeb3React } from 'hooks'
import { useV4Pools, useV4SendTransaction } from 'hooks/useV4'
import { createReadClient } from 'lib/sdk/rpc'
import {
  buildV4SetParamsTx,
  describeV4Error,
  fetchV4ParamContext,
  getV4Deployment,
  V4_PARAM_KEYS,
  v4ParamFromRaw,
  v4ParamToRaw,
  v4ParamUnit,
  v4ParamsChanged,
  validateV4Params,
  type V4ParamKey,
  type V4RawParams,
} from 'lib/sdk/v4'
import { CloseIcon } from 'theme/components'
import { shortenAddress } from 'utils'
import { decodeContractError } from 'utils/decodeContractError'
import { isUserRejection } from 'utils/zapErrors'

const LABELS: Record<V4ParamKey, string> = {
  kBase: 'kBase',
  kQuote: 'kQuote',
  lambda: 'lambda',
  fee: 'fee (%)',
  compress: 'compress',
  sellSpread: 'sellSpread',
  buySpread: 'buySpread',
  gamma: 'gamma',
  disThreshold: 'disThreshold',
  ammDisThreshold: 'ammDisThreshold',
  wLeg1: 'wLeg1',
}

type Inputs = Record<V4ParamKey, string>

const toInputs = (p: V4RawParams): Inputs =>
  Object.fromEntries(V4_PARAM_KEYS.map((k) => [k, v4ParamFromRaw(p[k], v4ParamUnit(k))])) as Inputs

type Props = {
  isOpen: boolean
  onDismiss: () => void
  chainId: number
  poolId: Hex
  pairLabel: string
}

/**
 * Curator parameter editor for a BrownFi V4 pool — the V4 counterpart of PairSettingsModal.
 * V4 has a single setter, Core.setParams(id, Params), so the whole set is saved in one
 * transaction (the V3 modal has one factory setter per row). Inputs are the RATE fractions
 * shown in the params strip (fee as a percent). Values are checked against the live
 * Config bounds before anything is signed, then the call is simulated (preflight) so a
 * contract-side rejection surfaces as a message instead of a failed transaction.
 */
export function V4PoolSettingsModal({ isOpen, onDismiss, chainId, poolId, pairLabel }: Props) {
  const { account, chainId: walletChainId } = useActiveWeb3React()
  const deployment = getV4Deployment(chainId)
  const { createToast } = useToast()
  const sendTransaction = useV4SendTransaction()

  const { data: pools } = useV4Pools(chainId)
  const pool = useMemo(() => pools?.find((p) => p.id.toLowerCase() === poolId.toLowerCase()), [pools, poolId])
  const current = useMemo<V4RawParams | undefined>(
    () => (pool ? (Object.fromEntries(V4_PARAM_KEYS.map((k) => [k, Number(pool.params[k])])) as V4RawParams) : undefined),
    [pool],
  )

  const { data: context } = useQuery({
    queryKey: ['v4', 'paramContext', chainId, pool?.oracleId, pool?.curator],
    queryFn: () => fetchV4ParamContext(createReadClient(chainId), deployment!, pool!.oracleId as Hex, pool!.curator as Address),
    enabled: isOpen && !!deployment && !!pool,
    staleTime: 30_000,
  })

  const [inputs, setInputs] = useState<Inputs | undefined>()
  useEffect(() => {
    if (isOpen && current && !inputs) setInputs(toInputs(current))
    if (!isOpen && inputs) setInputs(undefined)
  }, [isOpen, current, inputs])

  const parsed = useMemo(() => {
    if (!inputs) return undefined
    const out: Partial<V4RawParams> = {}
    const bad: V4ParamKey[] = []
    for (const k of V4_PARAM_KEYS) {
      const raw = v4ParamToRaw(inputs[k], v4ParamUnit(k))
      if (raw === null) bad.push(k)
      else out[k] = Number(raw)
    }
    return { params: out as V4RawParams, bad }
  }, [inputs])

  const errors = useMemo(() => {
    if (!parsed || !context) return {}
    const e = validateV4Params(parsed.params, current, {
      bounds: context.bounds,
      audited: context.audited,
      lastParamUpdate: pool?.lastParamUpdate,
      now: context.now,
    })
    for (const k of parsed.bad) e[k] = v4ParamUnit(k) === 'percent' ? 'Enter a percent with up to 6 decimals.' : 'Enter a number with up to 8 decimals.'
    return e
  }, [parsed, context, current, pool?.lastParamUpdate])

  const isCurator = !!account && !!pool && account.toLowerCase() === pool.curator.toLowerCase()
  const onChain = walletChainId === chainId
  const changed = !!parsed && !!current && parsed.bad.length === 0 && v4ParamsChanged(current, parsed.params)
  const hasErrors = Object.keys(errors).length > 0
  const [busy, setBusy] = useState(false)

  const blocker = !pool
    ? 'Loading pool…'
    : !context
      ? 'Loading bounds…'
      : !isCurator
        ? 'Only the pool curator can change parameters'
        : !context.curatorRegistered
          ? 'Curator is no longer registered'
          : !onChain
            ? 'Switch wallet to this chain'
            : hasErrors
              ? 'Fix the highlighted values'
              : !changed
                ? 'No changes'
                : undefined

  const save = async () => {
    if (blocker || !deployment || !parsed) return
    setBusy(true)
    try {
      await sendTransaction(buildV4SetParamsTx(deployment, poolId, parsed.params), `Set V4 parameters for ${pairLabel}`)
      createToast('Parameter update submitted', 'success')
      onDismiss()
    } catch (err) {
      console.error('V4 setParams failed', err)
      if (isUserRejection(err)) createToast('Transaction rejected in wallet', 'error')
      else {
        createToast(describeV4Error(err) ?? decodeContractError(err, 'Failed to send transaction') ?? 'Failed to send transaction', 'error')
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal isOpen={isOpen} onDismiss={onDismiss}>
      <div
        className="flex flex-col gap-4 p-4 text-white w-full max-h-[80vh] overflow-y-auto pair-settings-scroll"
        style={{ scrollbarWidth: 'none', msOverflowStyle: 'none' as any }}
        data-testid="v4-pool-settings"
      >
        <style>{`.pair-settings-scroll::-webkit-scrollbar { display: none; }`}</style>
        <RowBetween>
          <Text fontSize={18} fontWeight={600}>
            Pool settings — {pairLabel}
          </Text>
          <CloseIcon onClick={onDismiss} />
        </RowBetween>

        <Text fontSize={12} color="#b2ada9">
          Core.setParams — all parameters are saved together in one transaction.
          {pool && (
            <>
              {' '}Curator: <span title={pool.curator}>{shortenAddress(pool.curator)}</span>
              {account && !isCurator && ' (your wallet is not the curator)'}
            </>
          )}
        </Text>

        <div className="space-y-3">
          {V4_PARAM_KEYS.map((k) => (
            <div key={k}>
              <Text fontSize={12} color="#b2ada9" className="mb-1">
                {LABELS[k]}
                {current && <span className="ml-2 text-[#8A7D66]">current: {v4ParamFromRaw(current[k], v4ParamUnit(k))}</span>}
              </Text>
              <input
                value={inputs?.[k] ?? ''}
                onChange={(e) => {
                  const value = e.target.value.trim()
                  setInputs((prev) => (prev ? { ...prev, [k]: value } : prev))
                }}
                disabled={!inputs}
                className={`w-full bg-[#1d1c21] text-white px-3 py-2 border focus:outline-none ${errors[k] ? 'border-[#FD4040]' : 'border-[#3b3a41]'}`}
                inputMode="decimal"
                data-testid={`v4-param-${k}`}
              />
              {errors[k] && (
                <Text fontSize={12} color="#FD4040" className="mt-1">
                  {errors[k]}
                </Text>
              )}
            </div>
          ))}
        </div>

        {errors.form && (
          <Text fontSize={12} color="#FD4040">
            {errors.form}
          </Text>
        )}

        <ButtonPrimary onClick={save} disabled={!!blocker || busy} className="!py-2" data-testid="v4-param-save">
          {busy ? '...' : (blocker ?? 'Save parameters')}
        </ButtonPrimary>
      </div>
    </Modal>
  )
}
