/**
 * Guards how useVersion resolves the protocol version per chain:
 * OP Mainnet is locked to V4, V3 is the only live version wherever it is deployed
 * (BrownFi V2 is archived), and V2 stays reachable only for withdrawing liquidity.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { ChainId } from 'lib/sdk/constants/chainId'
import { VERSION } from 'lib/sdk/constants/addresses'

const env = vi.hoisted(() => ({ isMainnet: false, isV3Enabled: true, stored: 2, search: '', pathname: '/pool' }))

vi.mock('connectors', () => ({
  get isMainnet() {
    return env.isMainnet
  },
  get isV3Enabled() {
    return env.isV3Enabled
  },
}))
vi.mock('react-redux', () => ({ useDispatch: () => vi.fn(), useSelector: () => ({ version: env.stored }) }))
vi.mock('react-router-dom', () => ({ useLocation: () => ({ search: env.search, pathname: env.pathname }) }))
vi.mock('state/versionSlice', () => ({ switchVersion: vi.fn(), versionSelector: vi.fn() }))

import { useVersion } from './useVersion'

const resolve = (chainId: number) => {
  const { result } = renderHook(() => useVersion({ chainId }))
  return [result.current.version, result.current.isDisabled]
}

beforeEach(() => {
  Object.assign(env, { isMainnet: false, isV3Enabled: true, stored: VERSION.V2, search: '', pathname: '/pool' })
})

describe('useVersion on OP Mainnet (V4-only)', () => {
  it('locks to V4 whatever is stored or in the URL', () => {
    for (const stored of [1, VERSION.V2, VERSION.V3, VERSION.V4, 99]) {
      env.stored = stored
      expect(resolve(ChainId.OP_MAINNET)).toEqual([VERSION.V4, true])
    }
    env.search = '?v=v2'
    expect(resolve(ChainId.OP_MAINNET)).toEqual([VERSION.V4, true])
  })

  it('stays V4 when the API has no V3 indexer, and under the mainnet rules', () => {
    env.isV3Enabled = false
    expect(resolve(ChainId.OP_MAINNET)).toEqual([VERSION.V4, true])
    env.isMainnet = true
    expect(resolve(ChainId.OP_MAINNET)).toEqual([VERSION.V4, true])
  })

  it('has no GraphQL indexer', () => {
    const { result } = renderHook(() => useVersion({ chainId: ChainId.OP_MAINNET }))
    expect(result.current.enableGraphQL).toBe(false)
  })
})

const V3_CHAINS = [
  ChainId.BERA_MAINNET,
  ChainId.HYPER_EVM,
  ChainId.BASE_MAINNET,
  ChainId.LINEA_MAINNET,
  ChainId.ARBITRUM_MAINNET,
  ChainId.ROBINHOOD_MAINNET,
  ChainId.HEMI_MAINNET,
]

describe('useVersion with V2 archived', () => {
  it('resolves every chain with V3 to V3, locked, whatever is stored', () => {
    for (const isMainnet of [false, true]) {
      env.isMainnet = isMainnet
      for (const stored of [1, VERSION.V2, VERSION.V3, VERSION.V4, 99]) {
        env.stored = stored
        for (const chainId of V3_CHAINS) expect(resolve(chainId)).toEqual([VERSION.V3, true])
      }
    }
  })

  it('does not fall back to V2 when the API flag for V3 is off', () => {
    // That flag used to force V2 — whose indexer is the one that no longer exists.
    env.isV3Enabled = false
    expect(resolve(ChainId.BERA_MAINNET)).toEqual([VERSION.V3, true])
  })

  it('opens an old ?v=v2 link as V3 where V3 is deployed', () => {
    env.search = '?v=v2'
    for (const pathname of ['/pool', '/pool/80094/0xabc', '/add/ETH/0xabc', '/swap', '/portfolio']) {
      env.pathname = pathname
      expect(resolve(ChainId.BERA_MAINNET)).toEqual([VERSION.V3, true])
    }
  })

  it('opens an old ?v=4 link, or a V4 toggle carried over from OP, as V3', () => {
    env.search = '?v=4'
    expect(resolve(ChainId.BASE_MAINNET)).toEqual([VERSION.V3, true])
    env.search = ''
    env.stored = VERSION.V4
    expect(resolve(ChainId.ARBITRUM_MAINNET)).toEqual([VERSION.V3, true])
  })

  it('keeps V2 reachable on the remove-liquidity page, so V2 LP can be withdrawn', () => {
    env.search = '?v=v2'
    env.pathname = '/remove/0xaaa/0xbbb'
    for (const isMainnet of [false, true]) {
      env.isMainnet = isMainnet
      for (const chainId of [
        ChainId.BERA_MAINNET,
        ChainId.HYPER_EVM,
        ChainId.BASE_MAINNET,
        ChainId.LINEA_MAINNET,
        ChainId.ARBITRUM_MAINNET,
      ]) {
        expect(resolve(chainId)).toEqual([VERSION.V2, true])
      }
    }
  })

  it('removes V3 liquidity by default: only an explicit ?v=v2 selects V2 there', () => {
    env.pathname = '/remove/0xaaa/0xbbb'
    expect(resolve(ChainId.BERA_MAINNET)).toEqual([VERSION.V3, true])
    env.search = '?v=v3'
    expect(resolve(ChainId.BERA_MAINNET)).toEqual([VERSION.V3, true])
  })

  it('never resolves to V2 on a chain that has no V2 router', () => {
    env.search = '?v=v2'
    env.pathname = '/remove/0xaaa/0xbbb'
    expect(resolve(ChainId.ROBINHOOD_MAINNET)).toEqual([VERSION.V3, true])
    expect(resolve(ChainId.HEMI_MAINNET)).toEqual([VERSION.V3, true])
  })

  it('leaves a chain without V3 on V2, locked, with no indexer', () => {
    for (const stored of [VERSION.V2, VERSION.V3, VERSION.V4]) {
      env.stored = stored
      expect(resolve(ChainId.MONAD)).toEqual([VERSION.V2, true])
    }
    const { result } = renderHook(() => useVersion({ chainId: ChainId.MONAD }))
    expect(result.current.enableGraphQL).toBe(false)
  })

  it('has an indexer only on V3', () => {
    expect(renderHook(() => useVersion({ chainId: ChainId.BERA_MAINNET })).result.current.enableGraphQL).toBe(true)
    env.search = '?v=v2'
    env.pathname = '/remove/0xaaa/0xbbb'
    expect(renderHook(() => useVersion({ chainId: ChainId.BERA_MAINNET })).result.current.enableGraphQL).toBe(false)
  })

  it('keeps the mainnet V1 chains on V1', () => {
    env.isMainnet = true
    expect(resolve(ChainId.VICTION_MAINNET)).toEqual([1, true])
    expect(resolve(ChainId.U2U_MAINNET)).toEqual([1, true])
  })
})
