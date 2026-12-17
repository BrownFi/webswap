// @vitest-environment node
/**
 * V4 END-TO-END: create a private WETH/USDC pool the way the contract team will,
 * then drive the app's own SDK modules through discover → quote → swap (exact in
 * and exact out) → preview + add liquidity → claim fees → remove liquidity.
 * Skipped by default. Nothing is ever sent to real OP Mainnet. Two ways to run it:
 *
 *   # 1. Anvil fork (real transactions on a local fork) — see scripts/v4-fork.mjs
 *   node scripts/v4-fork.mjs
 *   #    or against a fork you started yourself:
 *   V4_FORK=1 V4_FORK_RPC=http://127.0.0.1:8547 npx vitest run src/lib/sdk/v4/__tests__/fork.e2e.test.ts
 *
 *   # 2. No local node: eth_simulateV1 on a real OP RPC, pinned to one block
 *   V4_SIM=1 npx vitest run src/lib/sdk/v4/__tests__/fork.e2e.test.ts
 *
 * Pyth payloads are the real signed ones from the BE proxy; they verify against the
 * real Pyth contract state in both modes.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import {
  encodeAbiParameters,
  encodeFunctionData,
  formatUnits,
  keccak256,
  numberToHex,
  parseAbi,
  parseEther,
  parseUnits,
  type Address,
  type Hex,
} from 'viem'
import {
  V4_DEPLOYMENTS,
  V4RevertError,
  buildV4AddLiquidityTx,
  buildV4ClaimFeesTx,
  buildV4RemoveLiquidityTx,
  buildV4SetParamsTx,
  buildV4SwapTx,
  fetchV4ParamContext,
  validateV4Params,
  clearV4PoolScanCache,
  configAbi,
  describeV4Error,
  factoryAbi,
  fetchV4Claimable,
  fetchV4DepositAccess,
  fetchV4OracleConfig,
  fetchV4Pool,
  fetchV4PoolPythUpdate,
  fetchV4Pools,
  minAfterSlippage,
  previewV4AddLiquidity,
  pythAbi,
  quoteV4ExactInput,
  quoteV4ExactOutput,
  v4DepositGate,
  v4PoolUsdPrices,
  v4PriceImpact,
  v4RemovePreview,
  v4SwapDirection,
  v4SwapLimit,
  type V4Pool,
  type V4PythUpdate,
  type V4TxRequest,
} from '..'
import { deployment10 } from '../generated/deployment10'
import { anvilDriver, simDriver, type E2EDriver } from './e2e/driver'

const mode = process.env.V4_FORK === '1' ? 'fork' : process.env.V4_SIM === '1' ? 'sim' : undefined
const op = V4_DEPLOYMENTS[10]
const WETH = op.tokens.weth
const USDC = op.tokens.usdc

/** Admin / curator of the RC1 deployment (deployments/optimism/rc1/frontend.json). */
const ADMIN: Address = '0xBe9536bEF1137915Dcb047BB7a915ee9b0961DE4'
/** Anvil's well-known account #0 — a public test key, never a real wallet. */
const TRADER: Address = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
/** A second wallet with no deposit access, for the private-pool gate. */
const STRANGER: Address = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8'

/** Pool parameters of the contracts' own OP fork fixture (contracts/test/fork/G1OptimismFork.t.sol). */
const FIXTURE_PARAMS = {
  kBase: 100_000_000,
  kQuote: 100_000_000,
  lambda: 0,
  fee: 300_000,
  compress: 30_000_000,
  sellSpread: 200_000,
  buySpread: 200_000,
  gamma: 80_000_000,
  disThreshold: 10_000_000,
  ammDisThreshold: 100_000,
  wLeg1: 70_000_000,
} as const
const SEED_BASE = parseEther('10')
const SLIPPAGE_BPS = 50
const DEADLINE = 2n ** 63n

const erc20 = parseAbi([
  'function balanceOf(address) view returns (uint256)',
  'function approve(address,uint256) returns (bool)',
  'function deposit() payable',
])
/** USDC on OP is a FiatToken proxy; balances live in mapping slot 9. */
const usdcBalanceSlot = (holder: Address) =>
  keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [holder, 9n]))

const fmt = (raw: bigint, decimals: number) => formatUnits(raw, decimals)
/**
 * A quote and its execution run in different blocks, and the pool's reference price
 * blends a Uniswap v3 TWAP that moves with the block timestamp — so the executed
 * amount tracks the quote closely but not to the wei. Slippage bounds cover the gap.
 */
const expectClose = (actual: bigint, quoted: bigint, toleranceBps = 10n) => {
  const diff = actual > quoted ? actual - quoted : quoted - actual
  expect(diff * 10_000n, `${actual} vs quote ${quoted}`).toBeLessThanOrEqual(quoted * toleranceBps)
}

describe.skipIf(!mode)(`V4 end-to-end on OP (${mode ?? 'skipped'})`, () => {
  let driver: E2EDriver
  let pool: V4Pool
  let poolId: Hex

  const balanceOf = (token: Address, holder: Address): Promise<bigint> =>
    driver.client.readContract({ address: token, abi: erc20, functionName: 'balanceOf', args: [holder] })
  const approve = (from: Address, token: Address, spender: Address, amount: bigint) =>
    driver.send(from, { to: token, data: encodeFunctionData({ abi: erc20, functionName: 'approve', args: [spender, amount] }), value: 0n })
  const freshUpdate = (): Promise<V4PythUpdate> => fetchV4PoolPythUpdate(driver.client as any, op, deployment10.oracleId)
  const refreshPool = async () => (pool = await fetchV4Pool(driver.client as any, op, poolId))
  const balances = async (holder: Address) => ({ weth: await balanceOf(WETH, holder), usdc: await balanceOf(USDC, holder) })

  beforeAll(async () => {
    clearV4PoolScanCache()
    driver =
      mode === 'fork'
        ? await anvilDriver(process.env.V4_FORK_RPC ?? 'http://127.0.0.1:8547')
        : await simDriver(process.env.V4_SIM_RPC ?? 'https://mainnet.optimism.io')
    console.log(`driver: ${driver.name}`)

    // --- funds -----------------------------------------------------------
    for (const who of [ADMIN, TRADER, STRANGER]) await driver.setBalance(who, parseEther('1000'))
    await driver.setStorage(USDC, usdcBalanceSlot(ADMIN), numberToHex(parseUnits('1000000', 6), { size: 32 }))
    await driver.setStorage(USDC, usdcBalanceSlot(TRADER), numberToHex(parseUnits('100000', 6), { size: 32 }))
    const wrap = (from: Address, amount: bigint) =>
      driver.send(from, { to: WETH, data: encodeFunctionData({ abi: erc20, functionName: 'deposit' }), value: amount })
    await wrap(ADMIN, parseEther('100'))
    await wrap(TRADER, parseEther('20'))
    expect(await balanceOf(USDC, TRADER)).toBe(parseUnits('100000', 6))

    // --- an existing pool (a fork set up earlier) is reused ----------------
    const existing = (await fetchV4Pools(driver.client as any, op)).find((p) => p.base === WETH && p.quote === USDC)
    if (existing) {
      poolId = existing.id
      pool = existing
      console.log(`reusing pool ${poolId}`)
    } else {
      // --- the curator creates the private pool ----------------------------
      // createPool reads the oracle, and the stored OP prices are stale: push first.
      const update = await freshUpdate()
      await driver.send(ADMIN, {
        to: op.pyth,
        data: encodeFunctionData({ abi: pythAbi, functionName: 'updatePriceFeeds', args: [update.updateData] }),
        value: update.fee,
      })
      const usd = v4PoolUsdPrices(await fetchV4OracleConfig(driver.client as any, op, deployment10.oracleId), update.prices)
      expect(usd.baseUsd).toBeGreaterThan(100)
      expect(usd.quoteUsd).toBeGreaterThan(0.9)
      const seedQuote = parseUnits(((10 * usd.baseUsd!) / usd.quoteUsd!).toFixed(6), 6)
      await approve(ADMIN, WETH, op.factory, SEED_BASE)
      await approve(ADMIN, USDC, op.factory, seedQuote)
      const created = await driver.send(ADMIN, {
        to: op.factory,
        data: encodeFunctionData({
          abi: factoryAbi,
          functionName: 'createPool',
          args: [
            {
              base: WETH,
              quote: USDC,
              params: FIXTURE_PARAMS,
              oracleId: deployment10.oracleId,
              depositMode: 1,
              seedBase: SEED_BASE,
              seedQuote,
              minShares: 1n,
              deadline: DEADLINE,
              sinkTemplateId: deployment10.templateId,
            },
          ],
        }),
        value: 0n,
      })
      console.log(`createPool: gas ${created.gasUsed}, seed 10 WETH + ${fmt(seedQuote, 6)} USDC (ETH $${usd.baseUsd})`)
      const pools = await fetchV4Pools(driver.client as any, op)
      const found = pools.find((p) => p.base === WETH && p.quote === USDC)
      expect(found, 'pool discovered from the PoolRegistered log').toBeDefined()
      poolId = found!.id
      pool = found!
    }
  }, 300_000)

  it('discovers the pool through the app’s own scan and reads it through the Lens', async () => {
    expect(pool.seeded).toBe(true)
    expect(pool.reserveBase).toBeGreaterThan(0n)
    expect(pool.lpSupply).toBeGreaterThan(0n)
    expect(pool.params.fee).toBe(FIXTURE_PARAMS.fee)
    console.log(`pool ${poolId}: reserves ${fmt(pool.reserveBase, 18)} WETH / ${fmt(pool.reserveQuote, 6)} USDC, lpSupply ${pool.lpSupply}`)
  })

  it('gates deposits on a private pool until the curator allows the user AND the Router', async () => {
    const before = await fetchV4DepositAccess(driver.client as any, op, poolId, STRANGER)
    expect(before.mode).toBe(1)
    expect(before.user).toBe(false)
    expect(v4DepositGate(before).allowed).toBe(false)

    // The contract agrees: an add from a wallet without access reverts AccessDenied.
    const update = await freshUpdate()
    const denied = buildV4AddLiquidityTx(op, {
      poolId,
      maxBase: parseEther('0.01'),
      maxQuote: parseUnits('50', 6),
      expectedShares: 0n,
      slippageBps: SLIPPAGE_BPS,
      recipient: STRANGER,
      deadline: DEADLINE,
      update,
    })
    const error = await driver.send(STRANGER, denied).catch((e) => e)
    expect(error).toBeInstanceOf(V4RevertError)
    expect((error as V4RevertError).reason).toBe('AccessDenied')
    expect(describeV4Error(error)).toMatch(/Private pool/)

    const grant = (who: Address) =>
      driver.send(ADMIN, {
        to: op.config,
        data: encodeFunctionData({ abi: configAbi, functionName: 'setDepositAccess', args: [poolId, who, true] }),
        value: 0n,
      })
    const traderAccess = await fetchV4DepositAccess(driver.client as any, op, poolId, TRADER)
    if (!traderAccess.user) await grant(TRADER)
    if (!traderAccess.router) {
      // User allowed, Router not: still blocked, with the Router message.
      const half = await fetchV4DepositAccess(driver.client as any, op, poolId, TRADER)
      expect(v4DepositGate(half)).toMatchObject({ allowed: false, blockedBy: 'router' })
      await grant(op.router)
    }
    const after = await fetchV4DepositAccess(driver.client as any, op, poolId, TRADER)
    expect(after).toMatchObject({ mode: 1, user: true, router: true })
    expect(v4DepositGate(after).allowed).toBe(true)
  }, 300_000)

  it('swaps exact-in: 0.1 WETH → USDC through the Router with fresh prices and the exact fee', async () => {
    const amountIn = parseEther('0.1')
    const direction = v4SwapDirection(pool, WETH)
    const update = await freshUpdate()
    const quoted = await quoteV4ExactInput(driver.client as any, op, { poolId, zeroForOne: direction.zeroForOne, amountIn, update })
    const usd = v4PoolUsdPrices(await fetchV4OracleConfig(driver.client as any, op, pool.oracleId), update.prices)
    const impact = v4PriceImpact({ baseIn: true, amountIn, amountOut: quoted, baseDecimals: 18, quoteDecimals: 6, referencePrice: usd.baseUsd! / usd.quoteUsd! })
    const args = { poolId, zeroForOne: direction.zeroForOne, exactIn: true, amountIn, amountOut: quoted, slippageBps: SLIPPAGE_BPS, recipient: TRADER, deadline: DEADLINE, update }
    const tx = buildV4SwapTx(op, args)
    expect(tx.value).toBe(update.fee)

    // One wei more than the fee is rejected by the Router.
    await approve(TRADER, WETH, op.router, amountIn)
    const wrongFee = await driver.send(TRADER, { ...tx, value: tx.value + 1n }).catch((e) => e)
    expect((wrongFee as V4RevertError).reason).toBe('InvalidPythFee')

    const before = await balances(TRADER)
    const sent = await driver.send(TRADER, tx)
    const after = await balances(TRADER)
    const received = after.usdc - before.usdc
    expect(before.weth - after.weth).toBe(amountIn)
    expect(received).toBeGreaterThanOrEqual(v4SwapLimit(args))
    expectClose(received, quoted)
    console.log(
      `exactInput: 0.1 WETH → ${fmt(received, 6)} USDC (quote ${fmt(quoted, 6)}, min ${fmt(v4SwapLimit(args), 6)}), ` +
        `impact vs oracle ${(impact! * 100).toFixed(4)}%, Pyth fee ${update.fee} wei, gas ${sent.gasUsed}`,
    )
  }, 300_000)

  it('swaps exact-out: USDC → exactly 0.05 WETH', async () => {
    const amountOut = parseEther('0.05')
    const direction = v4SwapDirection(pool, USDC)
    expect(direction.zeroForOne).toBe(!v4SwapDirection(pool, WETH).zeroForOne)
    const update = await freshUpdate()
    const quotedIn = await quoteV4ExactOutput(driver.client as any, op, { poolId, zeroForOne: direction.zeroForOne, amountOut, update })
    const args = { poolId, zeroForOne: direction.zeroForOne, exactIn: false, amountIn: quotedIn, amountOut, slippageBps: SLIPPAGE_BPS, recipient: TRADER, deadline: DEADLINE, update }
    const maxIn = v4SwapLimit(args)
    await approve(TRADER, USDC, op.router, maxIn)
    const before = await balances(TRADER)
    const sent = await driver.send(TRADER, buildV4SwapTx(op, args))
    const after = await balances(TRADER)
    expect(after.weth - before.weth).toBe(amountOut)
    expect(before.usdc - after.usdc).toBeLessThanOrEqual(maxIn)
    expectClose(before.usdc - after.usdc, quotedIn)
    console.log(`exactOutput: ${fmt(before.usdc - after.usdc, 6)} USDC → 0.05 WETH (max in ${fmt(maxIn, 6)}), gas ${sent.gasUsed}`)
  }, 300_000)

  it('previews and adds liquidity through the Router, then claims fees and removes it through the Core', async () => {
    await refreshPool()
    const lpBalance = (): Promise<bigint> => balanceOf(pool.lpToken, TRADER)
    const maxBase = parseEther('1')
    const maxQuote = parseUnits('10000', 6)

    // ---- add
    let update = await freshUpdate()
    const preview = await previewV4AddLiquidity(driver.client as any, op, { poolId, maxBase, maxQuote, update })
    expect(preview.shares).toBeGreaterThan(0n)
    expect(preview.baseIn).toBeLessThanOrEqual(maxBase)
    expect(preview.quoteIn).toBeLessThanOrEqual(maxQuote)
    await approve(TRADER, WETH, op.router, maxBase)
    await approve(TRADER, USDC, op.router, maxQuote)
    const addTx = buildV4AddLiquidityTx(op, { poolId, maxBase, maxQuote, expectedShares: preview.shares, slippageBps: SLIPPAGE_BPS, recipient: TRADER, deadline: DEADLINE, update })
    expect(addTx.value).toBe(update.fee)
    let before = await balances(TRADER)
    const lpBefore = await lpBalance()
    const added = await driver.send(TRADER, addTx)
    let after = await balances(TRADER)
    const shares = (await lpBalance()) - lpBefore
    expect(shares).toBeGreaterThanOrEqual(minAfterSlippage(preview.shares, SLIPPAGE_BPS))
    expectClose(shares, preview.shares)
    // Only what the pool took is gone: the Router refunded the rest.
    const spent = { weth: before.weth - after.weth, usdc: before.usdc - after.usdc }
    expect(spent.weth).toBeLessThanOrEqual(maxBase)
    expect(spent.usdc).toBeLessThanOrEqual(maxQuote)
    expectClose(spent.weth, preview.baseIn)
    expectClose(spent.usdc, preview.quoteIn)
    console.log(
      `addLiquidity: max 1 WETH + 10000 USDC → took ${fmt(spent.weth, 18)} WETH + ${fmt(spent.usdc, 6)} USDC (preview ${preview.shares} shares), ` +
        `minted ${shares} shares, gas ${added.gasUsed}`,
    )

    // ---- trade against the pool so the new position earns fees
    for (const [tokenIn, amountIn] of [[WETH, parseEther('0.2')], [USDC, parseUnits('500', 6)]] as const) {
      update = await freshUpdate()
      const { zeroForOne } = v4SwapDirection(pool, tokenIn)
      const out = await quoteV4ExactInput(driver.client as any, op, { poolId, zeroForOne, amountIn, update })
      await approve(TRADER, tokenIn, op.router, amountIn)
      await driver.send(TRADER, buildV4SwapTx(op, { poolId, zeroForOne, exactIn: true, amountIn, amountOut: out, slippageBps: SLIPPAGE_BPS, recipient: TRADER, deadline: DEADLINE, update }))
    }

    // ---- claim
    const claimable = await fetchV4Claimable(driver.client as any, op, poolId, TRADER)
    expect(claimable.baseFee + claimable.quoteFee).toBeGreaterThan(0n)
    before = await balances(TRADER)
    const claimed = await driver.send(TRADER, buildV4ClaimFeesTx(op, poolId))
    after = await balances(TRADER)
    expect(after.weth - before.weth).toBe(claimable.baseFee)
    expect(after.usdc - before.usdc).toBe(claimable.quoteFee)
    expect(await fetchV4Claimable(driver.client as any, op, poolId, TRADER)).toEqual({ baseFee: 0n, quoteFee: 0n })
    console.log(`claimFees: ${fmt(claimable.baseFee, 18)} WETH + ${fmt(claimable.quoteFee, 6)} USDC, gas ${claimed.gasUsed}`)

    // ---- remove everything (no LP approval: the Core burns the shares itself)
    await refreshPool()
    const expected = v4RemovePreview(pool, shares)
    const removeTx: V4TxRequest = buildV4RemoveLiquidityTx(op, { poolId, shares, expectedBase: expected.base, expectedQuote: expected.quote, slippageBps: SLIPPAGE_BPS, deadline: DEADLINE })
    expect(removeTx.to).toBe(op.core)
    expect(removeTx.value).toBe(0n)
    before = await balances(TRADER)
    const removed = await driver.send(TRADER, removeTx)
    after = await balances(TRADER)
    expect(after.weth - before.weth).toBe(expected.base)
    expect(after.usdc - before.usdc).toBe(expected.quote)
    expect(await lpBalance()).toBe(lpBefore)
    console.log(`removeLiquidity: ${shares} shares → ${fmt(expected.base, 18)} WETH + ${fmt(expected.quote, 6)} USDC, gas ${removed.gasUsed}`)

  }, 600_000)

  it('lets only the curator change parameters through Core.setParams, within the step limit', async () => {
    await refreshPool()
    const prev = { ...pool.params } as Record<string, number>
    // The sim driver's client has no getBlock; the wall clock stands in for the block time.
    const reader = { ...(driver.client as any), getBlock: async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000)) }) }
    const ctx = await fetchV4ParamContext(reader, op, pool.oracleId, pool.curator)
    const validate = (next: Record<string, number>) =>
      validateV4Params(next as any, prev as any, { bounds: ctx.bounds, audited: ctx.audited, lastParamUpdate: pool.lastParamUpdate, now: ctx.now })

    // Too big a step: the app flags the field, and the contract agrees.
    const tooFar = { ...prev, fee: prev.fee * 3 }
    expect(validate(tooFar).fee).toBeTruthy()
    const rejected = await driver.send(pool.curator, buildV4SetParamsTx(op, poolId, tooFar as any)).catch((e) => e)
    expect((rejected as V4RevertError).reason).toBe('InvalidPoolConfig')

    // A valid change from a wallet that is not the curator: Unauthorized.
    const next = { ...prev, fee: Math.round(prev.fee * 1.1) }
    expect(validate(next)).toEqual({})
    const stranger = await driver.send(STRANGER, buildV4SetParamsTx(op, poolId, next as any)).catch((e) => e)
    expect((stranger as V4RevertError).reason).toBe('Unauthorized')

    // The curator: lands, and the app reads the new fee back.
    const set = await driver.send(pool.curator, buildV4SetParamsTx(op, poolId, next as any))
    await refreshPool()
    expect(pool.params.fee).toBe(next.fee)
    console.log(`setParams: fee ${prev.fee} → ${pool.params.fee} (raw, 1e8 = 100%) by curator ${pool.curator}, gas ${set.gasUsed}`)
  }, 300_000)
})
