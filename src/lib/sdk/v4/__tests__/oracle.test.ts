import { describe, expect, it, vi } from 'vitest'
import type { Hex } from 'viem'
import { V4_DEPLOYMENTS } from '../addresses'
import { V4_SOURCE_CLASS, decodeV4OracleDescriptor, fetchV4OracleConfig, v4OracleFeeds } from '../oracle'
import { RC1_ORACLE_DESCRIPTOR } from './rc1OracleDescriptor'

const op = V4_DEPLOYMENTS[10]
const ETH_USD = '0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace'
const USDC_USD = '0xeaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a'

describe('decodeV4OracleDescriptor (the live RC1 WETH/USDC descriptor)', () => {
  const config = decodeV4OracleDescriptor(RC1_ORACLE_DESCRIPTOR)

  it('decodes the Pyth feed source', () => {
    const [feed] = config.sources
    expect(feed.class).toBe(V4_SOURCE_CLASS.FEED)
    expect(feed.feed.base).toBe(op.tokens.weth)
    expect(feed.feed.quote).toBe(op.tokens.usdc)
    // mode 2: base/quote price = primary (ETH/USD) divided by quoteUsd (USDC/USD).
    expect(feed.feed.mode).toBe(2)
    expect(feed.feed.primaryRef).toBe(ETH_USD)
    expect(feed.feed.quoteUsdRef).toBe(USDC_USD)
    expect(feed.feed.primaryPolicy).toEqual({
      heartbeat: 3600n,
      maxPriceAge: 3700n,
      maxConfRatio: 500000,
      lagAllowance: 100000,
    })
    expect(feed.feed.quoteUsdPolicy).toEqual(feed.feed.primaryPolicy)
  })

  it('decodes the Uniswap V3 TWAP source and the empty slots', () => {
    const [, twap, ...rest] = config.sources
    expect(twap.class).toBe(V4_SOURCE_CLASS.AMM_TWAP)
    expect(twap.reader).toBe('0x831880Bd3b331249DF63bacC6e21495e5e8f1eAA')
    // sourceRef packs the Uniswap V3 pool address (frontend.json v3Pool).
    expect(twap.sourceRef).toBe('0x0000000000000000000000001fb3cf6e48f1e7b10213e7b6d87d4c073c7fdb7b')
    expect(twap.minLiquidityUsdWad).toBe(100n * 10n ** 18n)
    expect(rest.map((s) => s.class)).toEqual([V4_SOURCE_CLASS.EMPTY, V4_SOURCE_CLASS.EMPTY])
    expect(config.minFeedCount).toBe(1)
  })

  it('rejects code that is not a descriptor', () => {
    expect(() => decodeV4OracleDescriptor('0x')).toThrow()
    expect(() => decodeV4OracleDescriptor(`0x01${RC1_ORACLE_DESCRIPTOR.slice(4)}` as Hex)).toThrow()
    expect(() => decodeV4OracleDescriptor(`${RC1_ORACLE_DESCRIPTOR}00` as Hex)).toThrow()
  })
})

describe('v4OracleFeeds', () => {
  const config = decodeV4OracleDescriptor(RC1_ORACLE_DESCRIPTOR)

  it('lists both Pyth feeds of the RC1 pool, the max age and the AMM source', () => {
    const feeds = v4OracleFeeds(config)
    expect(feeds.feedIds).toEqual([ETH_USD, USDC_USD])
    expect(feeds.feedIds).toEqual(Object.values(op.pythFeedIds))
    expect(feeds.maxPriceAge).toBe(3700)
    expect(feeds.ammSources).toHaveLength(1)
    expect(feeds.ammSources[0].class).toBe(V4_SOURCE_CLASS.AMM_TWAP)
  })

  it('dedupes shared feeds, skips an absent quote/USD feed and takes the shortest max age', () => {
    const [feed, , empty] = config.sources
    const second = {
      ...feed,
      feed: {
        ...feed.feed,
        quoteUsdRef: `0x${'00'.repeat(32)}` as Hex,
        primaryPolicy: { ...feed.feed.primaryPolicy, maxPriceAge: 120n },
      },
    }
    const feeds = v4OracleFeeds({ ...config, sources: [feed, second, empty, empty] })
    expect(feeds.feedIds).toEqual([ETH_USD, USDC_USD])
    expect(feeds.maxPriceAge).toBe(120)
    expect(feeds.ammSources).toEqual([])
  })
})

describe('fetchV4OracleConfig', () => {
  const POINTER = '0xa9403Fe0c0dB4273E511b585241ec8c86E4CA275'

  it('reads Config.oracleData then the pointer code, once per oracle id', async () => {
    const client = {
      readContract: vi.fn().mockResolvedValue(POINTER),
      getCode: vi.fn().mockResolvedValue(RC1_ORACLE_DESCRIPTOR),
    }
    const id = `0x${'a1'.repeat(32)}` as Hex
    const first = await fetchV4OracleConfig(client as never, op, id)
    const second = await fetchV4OracleConfig(client as never, op, id)
    expect(second).toBe(first)
    expect(client.readContract).toHaveBeenCalledTimes(1)
    expect(client.readContract.mock.calls[0][0]).toMatchObject({
      address: op.config,
      functionName: 'oracleData',
      args: [id],
    })
    expect(client.getCode).toHaveBeenCalledWith({ address: POINTER })
  })

  it('does not cache a failure', async () => {
    const client = {
      readContract: vi.fn().mockResolvedValue(POINTER),
      getCode: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(RC1_ORACLE_DESCRIPTOR),
    }
    const id = `0x${'b2'.repeat(32)}` as Hex
    await expect(fetchV4OracleConfig(client as never, op, id)).rejects.toThrow(/not registered/)
    await expect(fetchV4OracleConfig(client as never, op, id)).resolves.toBeDefined()
  })
})
