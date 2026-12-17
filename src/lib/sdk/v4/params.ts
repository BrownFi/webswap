import { encodeFunctionData, type Address, type Hex, type PublicClient } from 'viem'
import { configAbi, coreAbi } from './abis'
import type { V4Deployment } from './addresses'
import type { V4TxRequest } from './tx'

/**
 * Curator parameter edits for a BrownFi V4 pool (BFV4Core.setParams).
 *
 * Every rule below mirrors the contracts (brownfi-v4 contracts/src/g1):
 *   - BFV4Config.validateParams: kBase/kQuote in [minK, maxK], fee in [minFee, maxFee],
 *     gamma >= minGamma, disThreshold <= maxDisThreshold.
 *   - BFV4Oracle.validateParams: the RATE-scaled ceilings, 2·lambda <= min(kBase, kQuote),
 *     ceil(compress·disThreshold / RATE) + buySpread < RATE, and (unaudited readers)
 *     compress >= RATE - wLeg1.
 *   - BFV4Config.validateParamChange: minInterval since the last update, and each nonzero
 *     parameter may move at most maxStep / RATE of its current value per update.
 * The oracle-dependent checks (spread >= oracle lag, the AMM-leg inequality) need the
 * oracle descriptor; they are left to the pre-send simulation.
 */

export const V4_RATE = 100_000_000n

/** BFV4Types.Params, in the order the struct (and setParams) encodes them. */
export const V4_PARAM_KEYS = [
  'kBase',
  'kQuote',
  'lambda',
  'fee',
  'compress',
  'sellSpread',
  'buySpread',
  'gamma',
  'disThreshold',
  'ammDisThreshold',
  'wLeg1',
] as const

export type V4ParamKey = (typeof V4_PARAM_KEYS)[number]
export type V4RawParams = Record<V4ParamKey, number>

/** How a parameter is typed in the modal: the RATE fraction itself, or fee as a percent. */
export type V4ParamUnit = 'rate' | 'percent'
export const v4ParamUnit = (key: V4ParamKey): V4ParamUnit => (key === 'fee' ? 'percent' : 'rate')

/** BFV4Config.Bounds (public getter, tuple order). */
export interface V4ParamBounds {
  minK: number
  maxK: number
  minFee: number
  maxFee: number
  minGamma: number
  maxDisThreshold: number
  maxStep: number
  minInterval: bigint
}

/** What the validator needs besides the two parameter sets. */
export interface V4ParamContext {
  bounds: V4ParamBounds
  /** Config.oracleEligibility(oracleId).allReadersAudited. Unknown → treated as unaudited (stricter). */
  audited?: boolean
  /** PoolView.lastParamUpdate (unix seconds). */
  lastParamUpdate?: bigint
  /** Current unix seconds. */
  now?: bigint
}

const UINT32_MAX = 4_294_967_295n
const DECIMALS: Record<V4ParamUnit, number> = { rate: 8, percent: 6 }

/**
 * Exact decimal string → raw uint32 (RATE = 1e8). `rate` takes the fraction (0.3 → 30000000),
 * `percent` takes a percent (0.3 → 300000). No float math, so 0.29 is exactly 29000000.
 * Returns null for anything that is not a plain non-negative decimal or does not land on an
 * integer raw value.
 */
export function v4ParamToRaw(input: string, unit: V4ParamUnit): bigint | null {
  const s = (input ?? '').trim()
  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return null
  const [intPart = '', frac = ''] = s.split('.')
  const decimals = DECIMALS[unit]
  if (frac.length > decimals && /[1-9]/.test(frac.slice(decimals))) return null
  const raw = BigInt(intPart || '0') * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0').slice(0, decimals) || '0')
  return raw
}

/** Raw uint32 → the decimal string the modal shows (trailing zeros trimmed). */
export function v4ParamFromRaw(raw: number | bigint, unit: V4ParamUnit): string {
  const decimals = DECIMALS[unit]
  const value = BigInt(raw)
  const scale = 10n ** BigInt(decimals)
  const int = value / scale
  const frac = (value % scale).toString().padStart(decimals, '0').replace(/0+$/, '')
  return frac ? `${int}.${frac}` : int.toString()
}

const show = (key: V4ParamKey, raw: number | bigint) =>
  `${v4ParamFromRaw(raw, v4ParamUnit(key))}${v4ParamUnit(key) === 'percent' ? '%' : ''}`

export type V4ParamErrors = Partial<Record<V4ParamKey | 'form', string>>

/** Per-field messages for a candidate parameter set. Empty object = passes every static rule. */
export function validateV4Params(next: V4RawParams, prev: V4RawParams | undefined, ctx: V4ParamContext): V4ParamErrors {
  const errors: V4ParamErrors = {}
  const RATE = Number(V4_RATE)
  const b = ctx.bounds
  const set = (key: V4ParamKey | 'form', msg: string) => {
    if (!errors[key]) errors[key] = msg
  }

  for (const key of V4_PARAM_KEYS) {
    const v = next[key]
    if (!Number.isInteger(v) || v < 0 || BigInt(v) > UINT32_MAX) set(key, 'Enter a valid number.')
  }

  // BFV4Config.validateParams + BFV4Oracle.validateParams
  for (const key of ['kBase', 'kQuote'] as const) {
    const lo = Math.max(b.minK, 1)
    const hi = Math.min(b.maxK, 2 * RATE)
    if (next[key] < lo || next[key] > hi) set(key, `Must be between ${show(key, lo)} and ${show(key, hi)}.`)
  }
  if (2 * next.lambda > Math.min(next.kBase, next.kQuote)) {
    set('lambda', `Must be at most half of min(kBase, kQuote) = ${show('lambda', Math.floor(Math.min(next.kBase, next.kQuote) / 2))}.`)
  }
  {
    const hi = Math.min(b.maxFee, RATE)
    if (next.fee < b.minFee || next.fee > hi) set('fee', `Must be between ${show('fee', b.minFee)} and ${show('fee', hi)}.`)
  }
  for (const key of ['compress', 'sellSpread', 'buySpread', 'wLeg1'] as const) {
    if (next[key] > RATE) set(key, `Must be at most ${show(key, RATE)}.`)
  }
  if (next.ammDisThreshold >= RATE) set('ammDisThreshold', `Must be below ${show('ammDisThreshold', RATE)}.`)
  {
    const lo = Math.max(b.minGamma, 1)
    if (next.gamma < lo || next.gamma > RATE) set('gamma', `Must be between ${show('gamma', lo)} and ${show('gamma', RATE)}.`)
  }
  {
    const hi = Math.min(b.maxDisThreshold, RATE)
    if (next.disThreshold < 1 || next.disThreshold > hi) {
      set('disThreshold', `Must be between ${show('disThreshold', 1)} and ${show('disThreshold', hi)}.`)
    }
  }
  if (Math.ceil((next.compress * next.disThreshold) / RATE) + next.buySpread >= RATE) {
    set('form', 'compress × disThreshold + buySpread must stay below 1.')
  }
  if (!ctx.audited && next.compress < RATE - next.wLeg1) {
    set('compress', `With this oracle, compress must be at least 1 − wLeg1 = ${show('compress', RATE - next.wLeg1)}.`)
  }

  // BFV4Config.validateParamChange
  if (prev) {
    for (const key of V4_PARAM_KEYS) {
      const a = prev[key]
      if (a === 0) continue
      const maxMove = Math.floor((a * b.maxStep) / RATE)
      if (Math.abs(next[key] - a) > maxMove) {
        set(key, `One update may move it by at most ${show(key, maxMove)} (now ${show(key, a)}): ${show(key, a - maxMove)} – ${show(key, a + maxMove)}.`)
      }
    }
  }
  if (ctx.lastParamUpdate !== undefined && ctx.now !== undefined && b.minInterval > 0n) {
    const ready = ctx.lastParamUpdate + b.minInterval
    if (ctx.now < ready) set('form', `Parameters were changed recently; the next update is allowed in ${ready - ctx.now}s.`)
  }
  return errors
}

export const v4ParamsChanged = (a: V4RawParams, b: V4RawParams) => V4_PARAM_KEYS.some((k) => a[k] !== b[k])

/** Core.setParams(id, params). Only the pool's registered curator may send it. */
export function buildV4SetParamsTx(deployment: V4Deployment, poolId: Hex, params: V4RawParams): V4TxRequest {
  return {
    to: deployment.core,
    data: encodeFunctionData({ abi: coreAbi, functionName: 'setParams', args: [poolId, params] }),
    value: 0n,
  }
}

/** Live Config.bounds, oracle audit status and whether `curator` is still registered. */
export async function fetchV4ParamContext(
  client: PublicClient,
  deployment: V4Deployment,
  oracleId: Hex,
  curator: Address,
): Promise<{ bounds: V4ParamBounds; audited: boolean; curatorRegistered: boolean; now: bigint }> {
  const [bounds, eligibility, curatorRegistered, block] = await Promise.all([
    client.readContract({ address: deployment.config, abi: configAbi, functionName: 'bounds' }),
    client.readContract({ address: deployment.config, abi: configAbi, functionName: 'oracleEligibility', args: [oracleId] }),
    client.readContract({ address: deployment.config, abi: configAbi, functionName: 'isRegisteredCurator', args: [curator] }),
    client.getBlock(),
  ])
  const [minK, maxK, minFee, maxFee, minGamma, maxDisThreshold, maxStep, minInterval] = bounds as unknown as readonly [
    number, number, number, number, number, number, number, bigint, bigint, bigint,
  ]
  const [, audited] = eligibility as unknown as readonly [boolean, boolean]
  return {
    bounds: { minK, maxK, minFee, maxFee, minGamma, maxDisThreshold, maxStep, minInterval },
    audited,
    curatorRegistered: curatorRegistered as boolean,
    now: block.timestamp,
  }
}
