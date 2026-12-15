import dayjs from 'dayjs'
import { isV3Like } from '@brownfi/sdk'
import { isV4 } from 'lib/sdk/constants/addresses'
import { Pair } from '@brownfi/sdk'
import { BigNumber } from '@ethersproject/bignumber'
import { useActiveWeb3React } from 'hooks'
import { useCallback, useEffect, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useSingleCallResult } from 'state/multicall/hooks'
import type { PairStats } from 'components/PositionCard/usePoolStats'
import { usePairV2Contract } from './useContract'
import { useStorageCache } from './useStorageCache'
import { useVersion } from './useVersion'

const Q64_DENOMINATOR = BigNumber.from(2).pow(64)
const PROTOCOL_FEE_DENOMINATOR = BigNumber.from(10).pow(8)
const NORMALIZE_SCALE = BigNumber.from(10).pow(6)

const normalizeByDenominator = (value: BigNumber | number | undefined, denominator: BigNumber) => {
  if (value === undefined || value === null) return undefined
  const bn = typeof value === 'number' ? BigNumber.from(value) : value
  const scaled = bn.mul(NORMALIZE_SCALE).div(denominator)
  return scaled.toNumber() / NORMALIZE_SCALE.toNumber()
}

type Props = {
  pair: Pair
  // Indexer-sourced stats for this pair. When present and populated, every
  // dev-param is read straight from here — no RPC fires. The pool list and
  // pool detail both already fetch this via GraphQL, so the cards on screen
  // get fresh values on each F5 with a single backend call instead of N
  // (one per pool) on-chain reads.
  pairStats?: PairStats
  enabled?: boolean
}

export const useDevStats = ({ pair, pairStats, enabled = true }: Props) => {
  const { chainId } = useActiveWeb3React()
  const { version } = useVersion({ chainId })

  // Indexer-first projection. Returns undefined when pairStats is absent
  // (pair newly deployed, indexer down, caller didn't pass it) so the RPC
  // fallback kicks in. Format matches the RPC path: lambda/kappa already
  // normalized to decimal fractions; fee is a fraction (e.g. 0.0005 = 0.05%).
  // A BrownFi V4 pool has none of these V2/V3 parameters (its own are on
  // pairStats.v4 and rendered by components/pool/V4Params). `version` above is the
  // APP chain's, so without this guard a V4 pool opened while the app is on a V3
  // chain would be projected onto the V3 names and read from the wrong factory.
  const isV4Pool = isV4(pair.version)
  const fromIndexer = useMemo(() => {
    if (!pairStats || isV4Pool) return undefined
    if (isV3Like(version)) {
      if (pairStats.lambda === undefined && pairStats.kB === undefined) return undefined
      return {
        lambda: pairStats.lambda,
        kappa: pairStats.kB, // legacy alias
        kB: pairStats.kB,
        kQ: pairStats.kQ,
        fee: pairStats.fee,
        feeSplit: pairStats.feeSplit,
        protocolFee: 0,
        compress: pairStats.compress,
        sSell: pairStats.sSell,
        sBuy: pairStats.sBuy,
        fixS: pairStats.fixS,
        disThreshold: pairStats.disThreshold,
        sBound: pairStats.sBound,
        pythWeight: pairStats.pythWeight,
        gamma: pairStats.gamma,
      }
    }
    if (version === 2) {
      if (pairStats.lambda === undefined && pairStats.k === undefined) return undefined
      return {
        lambda: pairStats.lambda,
        kappa: pairStats.k,
        fee: pairStats.fee,
        protocolFee: pairStats.protocolFee,
        feeSplit: 0,
      }
    }
    return undefined
  }, [pairStats, version, isV4Pool])

  // The indexer is only trusted while it is CURRENT. `updatedAt` is a chain-wide
  // batch stamp, so a stale one means the whole indexer stopped — and config is
  // exactly where that hurts: an admin sets a parameter, the write lands on-chain,
  // and the panel keeps echoing the pre-write value from the dead indexer, so the
  // write looks like it failed and gets retried. Seen on Robinhood 2026-10-21: fee
  // was 1 bip on-chain while the indexer (3.6 days behind) still said 3 bips.
  // Same 2-hour rule usePoolStats already applies to its own indexer values, so a
  // healthy indexer still serves the whole pool list from one GraphQL request and
  // no extra RPC fires.
  const INDEXER_MAX_AGE_MINUTES = 120
  const indexerIsFresh = useMemo(() => {
    if (!pairStats) return false
    if (!pairStats.updatedAt) return true // no stamp to judge by — keep prior behavior
    return dayjs().diff(dayjs.unix(pairStats.updatedAt), 'minute') < INDEXER_MAX_AGE_MINUTES
  }, [pairStats])

  const hasIndexerData = fromIndexer !== undefined && indexerIsFresh

  // All params start undefined so the UI skips them on first load instead of
  // flashing zeros (the previous lambda:0 / kappa:0 / fee:0 placeholders
  // rendered as visible "3 values" before the RPC resolved, then jumped to
  // the full V3 set — looked broken). Consumers must guard each field.
  // cacheTime bumped to 5 min so navigations within that window are flicker-
  // free; a refetch still fires silently in the background past expiry.
  const { get: getDevStats, save: saveDevStats } = useStorageCache({
    key: ['devStats', 'v3shape', pair.liquidityToken.address, `v${version}`].join('-'),
    initValue: {
      lambda: undefined as number | undefined,
      kappa: undefined as number | undefined,
      fee: undefined as number | undefined,
      protocolFee: undefined as number | undefined,
      feeSplit: undefined as number | undefined,
      kB: undefined as number | undefined,
      kQ: undefined as number | undefined,
      compress: undefined as number | undefined,
      sSell: undefined as number | undefined,
      sBuy: undefined as number | undefined,
      fixS: undefined as number | undefined,
      disThreshold: undefined as number | undefined,
      sBound: undefined as number | undefined,
      pythWeight: undefined as number | undefined,
      gamma: undefined as number | undefined,
    },
    cacheTime: 5 * 60,
  })

  // V2: read from pair contract directly. Multicall stays enabled whenever
  // the contract is available — stale-while-revalidate, not cache-gated. The
  // localStorage value is what renders right now (set via getDevStats below);
  // multicall fires in the background and the V2 useEffect updates the cache
  // when fresh values arrive. This way an admin's setLambdaOfPair / etc. is
  // picked up on the next F5, not on the next cache expiry.
  const pairContract = usePairV2Contract(pair.liquidityToken.address)
  const v2Contract = enabled && version === 2 && !isV4Pool ? pairContract : null
  const v2Disabled = !v2Contract || hasIndexerData

  const lambdaCall = useSingleCallResult(v2Contract, 'lambda', undefined, { disabled: v2Disabled })
  const kappaCall = useSingleCallResult(v2Contract, 'k', undefined, { disabled: v2Disabled })
  const feeCall = useSingleCallResult(v2Contract, 'fee', undefined, { disabled: v2Disabled })
  const protocolFeeCall = useSingleCallResult(v2Contract, 'protocolFee', undefined, { disabled: v2Disabled })

  // V3: read from PairConfig contract via viem
  useQuery({
    queryKey: ['v3DevStats', chainId, pair.liquidityToken.address, `v${version}`],
    queryFn: async () => {
      const { readV3PairConfig, fromQ64, fromPrec } = await import('utils/v3Config')
      // Resolves the factory for the pool's own version.
      const config = await readV3PairConfig(chainId, version, pair.liquidityToken.address)
      if (!config) return null

      const kB = fromQ64(config.kB)
      const kQ = fromQ64(config.kQ)
      const lambda = fromQ64(config.lambda)
      const kappa = kB // legacy alias; existing UI reads `kappa`
      const fee = fromPrec(config.fee)
      const feeSplit = fromPrec(config.feeSplit)
      const compress = fromPrec(config.compress)
      const sSell = fromPrec(config.sSell)
      const sBuy = fromPrec(config.sBuy)
      const fixS = fromPrec(config.fixS)
      const disThreshold = fromPrec(config.disThreshold)
      const sBound = fromPrec(config.sBound)
      const pythWeight = fromPrec(config.pythWeight)
      const gamma = fromPrec(config.gamma)

      const next = {
        lambda, kappa, fee, protocolFee: 0, feeSplit,
        kB, kQ, compress, sSell, sBuy, fixS, disThreshold, sBound, pythWeight, gamma,
      }
      saveDevStats(next)
      return next
    },
    // Fallback only — fires when the indexer hasn't shipped this pair yet
    // (just deployed, or backend down). When pairStats is healthy this stays
    // disabled and the entire pool list runs on a single GraphQL request.
    enabled: enabled && isV3Like(version) && !hasIndexerData && !isV4Pool,
    staleTime: 5 * 60 * 1000,
  })

  const stableSave = useCallback(
    (data: { lambda: number; kappa: number; fee: number; protocolFee: number; feeSplit: number }) => saveDevStats(data),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pair.liquidityToken.address],
  )

  // V2 effect: save when multicall results arrive. Skipped when indexer data
  // is in use — there's nothing to save (we render fromIndexer directly).
  useEffect(() => {
    if (version !== 2 || !v2Contract || hasIndexerData) return

    const lambda = normalizeByDenominator(lambdaCall.result?.[0], Q64_DENOMINATOR)
    const kappa = normalizeByDenominator(kappaCall.result?.[0], Q64_DENOMINATOR)
    const fee = normalizeByDenominator(feeCall.result?.[0], PROTOCOL_FEE_DENOMINATOR)
    const protocolFee = normalizeByDenominator(protocolFeeCall.result?.[0], PROTOCOL_FEE_DENOMINATOR)

    if (lambda === undefined || kappa === undefined || fee === undefined || protocolFee === undefined) return

    stableSave({ lambda, kappa, fee, protocolFee, feeSplit: 0 })
  }, [version, v2Contract, hasIndexerData, lambdaCall.result, kappaCall.result, feeCall.result, protocolFeeCall.result, stableSave])

  // Stale indexer → fall through to the on-chain values the query above fetched
  // (cached in storage), rather than rendering the stale projection.
  return (hasIndexerData ? fromIndexer : undefined) ?? getDevStats()
}
