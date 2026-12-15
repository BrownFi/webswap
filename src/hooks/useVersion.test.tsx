/**
 * Guards how useVersion resolves the protocol version per chain once V4 exists:
 * OP Mainnet is locked to V4, and a V4 selection anywhere else never leaks through.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { ChainId } from 'lib/sdk/constants/chainId'
import { VERSION } from 'lib/sdk/constants/addresses'

const env = vi.hoisted(() => ({ isMainnet: false, isV3Enabled: true, stored: 2, search: '' }))

vi.mock('connectors', () => ({
  get isMainnet() {
    return env.isMainnet
  },
  get isV3Enabled() {
    return env.isV3Enabled
  },
}))
vi.mock('react-redux', () => ({ useDispatch: () => vi.fn(), useSelector: () => ({ version: env.stored }) }))
vi.mock('react-router-dom', () => ({ useLocation: () => ({ search: env.search }) }))
vi.mock('state/versionSlice', () => ({ switchVersion: vi.fn(), versionSelector: vi.fn() }))

import { useVersion } from './useVersion'

const resolve = (chainId: number) => {
  const { result } = renderHook(() => useVersion({ chainId }))
  return [result.current.version, result.current.isDisabled]
}

beforeEach(() => {
  Object.assign(env, { isMainnet: false, isV3Enabled: true, stored: VERSION.V2, search: '' })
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

describe('useVersion with a V4 selection on a chain without V4', () => {
  it('resolves to V3 where V3 is deployed — an old ?v=4 link still opens V3', () => {
    env.search = '?v=4'
    expect(resolve(ChainId.BASE_MAINNET)).toEqual([VERSION.V3, false])
    env.isMainnet = true
    expect(resolve(ChainId.BASE_MAINNET)).toEqual([VERSION.V3, false])
  })

  it('resolves a stored V4 toggle (carried over from OP) the same way', () => {
    env.stored = VERSION.V4
    expect(resolve(ChainId.ARBITRUM_MAINNET)).toEqual([VERSION.V3, false])
  })

  it('resolves to V2 where V3 is not deployed', () => {
    env.stored = VERSION.V4
    expect(resolve(ChainId.MONAD)).toEqual([VERSION.V2, false])
  })
})

describe('useVersion on the existing chains is unchanged', () => {
  it('keeps Robinhood locked to V3 and honours the toggle on Base', () => {
    expect(resolve(ChainId.ROBINHOOD_MAINNET)).toEqual([VERSION.V3, true])
    expect(resolve(ChainId.BASE_MAINNET)).toEqual([VERSION.V2, false])
    env.stored = VERSION.V3
    expect(resolve(ChainId.BASE_MAINNET)).toEqual([VERSION.V3, false])
  })
})
