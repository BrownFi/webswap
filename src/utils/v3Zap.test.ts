import {
  ChainId,
  getRouterAddress,
  getFactoryAddress,
  ROUTER_ADDRESS,
  ROUTER_ADDRESS_V3_OFFICIAL,
  FACTORY_ADDRESS_V3_OFFICIAL,
  ZAP_ADDRESS_V3_OFFICIAL,
  VERSION,
} from '@brownfi/sdk'
import { getV3ZapAddress, isV3ZapSupported } from './v3Zap'

const V3 = VERSION.V3_OFFICIAL

describe('V3 Zap: isV3ZapSupported', () => {
  it('returns false when version is not V3', () => {
    expect(isV3ZapSupported(ChainId.BERA_MAINNET, 1)).toBe(false)
    expect(isV3ZapSupported(ChainId.BERA_MAINNET, VERSION.V2)).toBe(false)
    expect(isV3ZapSupported(ChainId.BERA_MAINNET, undefined)).toBe(false)
  })

  it('returns false when chainId is undefined', () => {
    expect(isV3ZapSupported(undefined, V3)).toBe(false)
    expect(isV3ZapSupported(null, V3)).toBe(false)
  })

  it('returns true when the V3 router is deployed', () => {
    expect(isV3ZapSupported(ChainId.BERA_MAINNET, V3)).toBe(true)
  })

  it('returns false for chain without V3 router', () => {
    expect(isV3ZapSupported(ChainId.VICTION_MAINNET, V3)).toBe(false)
  })
})

describe('V3 Zap: getV3ZapAddress', () => {
  it('resolves the dedicated zap contract for V3', () => {
    expect(getV3ZapAddress(ChainId.BERA_MAINNET, V3)).toBe(ZAP_ADDRESS_V3_OFFICIAL[ChainId.BERA_MAINNET])
    expect(getV3ZapAddress(ChainId.BERA_MAINNET, V3)).toBe('0x26645261161FA5A9736a30a51A8110a2C5082402')
  })

  it('resolves nothing for a non-V3 version', () => {
    expect(getV3ZapAddress(ChainId.BERA_MAINNET, VERSION.V2)).toBeUndefined()
  })
})

describe('V3 Zap: getRouterAddress version branching', () => {
  it('version 2 returns V2 address (unchanged)', () => {
    const v2Addr = getRouterAddress(ChainId.BERA_MAINNET, VERSION.V2)
    expect(v2Addr).toBe(ROUTER_ADDRESS[ChainId.BERA_MAINNET])
    expect(v2Addr).toBe('0xb91458408dc7bb0561da70ffd89903794eAcDDA7')
  })

  it('version 1 returns V1 address (unchanged)', () => {
    const v1Addr = getRouterAddress(ChainId.BERA_MAINNET, 1)
    expect(v1Addr).toBeDefined()
  })

  it('V3 returns the V3 router for Berachain', () => {
    const v3Addr = getRouterAddress(ChainId.BERA_MAINNET, V3)
    expect(v3Addr).toBe(ROUTER_ADDRESS_V3_OFFICIAL[ChainId.BERA_MAINNET])
    expect(v3Addr).toBe('0x7092d946ac8782F5479101BBfd24c6027A9C501A')
  })

  it('V3 does NOT affect version 2', () => {
    // Call V3 first, then V2 — V2 should still work
    getRouterAddress(ChainId.BERA_MAINNET, V3)
    const v2Addr = getRouterAddress(ChainId.BERA_MAINNET, VERSION.V2)
    expect(v2Addr).toBe('0xb91458408dc7bb0561da70ffd89903794eAcDDA7')
  })
})

describe('V3 Zap: getFactoryAddress version branching', () => {
  it('version 2 returns V2 factory (unchanged)', () => {
    const addr = getFactoryAddress(ChainId.BERA_MAINNET, VERSION.V2)
    expect(addr).toBe('0x43AB776770cC5c739adDf318Af712DD40918C42d')
  })

  it('V3 returns the V3 factory for Berachain', () => {
    const addr = getFactoryAddress(ChainId.BERA_MAINNET, V3)
    expect(addr).toBe(FACTORY_ADDRESS_V3_OFFICIAL[ChainId.BERA_MAINNET])
    expect(addr).toBe('0x6Ccf36d3EaE84b2eB608704070B90f4419BBcD28')
  })
})
