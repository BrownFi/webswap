import {
  createPublicClient,
  decodeEventLog,
  decodeFunctionResult,
  encodeEventTopics,
  encodeFunctionData,
  http,
  numberToHex,
  toHex,
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
} from 'viem'
import { V4RevertError, decodeV4Revert, type V4TxRequest } from '../..'

/**
 * Two ways to run the V4 end-to-end flow without touching real OP Mainnet state:
 *
 *  - anvilDriver: a local Anvil fork (scripts/v4-fork.mjs). Real transactions on the
 *    fork, sent from impersonated accounts.
 *  - simDriver: no local node at all. Every "transaction" is one more call in an
 *    eth_simulateV1 request against a real OP RPC, pinned to one block; each read
 *    replays the calls so far and appends itself. Nothing is ever broadcast.
 *
 * Both expose the same `client` shape the SDK functions take, so the flow in
 * flow.ts runs the app's own modules unchanged on either.
 */
export interface RawLog {
  address: Address
  topics: Hex[]
  data: Hex
  blockNumber: bigint
}

export interface SendResult {
  logs: RawLog[]
  returnData: Hex
  gasUsed: bigint
}

export interface E2EClient {
  call(args: { account?: Address; to: Address; data: Hex; value?: bigint; stateOverride?: any }): Promise<{ data?: Hex }>
  readContract(args: { address: Address; abi: any; functionName: string; args?: readonly unknown[] }): Promise<any>
  getCode(args: { address: Address }): Promise<Hex | undefined>
  getLogs(args: { address: Address; event: AbiEvent; fromBlock: bigint; toBlock: bigint; strict?: boolean }): Promise<any[]>
  getBlockNumber(): Promise<bigint>
}

export interface E2EDriver {
  name: string
  client: E2EClient
  /** Execute a transaction from `from`. Throws V4RevertError when it reverts. */
  send(from: Address, tx: V4TxRequest): Promise<SendResult>
  setBalance(account: Address, wei: bigint): Promise<void>
  setStorage(contract: Address, slot: Hex, value: Hex): Promise<void>
}

const readVia = (call: E2EClient['call']): E2EClient['readContract'] => async ({ address, abi, functionName, args }) => {
  const { data } = await call({ to: address, data: encodeFunctionData({ abi, functionName, args } as any) })
  return decodeFunctionResult({ abi, functionName, data: data ?? '0x' } as any)
}

const decodeLogs = (logs: RawLog[], address: Address, event: AbiEvent) => {
  const [topic0] = encodeEventTopics({ abi: [event] as Abi, eventName: event.name })
  return logs
    .filter((l) => l.address.toLowerCase() === address.toLowerCase() && l.topics[0] === topic0)
    .map((l) => ({
      ...l,
      args: decodeEventLog({ abi: [event] as Abi, data: l.data, topics: l.topics as [Hex, ...Hex[]] }).args,
    }))
}

// ---------------------------------------------------------------- eth_simulateV1

interface SimCall {
  from: Address
  to: Address
  data: Hex
  value: bigint
}

export async function simDriver(rpcUrl: string): Promise<E2EDriver> {
  const rpc = createPublicClient({ transport: http(rpcUrl, { timeout: 60_000 }) })
  const base = await rpc.getBlock()
  const baseNumber = base.number
  const prefix: SimCall[] = []
  const sentLogs: RawLog[] = []
  const overrides: Record<string, { balance?: Hex; stateDiff?: Record<string, Hex> }> = {}

  /** Replay everything sent so far, then run `extra`; return the result of the last call. */
  async function simulate(extra: SimCall, extraOverride?: Record<string, { balance?: Hex }>) {
    const calls = [...prefix, extra]
    const stateOverrides = { ...overrides }
    for (const [address, o] of Object.entries(extraOverride ?? {})) {
      stateOverrides[address] = { ...stateOverrides[address], ...o }
    }
    const blocks = calls.map((c, i) => ({
      // One call per block, like one transaction per block on a quiet fork.
      // The first block starts a minute after the pinned block so a just-signed
      // Pyth payload is never "from the future" for the simulated chain.
      ...(i === 0
        ? { stateOverrides, blockOverrides: { time: numberToHex(base.timestamp + 60n) } }
        : {}),
      calls: [{ from: c.from, to: c.to, data: c.data, value: numberToHex(c.value), gas: numberToHex(12_000_000n) }],
    }))
    const result = (await rpc.request({
      method: 'eth_simulateV1' as any,
      params: [{ blockStateCalls: blocks, validation: false }, numberToHex(baseNumber)] as any,
    })) as any[]
    for (let i = 0; i < prefix.length; i++) {
      if (result[i].calls[0].status !== '0x1') throw new Error(`simulate: replayed call ${i} failed`)
    }
    const last = result[result.length - 1].calls[0]
    if (process.env.V4_E2E_DEBUG && last.status !== '0x1') console.log('reverted call', JSON.stringify(last).slice(0, 600))
    // A reverted call carries its payload in returnData on some nodes and in error.data on others.
    const payload = last.returnData && last.returnData !== '0x' ? last.returnData : last.error?.data
    return { ok: last.status === '0x1', returnData: (payload ?? '0x') as Hex, logs: last.logs ?? [], gasUsed: BigInt(last.gasUsed ?? 0), blockIndex: calls.length }
  }

  const call: E2EClient['call'] = async ({ account, to, data, value, stateOverride }) => {
    const extraOverride: Record<string, { balance?: Hex }> = {}
    for (const o of stateOverride ?? []) if (o.balance !== undefined) extraOverride[o.address] = { balance: numberToHex(o.balance) }
    const r = await simulate(
      { from: account ?? '0x0000000000000000000000000000000000000001', to, data, value: value ?? 0n },
      extraOverride,
    )
    if (!r.ok) throw new V4RevertError(decodeV4Revert(r.returnData), r.returnData)
    return { data: r.returnData }
  }

  return {
    name: `eth_simulateV1 @ block ${baseNumber}`,
    client: {
      call,
      readContract: readVia(call),
      // Only real mainnet contracts are asked for code (the oracle descriptor).
      getCode: ({ address }) => rpc.getCode({ address, blockNumber: baseNumber }),
      getBlockNumber: async () => baseNumber + BigInt(prefix.length),
      getLogs: async ({ address, event, fromBlock, toBlock }) => {
        const real =
          fromBlock <= baseNumber
            ? await rpc.getLogs({ address, event, fromBlock, toBlock: toBlock < baseNumber ? toBlock : baseNumber, strict: true })
            : []
        const simulated = decodeLogs(sentLogs, address, event).filter(
          (l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock,
        )
        return [...real, ...simulated]
      },
    },
    async send(from, tx) {
      const r = await simulate({ from, to: tx.to, data: tx.data, value: tx.value })
      if (!r.ok) throw new V4RevertError(decodeV4Revert(r.returnData), r.returnData)
      prefix.push({ from, to: tx.to, data: tx.data, value: tx.value })
      const logs: RawLog[] = r.logs.map((l: any) => ({
        address: l.address,
        topics: l.topics,
        data: l.data,
        blockNumber: baseNumber + BigInt(prefix.length),
      }))
      sentLogs.push(...logs)
      return { logs, returnData: r.returnData, gasUsed: r.gasUsed }
    },
    async setBalance(account, wei) {
      overrides[account] = { ...overrides[account], balance: numberToHex(wei) }
    },
    async setStorage(contract, slot, value) {
      overrides[contract] = { ...overrides[contract], stateDiff: { ...overrides[contract]?.stateDiff, [slot]: value } }
    },
  }
}

// ---------------------------------------------------------------- Anvil fork

export async function anvilDriver(rpcUrl: string): Promise<E2EDriver> {
  const rpc = createPublicClient({ transport: http(rpcUrl, { timeout: 120_000 }) })
  const raw = (method: string, params: unknown[]) => rpc.request({ method: method as any, params: params as any })
  const impersonated = new Set<string>()

  const call: E2EClient['call'] = async ({ account, to, data, value, stateOverride }) => {
    try {
      return await rpc.call({ account, to, data, value, stateOverride })
    } catch (error: any) {
      const payload = error?.walk?.((e: any) => typeof e?.data === 'string')?.data as Hex | undefined
      if (payload) throw new V4RevertError(decodeV4Revert(payload), payload, error)
      throw error
    }
  }

  return {
    name: `anvil fork ${rpcUrl}`,
    client: {
      call,
      readContract: readVia(call),
      getCode: ({ address }) => rpc.getCode({ address }),
      getBlockNumber: () => rpc.getBlockNumber(),
      getLogs: (args) => rpc.getLogs({ ...args, strict: true } as any),
    },
    async send(from, tx) {
      if (!impersonated.has(from)) {
        await raw('anvil_impersonateAccount', [from])
        impersonated.add(from)
      }
      // Dry-run first so a revert surfaces with its decoded reason.
      await call({ account: from, to: tx.to, data: tx.data, value: tx.value })
      const hash = (await raw('eth_sendTransaction', [
        { from, to: tx.to, data: tx.data, value: toHex(tx.value), gas: toHex(12_000_000n) },
      ])) as Hex
      const receipt = await rpc.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') throw new V4RevertError(undefined, undefined)
      return {
        logs: receipt.logs.map((l) => ({ address: l.address, topics: l.topics as Hex[], data: l.data, blockNumber: l.blockNumber })),
        returnData: '0x',
        gasUsed: receipt.gasUsed,
      }
    },
    async setBalance(account, wei) {
      await raw('anvil_setBalance', [account, toHex(wei)])
    },
    async setStorage(contract, slot, value) {
      await raw('anvil_setStorageAt', [contract, slot, value])
    },
  }
}
