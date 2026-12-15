import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Address, Hex } from 'viem'
import { V4_DEPLOYMENTS } from '../addresses'
import {
  V4_LOG_CHUNK,
  blockChunks,
  clearV4PoolScanCache,
  fetchV4Pool,
  fetchV4PoolRegistrations,
  fetchV4Pools,
} from '../pools'

const op = V4_DEPLOYMENTS[10]
const START = op.coreDeployBlock
const WETH = op.tokens.weth
const USDC = op.tokens.usdc

const log = (n: number, blockNumber: bigint) => ({
  blockNumber,
  args: {
    id: `0x${n.toString(16).padStart(64, '0')}` as Hex,
    curator: '0xBe9536bEF1137915Dcb047BB7a915ee9b0961DE4' as Address,
    base: WETH,
    quote: USDC,
    oracleId: `0x${'0c'.repeat(32)}` as Hex,
    lpToken: '0x00000000000000000000000000000000000000A1' as Address,
    sink: '0x00000000000000000000000000000000000000B2' as Address,
  },
})

type Range = { fromBlock: bigint; toBlock: bigint; event: { name: string } }
const makeClient = (head: bigint, logs: ReturnType<typeof log>[]) => {
  const getLogs = vi.fn(async ({ fromBlock, toBlock }: Range) =>
    logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock),
  )
  return { client: { getBlockNumber: vi.fn().mockResolvedValue(head), getLogs }, getLogs }
}
const ranges = (getLogs: ReturnType<typeof vi.fn>) => getLogs.mock.calls.map(([a]) => [a.fromBlock, a.toBlock])

beforeEach(() => {
  clearV4PoolScanCache()
  localStorage.clear()
})

describe('blockChunks', () => {
  it('covers the range with inclusive windows that never exceed the size', () => {
    expect(blockChunks(1n, 25n, 10n)).toEqual([
      [1n, 10n],
      [11n, 20n],
      [21n, 25n],
    ])
    expect(blockChunks(5n, 5n, 10n)).toEqual([[5n, 5n]])
    expect(blockChunks(1n, 10n, 10n)).toEqual([[1n, 10n]])
    expect(blockChunks(6n, 5n, 10n)).toEqual([])
  })

  it('defaults to the 10,000-block limit of the official OP node', () => {
    expect(V4_LOG_CHUNK).toBe(10_000n)
    const chunks = blockChunks(START, START + 25_000n)
    expect(chunks).toHaveLength(3)
    for (const [from, to] of chunks) expect(to - from + 1n).toBeLessThanOrEqual(10_000n)
  })
})

describe('fetchV4PoolRegistrations', () => {
  it('returns nothing while no pool is registered (the RC1 state today)', async () => {
    const { client, getLogs } = makeClient(START + 4_000n, [])
    await expect(fetchV4PoolRegistrations(client as never, op)).resolves.toEqual([])
    expect(ranges(getLogs)).toEqual([[START, START + 4_000n]])
    expect(getLogs.mock.calls[0][0]).toMatchObject({ address: op.core, strict: true })
    expect(getLogs.mock.calls[0][0].event.name).toBe('PoolRegistered')
  })

  it('scans from the Core deployment block in chunks and returns pools oldest first', async () => {
    const { client, getLogs } = makeClient(START + 25_000n, [log(2, START + 21_000n), log(1, START + 5n)])
    const found = await fetchV4PoolRegistrations(client as never, op)
    expect(found.map((r) => r.id)).toEqual([log(1, 0n).args.id, log(2, 0n).args.id])
    expect(found[0]).toMatchObject({ base: WETH, quote: USDC, blockNumber: START + 5n })
    expect(ranges(getLogs)).toEqual([
      [START, START + 9_999n],
      [START + 10_000n, START + 19_999n],
      [START + 20_000n, START + 25_000n],
    ])
  })

  it('resumes from the previous scan instead of starting over', async () => {
    const first = makeClient(START + 25_000n, [log(1, START + 5n)])
    await fetchV4PoolRegistrations(first.client as never, op)

    const second = makeClient(START + 25_500n, [log(1, START + 5n), log(2, START + 25_400n)])
    const found = await fetchV4PoolRegistrations(second.client as never, op)
    expect(found.map((r) => r.blockNumber)).toEqual([START + 5n, START + 25_400n])
    // One request: only the unseen blocks, plus the 64-block reorg margin.
    expect(ranges(second.getLogs)).toEqual([[START + 25_001n - 64n, START + 25_500n]])
  })

  it('resumes across page loads from localStorage', async () => {
    const first = makeClient(START + 25_000n, [log(1, START + 5n)])
    await fetchV4PoolRegistrations(first.client as never, op)
    clearV4PoolScanCache() // a new session: only localStorage is left

    const second = makeClient(START + 25_100n, [])
    const found = await fetchV4PoolRegistrations(second.client as never, op)
    expect(found.map((r) => r.id)).toEqual([log(1, 0n).args.id])
    expect(second.getLogs).toHaveBeenCalledTimes(1)
  })

  it('drops a registration that a reorg removed from the re-read margin', async () => {
    const first = makeClient(START + 1_000n, [log(1, START + 990n)])
    expect(await fetchV4PoolRegistrations(first.client as never, op)).toHaveLength(1)
    const second = makeClient(START + 1_010n, [])
    expect(await fetchV4PoolRegistrations(second.client as never, op)).toEqual([])
  })

  it('does not record progress when a chunk fails', async () => {
    const failing = {
      getBlockNumber: vi.fn().mockResolvedValue(START + 100n),
      getLogs: vi.fn().mockRejectedValue(new Error('rpc down')),
    }
    await expect(fetchV4PoolRegistrations(failing as never, op)).rejects.toThrow('rpc down')
    const { client, getLogs } = makeClient(START + 100n, [log(1, START + 1n)])
    expect(await fetchV4PoolRegistrations(client as never, op)).toHaveLength(1)
    expect(ranges(getLogs)).toEqual([[START, START + 100n]])
  })
})

describe('fetchV4Pool / fetchV4Pools', () => {
  const view = { base: WETH, quote: USDC, tickSpacing: 1, seeded: true, reserveBase: 5n, reserveQuote: 9n }

  it('reads Lens.getPool and attaches the sorted v4 currencies', async () => {
    const client = { readContract: vi.fn().mockResolvedValue(view) }
    const id = log(1, 0n).args.id
    const pool = await fetchV4Pool(client as never, op, id)
    expect(client.readContract.mock.calls[0][0]).toMatchObject({
      address: op.lens,
      functionName: 'getPool',
      args: [id],
    })
    // WETH is base but sorts above USDC, so it is currency1.
    expect(pool).toMatchObject({ id, base: WETH, quote: USDC, currency0: USDC, currency1: WETH, reserveBase: 5n })
  })

  it('reads every discovered pool', async () => {
    const { client } = makeClient(START + 10n, [log(1, START + 1n), log(2, START + 2n)])
    const readContract = vi.fn().mockResolvedValue(view)
    const pools = await fetchV4Pools({ ...client, readContract } as never, op)
    expect(pools.map((p) => p.id)).toEqual([log(1, 0n).args.id, log(2, 0n).args.id])
    expect(readContract).toHaveBeenCalledTimes(2)
  })
})
