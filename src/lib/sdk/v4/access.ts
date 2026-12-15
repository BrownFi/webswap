import type { Address, Hex, PublicClient } from 'viem'
import { configAbi } from './abis'
import type { V4Deployment } from './addresses'

/**
 * Who may add liquidity to a pool (BFV4Config deposit modes).
 *
 * depositMode 0 = open: anyone can deposit. depositMode 1 = restricted ("private"
 * pool): only addresses the pool's curator allowed with setDepositAccess.
 * Deposits go through the Router, and Router.addLiquidity checks BOTH the caller
 * and the Router itself (the Core then sees the Router as the depositor), so on a
 * restricted pool the curator has to allow the user AND the Router.
 * Swapping, removing liquidity and claiming fees are never restricted.
 */
export const V4_DEPOSIT_MODE = { OPEN: 0, RESTRICTED: 1 } as const

export interface V4DepositAccess {
  mode: number
  /** Config.canDeposit(id, user). Undefined when no user address was given. */
  user: boolean | undefined
  /** Config.canDeposit(id, router). */
  router: boolean
}

export async function fetchV4DepositAccess(
  client: Pick<PublicClient, 'readContract'>,
  deployment: V4Deployment,
  id: Hex,
  user: Address | undefined,
): Promise<V4DepositAccess> {
  const canDeposit = (depositor: Address) =>
    client.readContract({ address: deployment.config, abi: configAbi, functionName: 'canDeposit', args: [id, depositor] })
  const [mode, router, userAllowed] = await Promise.all([
    client.readContract({ address: deployment.config, abi: configAbi, functionName: 'depositMode', args: [id] }),
    canDeposit(deployment.router),
    user ? canDeposit(user) : Promise.resolve(undefined),
  ])
  return { mode: Number(mode), router, user: userAllowed }
}

export type V4DepositBlock = 'router' | 'user'

export interface V4DepositGate {
  /** True only when the deposit would pass Router.addLiquidity's access check. */
  allowed: boolean
  blockedBy?: V4DepositBlock
  message?: string
}

/** Can this user deposit through the Router, and if not, what to tell them. */
export function v4DepositGate(access: V4DepositAccess | undefined): V4DepositGate {
  if (!access) return { allowed: false }
  if (!access.router) {
    return {
      allowed: false,
      blockedBy: 'router',
      message:
        'This is a private pool and its curator has not enabled deposits through the BrownFi router yet. Nobody can add liquidity from the app until they do.',
    }
  }
  if (access.user === false) {
    return {
      allowed: false,
      blockedBy: 'user',
      message:
        'This is a private pool. Your wallet is not on its list of allowed depositors — ask the pool curator for access. You can still swap on it.',
    }
  }
  if (access.user === undefined) return { allowed: false }
  return { allowed: true }
}
