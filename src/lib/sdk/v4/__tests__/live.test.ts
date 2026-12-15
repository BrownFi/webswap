/**
 * READ-ONLY checks against OP Mainnet. Skipped unless V4_LIVE=1:
 *
 *   V4_LIVE=1 npx vitest run src/lib/sdk/v4/__tests__/live.test.ts
 *
 * Only eth_call / eth_getLogs / eth_getCode and the price proxy — no transaction.
 * Written while no pool exists (2026-12-15); the pool-dependent expectations say so.
 */
import { describe, expect, it } from 'vitest'
import type { Hex } from 'viem'
import { createReadClient } from '../../rpc'
import { deployment10 } from '../generated/deployment10'
import {
  V4RevertError,
  V4_DEPLOYMENTS,
  fetchV4OracleConfig,
  fetchV4Pool,
  fetchV4PoolPythUpdate,
  fetchV4Pools,
  quoteV4ExactInput,
  v4OracleFeeds,
} from '..'

const live = process.env.V4_LIVE === '1'
const op = V4_DEPLOYMENTS[10]
const UNKNOWN_POOL = `0x${'11'.repeat(32)}` as Hex

describe.skipIf(!live)('V4 on OP Mainnet (live, read-only)', () => {
  const client = createReadClient(10)

  it('discovers pools from PoolRegistered and reads each through the Lens', async () => {
    const pools = await fetchV4Pools(client, op)
    console.log(
      `V4 pools on OP: ${pools.length}`,
      pools.map((p) => ({ id: p.id, base: p.base, quote: p.quote, seeded: p.seeded })),
    )
    for (const pool of pools) expect(pool.id).toMatch(/^0x[0-9a-f]{64}$/)
  }, 60_000)

  it('Lens.getPool reverts UnknownPool for an unregistered id', async () => {
    const error = await fetchV4Pool(client, op, UNKNOWN_POOL).catch((e) => e)
    expect(String(error.message)).toContain('UnknownPool')
  }, 30_000)

  it('reads the RC1 oracle descriptor: ETH/USD + USDC/USD, 3,700 s max age', async () => {
    const feeds = v4OracleFeeds(await fetchV4OracleConfig(client, op, deployment10.oracleId))
    expect(feeds.feedIds).toEqual(Object.values(op.pythFeedIds))
    expect(feeds.maxPriceAge).toBe(3700)
    expect(feeds.ammSources).toHaveLength(1)
  }, 30_000)

  it('fetches a signed update for the pool feeds and its fee, then quotes after pushing it', async () => {
    const update = await fetchV4PoolPythUpdate(client, op, deployment10.oracleId)
    console.log(`update payloads: ${update.updateData.length}, fee: ${update.fee} wei`)
    expect(update.updateData.length).toBeGreaterThan(0)
    expect(update.fee).toBeGreaterThanOrEqual(0n)

    // No pool exists, so the quote must fail — but only AFTER the price push succeeded:
    // the reason is the Router's UnknownPool, not PythUpdateFailed.
    const args = { poolId: UNKNOWN_POOL, zeroForOne: true, amountIn: 1000n }
    const withUpdate = await quoteV4ExactInput(client, op, { ...args, update }).catch((e) => e)
    expect(withUpdate).toBeInstanceOf(V4RevertError)
    expect(withUpdate.reason).toBe('UnknownPool')

    const plain = await quoteV4ExactInput(client, op, args).catch((e) => e)
    expect(plain).toBeInstanceOf(V4RevertError)
    expect(plain.reason).toBe('UnknownPool')

    // A payload Pyth cannot parse is reported as such.
    const garbage = await quoteV4ExactInput(client, op, {
      ...args,
      update: { updateData: ['0xdeadbeef'], fee: 0n },
    }).catch((e) => e)
    expect(garbage.reason).toBe('PythUpdateFailed')
  }, 60_000)
})
