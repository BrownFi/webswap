import { describe, expect, it, vi } from 'vitest'
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeFunctionData,
  getAbiItem,
  toFunctionSelector,
  type Hex,
} from 'viem'
import { ChainId } from '../../constants/chainId'
import { pythUpdatesBase, usesEmptyPythUpdateData } from '../../constants/pyth'
import { pythAbi, routerAbi } from '../abis'
import { V4_DEPLOYMENTS } from '../addresses'
import { fetchV4PoolPythUpdate, fetchV4PythUpdate, fetchV4PythUpdateData, readV4PythUpdateFee } from '../pyth'
import { RC1_ORACLE_DESCRIPTOR } from './rc1OracleDescriptor'

const op = V4_DEPLOYMENTS[ChainId.OP_MAINNET]
const FEEDS = Object.values(op.pythFeedIds)

const respond = (body: unknown, ok = true, status = 200) =>
  vi.fn().mockResolvedValue({ ok, status, json: async () => body }) as unknown as typeof fetch

describe('OP Mainnet price source', () => {
  it('goes through the BE proxy and really sends update data', () => {
    expect(pythUpdatesBase(ChainId.OP_MAINNET)).toMatch(/\/pyth\/v2\/updates\/price\/latest$/)
    expect(pythUpdatesBase(ChainId.OP_MAINNET)).not.toContain('hermes.pyth.network')
    // OP uses the real Pyth contract: it must never join the "send 0x" chains.
    expect(usesEmptyPythUpdateData(ChainId.OP_MAINNET)).toBe(false)
  })
})

describe('fetchV4PythUpdateData', () => {
  it('asks for every feed and returns one 0x-prefixed bytes per payload', async () => {
    const fetcher = respond({ binary: { data: ['aa11', '0xbb22'] } })
    await expect(fetchV4PythUpdateData(10, FEEDS, fetcher)).resolves.toEqual(['0xaa11', '0xbb22'])
    const url = new URL((fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0])
    expect(url.searchParams.getAll('ids[]')).toEqual(FEEDS)
    expect(url.searchParams.get('encoding')).toBe('hex')
  })

  it('makes no request for no feeds', async () => {
    const fetcher = respond({})
    await expect(fetchV4PythUpdateData(10, [], fetcher)).resolves.toEqual([])
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('throws instead of degrading to an empty update', async () => {
    await expect(fetchV4PythUpdateData(10, FEEDS, respond({}, false, 502))).rejects.toThrow('HTTP 502')
    await expect(fetchV4PythUpdateData(10, FEEDS, respond({ binary: { data: [] } }))).rejects.toThrow(/no update data/)
    await expect(fetchV4PythUpdateData(10, FEEDS, respond({ binary: { data: ['', '0x'] } }))).rejects.toThrow(
      /no update data/,
    )
  })
})

describe('update fee = the Router call msg.value', () => {
  it('reads Pyth.getUpdateFee with the payload as bytes[]', async () => {
    const client = { readContract: vi.fn().mockResolvedValue(2n) }
    await expect(readV4PythUpdateFee(client as never, op, ['0xaa11', '0xbb22'])).resolves.toBe(2n)
    expect(client.readContract).toHaveBeenCalledWith({
      address: op.pyth,
      abi: pythAbi,
      functionName: 'getUpdateFee',
      args: [['0xaa11', '0xbb22']],
    })
  })

  it('is zero for an empty update, without touching the chain (Router: empty update ⇒ msg.value must be 0)', async () => {
    const client = { readContract: vi.fn() }
    await expect(readV4PythUpdateFee(client as never, op, [])).resolves.toBe(0n)
    expect(client.readContract).not.toHaveBeenCalled()
  })

  it('fetchV4PythUpdate pairs the payload with its fee', async () => {
    const client = { readContract: vi.fn().mockResolvedValue(7n) }
    const update = await fetchV4PythUpdate(client as never, op, FEEDS, respond({ binary: { data: ['aa11'] } }))
    expect(update).toEqual({ updateData: ['0xaa11'], fee: 7n, feedIds: FEEDS, prices: {} })
  })

  it('fetchV4PoolPythUpdate takes the feeds from the pool oracle descriptor', async () => {
    const client = {
      readContract: vi.fn(async ({ functionName }: { functionName: string }) =>
        functionName === 'oracleData' ? '0xa9403Fe0c0dB4273E511b585241ec8c86E4CA275' : 3n,
      ),
      getCode: vi.fn().mockResolvedValue(RC1_ORACLE_DESCRIPTOR),
    }
    const fetcher = respond({ binary: { data: ['aa11', 'bb22'] } })
    const update = await fetchV4PoolPythUpdate(client as never, op, `0x${'c3'.repeat(32)}`, fetcher)
    expect(update).toEqual({ updateData: ['0xaa11', '0xbb22'], fee: 3n, feedIds: FEEDS, prices: {} })
  })
})

describe('updateData encoding: V4 takes bytes[], V3 takes one packed bytes', () => {
  const updateData: Hex[] = ['0xaa11', '0xbb2233']
  const POOL = `0x${'11'.repeat(32)}` as Hex
  const RECIPIENT = '0x000000000000000000000000000000000000bEEF'

  it('exactInput carries the payloads as a real bytes[] argument', () => {
    const data = encodeFunctionData({
      abi: routerAbi,
      functionName: 'exactInput',
      args: [POOL, true, 1000n, 990n, RECIPIENT, 1_800_000_000n, updateData],
    })
    expect(data.slice(0, 10)).toBe(
      toFunctionSelector('exactInput(bytes32,bool,uint256,uint256,address,uint256,bytes[])'),
    )
    expect(decodeFunctionData({ abi: routerAbi, data }).args?.[6]).toEqual(updateData)
    expect(getAbiItem({ abi: routerAbi, name: 'exactInput' }).inputs[6].type).toBe('bytes[]')
  })

  it('is not the V3 form (abi.encode(bytes[]) passed as a single bytes)', () => {
    // What contract/swap.ts buildSwapUpdateData produces for a V3 router.
    const v3Packed = encodeAbiParameters([{ type: 'bytes[]' }], [updateData])
    const asV4 = encodeFunctionData({
      abi: routerAbi,
      functionName: 'exactInput',
      args: [POOL, true, 1000n, 990n, RECIPIENT, 1_800_000_000n, updateData],
    })
    const wrongly = encodeFunctionData({
      abi: routerAbi,
      functionName: 'exactInput',
      args: [POOL, true, 1000n, 990n, RECIPIENT, 1_800_000_000n, [v3Packed]],
    })
    expect(wrongly).not.toBe(asV4)
    expect(decodeFunctionData({ abi: routerAbi, data: wrongly }).args?.[6]).toEqual([v3Packed])
  })

  it('an empty update is an empty array, not 0x', () => {
    const data = encodeFunctionData({
      abi: routerAbi,
      functionName: 'exactOutput',
      args: [POOL, false, 5n, 6n, RECIPIENT, 1_800_000_000n, []],
    })
    expect(decodeFunctionData({ abi: routerAbi, data }).args?.[6]).toEqual([])
  })
})
