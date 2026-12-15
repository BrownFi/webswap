#!/usr/bin/env node
/**
 * BrownFi V4 end-to-end on a local Anvil fork of OP Mainnet.
 *
 *   node scripts/v4-fork.mjs                 # fork, run the E2E flow, stop Anvil
 *   node scripts/v4-fork.mjs --keep          # ...and leave the fork running for the dev server
 *   node scripts/v4-fork.mjs --rpc <url> --port 8547 --anvil <path-to-anvil>
 *
 * What it does:
 *   1. starts `anvil --fork-url <rpc> --port <port> --chain-id 10`
 *      (default rpc https://mainnet.optimism.io; https://optimism-rpc.publicnode.com
 *      and https://optimism.drpc.org also work);
 *   2. runs src/lib/sdk/v4/__tests__/fork.e2e.test.ts against it (V4_FORK=1). That
 *      test impersonates the RC1 admin/curator, pushes real signed Pyth prices from
 *      the BE proxy, creates the private WETH/USDC pool with the contracts' fork
 *      fixture parameters, grants deposit access to the test wallet AND the Router,
 *      then swaps (exact in / exact out), adds liquidity, claims fees and removes
 *      liquidity through the app's own SDK modules, asserting every balance change;
 *   3. with --keep, leaves Anvil up with that pool in place so the app can be
 *      clicked through against the fork (instructions are printed).
 *
 * Nothing here can reach real OP Mainnet state: every transaction goes to the fork.
 * Needs Foundry (https://getfoundry.sh). No local node available? The same flow
 * runs without one through eth_simulateV1:
 *   V4_SIM=1 npx vitest run src/lib/sdk/v4/__tests__/fork.e2e.test.ts
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const option = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

const forkUrl = option('rpc', process.env.OP_RPC_URL ?? 'https://mainnet.optimism.io')
const port = option('port', '8547')
const keep = flag('keep')
const rpc = `http://127.0.0.1:${port}`
const exe = process.platform === 'win32' ? 'anvil.exe' : 'anvil'
const installed = join(homedir(), '.foundry', 'bin', exe)
const anvilPath = option('anvil', existsSync(installed) ? installed : 'anvil')

/** Anvil's account #0. A PUBLIC test key that only ever holds fork funds — never use it on a real network. */
const TEST_ACCOUNT = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266'
const TEST_KEY = '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function blockNumber() {
  const response = await fetch(rpc, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
  })
  return Number.parseInt((await response.json()).result, 16)
}

function run(command, commandArgs, env) {
  return new Promise((resolve) => {
    const child = spawn(command, commandArgs, { stdio: 'inherit', env: { ...process.env, ...env }, shell: process.platform === 'win32' })
    child.on('exit', (code) => resolve(code ?? 1))
    child.on('error', () => resolve(1))
  })
}

console.log(`Starting ${anvilPath} — fork of ${forkUrl} on ${rpc}`)
let anvil
let anvilFailed
try {
  anvil = spawn(anvilPath, ['--fork-url', forkUrl, '--port', port, '--chain-id', '10'], { stdio: ['ignore', 'ignore', 'inherit'] })
  anvil.on('error', (error) => (anvilFailed = error))
  anvil.on('exit', (code) => (anvilFailed ??= new Error(`anvil exited with code ${code}`)))
} catch (error) {
  // Windows reports a binary it refuses to run (e.g. blocked by an application-control policy) here.
  anvilFailed = error
}
const stopAnvil = () => {
  if (anvil && anvil.exitCode === null) anvil.kill()
}
process.on('SIGINT', () => {
  stopAnvil()
  process.exit(130)
})

let ready = false
for (let attempt = 0; attempt < 60 && !anvilFailed && !ready; attempt++) {
  await sleep(1000)
  try {
    console.log(`Fork is up at block ${await blockNumber()}`)
    ready = true
  } catch {
    // not listening yet
  }
}
if (!ready) {
  stopAnvil()
  console.error(
    `Could not start Anvil (${anvilFailed?.message ?? 'no answer on ' + rpc}).\n` +
      'Install Foundry (https://getfoundry.sh) or pass --anvil <path>. If this machine blocks the binary,\n' +
      'run the same flow without a local node: V4_SIM=1 npx vitest run src/lib/sdk/v4/__tests__/fork.e2e.test.ts',
  )
  process.exit(1)
}

const code = await run(
  'npx',
  ['vitest', 'run', 'src/lib/sdk/v4/__tests__/fork.e2e.test.ts', '--reporter=verbose', '--silent=false'],
  { V4_FORK: '1', V4_FORK_RPC: rpc },
)

if (!keep || code !== 0) {
  stopAnvil()
  process.exit(code)
}

console.log(`
The fork stays up at ${rpc} with the private WETH/USDC pool created and seeded.

Click through the app against it:
  1. In another terminal (do NOT put these in .env — they are for this session only):
       VITE_RPC_OVERRIDE_CHAIN=10 VITE_RPC_OVERRIDE_URL=${rpc} npm run dev
     The override is honoured by the dev server only; production builds ignore it.
  2. In the wallet, add a network: RPC ${rpc}, chain id 10, symbol ETH
     (or edit the RPC of the existing "OP Mainnet" entry and change it back afterwards).
  3. Import the fork test account — it has ETH, WETH and USDC on the fork and deposit access:
       address ${TEST_ACCOUNT}
       key     ${TEST_KEY}
     This is Anvil's public test key. Never send real funds to it.
  4. Open /swap, /pool, /add and /remove on OP Mainnet.

The Pyth payloads are real and move with the market, while the fork's Uniswap v3 TWAP is
frozen at the fork block: after some hours the pool can start answering "Price sources
disagree". Restart this script to get a fresh fork.

Ctrl+C stops Anvil.`)
await new Promise(() => {})
