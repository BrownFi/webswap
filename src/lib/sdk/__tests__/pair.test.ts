import { Token, Pair, TokenAmount, JSBI, ChainId, WETH } from '@brownfi/sdk'

describe('Pair.getAddress', () => {
  it('computes correct address for BERA_MAINNET V2 pair', () => {
    const tokenA = new Token(ChainId.BERA_MAINNET, '0x6969696969696969696969696969696969696969', 18, 'WBERA')
    const tokenB = new Token(ChainId.BERA_MAINNET, '0xfcbd14dc51f0a4d49d5e53c2e0950e0bc26d0dce', 18, 'HONEY')
    const address = Pair.getAddress(tokenA, tokenB, 2)
    // Known on-chain pair address for WBERA/HONEY V2
    expect(address.toLowerCase()).toBe('0xd932c344e21ef6c3a94971bf4d4cc71304e2a66c')
  })

  it('computes correct address for BERA_MAINNET V1 pair', () => {
    const tokenA = WETH[ChainId.BERA_MAINNET]
    const tokenB = new Token(ChainId.BERA_MAINNET, '0xfcbd14dc51f0a4d49d5e53c2e0950e0bc26d0dce', 18, 'HONEY')
    const address = Pair.getAddress(tokenA, tokenB, 1)
    // V1 uses different factory + init code hash
    expect(address).toBeDefined()
    expect(address.length).toBe(42)
  })

  it('returns same address regardless of token order', () => {
    const tokenA = new Token(ChainId.BERA_MAINNET, '0x6969696969696969696969696969696969696969', 18, 'WBERA')
    const tokenB = new Token(ChainId.BERA_MAINNET, '0xfcbd14dc51f0a4d49d5e53c2e0950e0bc26d0dce', 18, 'HONEY')
    expect(Pair.getAddress(tokenA, tokenB, 2)).toBe(Pair.getAddress(tokenB, tokenA, 2))
  })
})

describe('Pair constructor', () => {
  const tokenA = new Token(ChainId.BERA_MAINNET, '0x0000000000000000000000000000000000000001', 18, 'TKA')
  const tokenB = new Token(ChainId.BERA_MAINNET, '0x0000000000000000000000000000000000000002', 18, 'TKB')

  it('sorts tokens correctly', () => {
    const pair = new Pair(
      new TokenAmount(tokenB, JSBI.BigInt('1000')),
      new TokenAmount(tokenA, JSBI.BigInt('2000')),
      2,
    )
    expect(pair.token0.address).toBe(tokenA.address)
    expect(pair.token1.address).toBe(tokenB.address)
  })

  it('getLiquidityValue returns correct amount', () => {
    const pair = new Pair(
      new TokenAmount(tokenA, JSBI.BigInt('1000000000000000000000')),
      new TokenAmount(tokenB, JSBI.BigInt('2000000000000000000000')),
      2,
    )
    const totalSupply = new TokenAmount(pair.liquidityToken, JSBI.BigInt('100000000000000000000'))
    const userLiquidity = new TokenAmount(pair.liquidityToken, JSBI.BigInt('10000000000000000000'))
    const value = pair.getLiquidityValue(tokenA, totalSupply, userLiquidity, false)
    // 10% of reserves
    expect(value.toSignificant(4)).toBe('100')
  })

  it('getOutputAmount computes correct swap math', () => {
    const pair = new Pair(
      new TokenAmount(tokenA, JSBI.BigInt('1000000000000000000000')),
      new TokenAmount(tokenB, JSBI.BigInt('1000000000000000000000')),
      2,
    )
    const inputAmount = new TokenAmount(tokenA, JSBI.BigInt('100000000000000000000'))
    const [outputAmount] = pair.getOutputAmount(inputAmount)
    // With 0.3% fee, output should be slightly less than 100 (roughly 90.66)
    const output = Number(outputAmount.toSignificant(6))
    expect(output).toBeGreaterThan(89)
    expect(output).toBeLessThan(92)
  })
})

describe('Token', () => {
  it('equals works correctly', () => {
    const t1 = new Token(ChainId.BERA_MAINNET, '0x6969696969696969696969696969696969696969', 18, 'WBERA')
    const t2 = new Token(ChainId.BERA_MAINNET, '0x6969696969696969696969696969696969696969', 18, 'WBERA')
    const t3 = new Token(ChainId.BERA_MAINNET, '0xfcbd14dc51f0a4d49d5e53c2e0950e0bc26d0dce', 18, 'HONEY')
    expect(t1.equals(t2)).toBe(true)
    expect(t1.equals(t3)).toBe(false)
  })

  it('sortsBefore is deterministic', () => {
    const t1 = new Token(ChainId.BERA_MAINNET, '0x0000000000000000000000000000000000000001', 18, 'A')
    const t2 = new Token(ChainId.BERA_MAINNET, '0x0000000000000000000000000000000000000002', 18, 'B')
    expect(t1.sortsBefore(t2)).toBe(true)
    expect(t2.sortsBefore(t1)).toBe(false)
  })
})

// BrownFi V2 is archived, but its pairs still hold user liquidity: the remove page
// (`/remove/<a>/<b>?v=v2`) finds the pair by deriving its CREATE2 address. These are
// real V2 pairs, as listed by each V2 factory's allPairs() on 2026-12-16.
describe('Pair.getAddress for archived V2 pairs', () => {
  const linea = 59144
  const usdc = new Token(linea, '0x176211869cA2b568f2A7D4EE941E073a821EE1ff', 6, 'USDC')
  const weth = new Token(linea, '0xe5D7C2a44FfDDf6b295A15c148167daaAf5Cf34f', 18, 'WETH')
  const LINEA_V2_USDC_WETH = '0xA87E2c65F2b79164bab690Ec6808431D8c419598'

  it('derives the on-chain V2 pair address', () => {
    expect(Pair.getAddress(usdc, weth, 2)).toBe(LINEA_V2_USDC_WETH)
    expect(Pair.getAddress(weth, usdc, 2)).toBe(LINEA_V2_USDC_WETH)

    const monad = 143
    const wmon = new Token(monad, '0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A', 18, 'WMON')
    const monUsdc = new Token(monad, '0x754704Bc059F8C67012fEd69BC8A327a5aafb603', 6, 'USDC')
    expect(Pair.getAddress(wmon, monUsdc, 2)).toBe('0x5F8Aaea475984Bbf17a7B29092c9CB791453E765')
  })

  it('is not affected by a V3 lookup of the same two tokens made first', () => {
    // The cache used to be keyed on the token pair alone, so whichever version
    // asked first decided the address for every later version.
    const a = new Token(linea, '0x176211869cA2b568f2A7D4EE941E073a821EE1ff', 6, 'USDC')
    const b = new Token(linea, '0xA219439258ca9da29E9Cc4cE5596924745e12B93', 6, 'USDT')
    const v3First = Pair.getAddress(a, b, 3)
    const v2 = Pair.getAddress(a, b, 2)
    expect(v2).toBe('0x4EDE02365c2564422Ff3Fc297000fAb082453D7c')
    expect(v2).not.toBe(v3First)
    expect(Pair.getAddress(a, b, 3)).toBe(v3First)
  })
})
