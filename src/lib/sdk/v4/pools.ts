import { getAbiItem, type Address, type ContractFunctionReturnType, type Hex, type PublicClient } from 'viem'
import { coreAbi, lensAbi } from './abis'
import type { V4Deployment } from './addresses'
import { sortCurrencies } from './poolKey'

/** BFV4Types.PoolView, exactly as Lens.getPool returns it. */
export type V4PoolView = ContractFunctionReturnType<typeof lensAbi, 'view', 'getPool'>

/** A pool as the FE uses it: its id, the Lens view and the sorted v4 currencies. */
export interface V4Pool extends V4PoolView {
  id: Hex
  currency0: Address
  currency1: Address
}

/** One Core `PoolRegistered` event. */
export interface V4PoolRegistration {
  id: Hex
  curator: Address
  base: Address
  quote: Address
  oracleId: Hex
  lpToken: Address
  sink: Address
  blockNumber: bigint
}

const POOL_REGISTERED = getAbiItem({ abi: coreAbi, name: 'PoolRegistered' })

/**
 * Widest eth_getLogs range the scan asks for. 10,000 is the limit of the official OP
 * node, the one public endpoint that serves historical ranges (see RPC_FALLBACKS).
 */
export const V4_LOG_CHUNK = 10_000n
const SCAN_CONCURRENCY = 4
/** Blocks re-read at the start of every scan, so a reorged-in registration is not missed. */
const REORG_MARGIN = 64n

/** Inclusive [from, to] windows of at most `size` blocks covering fromBlock..toBlock. */
export function blockChunks(fromBlock: bigint, toBlock: bigint, size: bigint = V4_LOG_CHUNK): [bigint, bigint][] {
  const chunks: [bigint, bigint][] = []
  for (let from = fromBlock; from <= toBlock; from += size) {
    const to = from + size - 1n
    chunks.push([from, to < toBlock ? to : toBlock])
  }
  return chunks
}

interface ScanState {
  /** Every block up to and including this one has been scanned. */
  scannedTo: bigint
  registrations: V4PoolRegistration[]
}

// V4 has no on-chain pool list and no indexer yet: the PoolRegistered log is the
// only way to enumerate pools. A scan from the Core deployment block costs one
// request per 10,000 blocks (~5.5 h of OP blocks), so what has been scanned is
// kept — in memory for the session and in localStorage across visits — and each
// later scan reads only the blocks since.
const scanCache = new Map<string, ScanState>()
const scanKey = (d: V4Deployment) => `brownfi:v4:pools:${d.chainId}:${d.core.toLowerCase()}`

function loadScan(deployment: V4Deployment): ScanState | undefined {
  const key = scanKey(deployment)
  const cached = scanCache.get(key)
  if (cached) return cached
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(key)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as {
      scannedTo: string
      registrations: (Omit<V4PoolRegistration, 'blockNumber'> & { blockNumber: string })[]
    }
    return {
      scannedTo: BigInt(parsed.scannedTo),
      registrations: parsed.registrations.map((r) => ({ ...r, blockNumber: BigInt(r.blockNumber) })),
    }
  } catch {
    return undefined
  }
}

function saveScan(deployment: V4Deployment, state: ScanState) {
  const key = scanKey(deployment)
  scanCache.set(key, state)
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(
      key,
      JSON.stringify({
        scannedTo: state.scannedTo.toString(),
        registrations: state.registrations.map((r) => ({ ...r, blockNumber: r.blockNumber.toString() })),
      }),
    )
  } catch {
    // Storage full or blocked: the in-memory copy still serves this session.
  }
}

/** Test hook: forget every cached scan. */
export function clearV4PoolScanCache() {
  scanCache.clear()
}

type LogClient = Pick<PublicClient, 'getLogs' | 'getBlockNumber'>

/**
 * Every pool registered on the Core, oldest first. Reads PoolRegistered logs from the
 * Core deployment block (or from where the previous scan stopped) to the chain head,
 * in windows of V4_LOG_CHUNK blocks.
 */
export async function fetchV4PoolRegistrations(
  client: LogClient,
  deployment: V4Deployment,
): Promise<V4PoolRegistration[]> {
  const previous = loadScan(deployment)
  const head = await client.getBlockNumber()
  const resumeFrom = previous ? previous.scannedTo + 1n - REORG_MARGIN : deployment.coreDeployBlock
  const fromBlock = resumeFrom > deployment.coreDeployBlock ? resumeFrom : deployment.coreDeployBlock

  const found = new Map<string, V4PoolRegistration>()
  // Keep what lies below the re-read margin; the margin itself is read again.
  for (const r of previous?.registrations ?? []) if (r.blockNumber < fromBlock) found.set(r.id, r)

  const chunks = blockChunks(fromBlock, head)
  for (let i = 0; i < chunks.length; i += SCAN_CONCURRENCY) {
    const batch = await Promise.all(
      chunks
        .slice(i, i + SCAN_CONCURRENCY)
        .map(([from, to]) =>
          client.getLogs({
            address: deployment.core,
            event: POOL_REGISTERED,
            fromBlock: from,
            toBlock: to,
            strict: true,
          }),
        ),
    )
    for (const log of batch.flat()) {
      found.set(log.args.id, { ...log.args, blockNumber: log.blockNumber })
    }
  }

  const registrations = [...found.values()].sort((a, b) =>
    a.blockNumber < b.blockNumber ? -1 : a.blockNumber > b.blockNumber ? 1 : 0,
  )
  saveScan(deployment, { scannedTo: head, registrations })
  return registrations
}

/** Lens.getPool(id), with the v4 currency order attached. Reverts UnknownPool for an unregistered id. */
export async function fetchV4Pool(
  client: Pick<PublicClient, 'readContract'>,
  deployment: V4Deployment,
  id: Hex,
): Promise<V4Pool> {
  const view = await client.readContract({
    address: deployment.lens,
    abi: lensAbi,
    functionName: 'getPool',
    args: [id],
  })
  const [currency0, currency1] = sortCurrencies(view.base, view.quote)
  return { ...view, id, currency0, currency1 }
}

/** Discover every pool and read its current state. */
export async function fetchV4Pools(
  client: LogClient & Pick<PublicClient, 'readContract'>,
  deployment: V4Deployment,
): Promise<V4Pool[]> {
  const registrations = await fetchV4PoolRegistrations(client, deployment)
  return Promise.all(registrations.map((r) => fetchV4Pool(client, deployment, r.id)))
}

/** LP fees a holder can claim (Core.claimFees), in base and quote units. */
export async function fetchV4Claimable(
  client: Pick<PublicClient, 'readContract'>,
  deployment: V4Deployment,
  id: Hex,
  holder: Address,
): Promise<{ baseFee: bigint; quoteFee: bigint }> {
  const [baseFee, quoteFee] = await client.readContract({
    address: deployment.lens,
    abi: lensAbi,
    functionName: 'claimable',
    args: [id, holder],
  })
  return { baseFee, quoteFee }
}
