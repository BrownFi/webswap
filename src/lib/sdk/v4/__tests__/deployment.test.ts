import { describe, expect, it } from 'vitest'
import { getAbiItem, getAddress, isAddress, toEventSelector, toFunctionSelector } from 'viem'
import { ChainId } from '../../constants/chainId'
import { RPC_FALLBACKS, RPC_URLS, VERSION } from '../../constants/addresses'
import { getFactoryAddress, getInitCodeHash, getRouterAddress } from '@brownfi/sdk'
import { configAbi, coreAbi, factoryAbi, lensAbi, lpTokenAbi, pythAbi, routerAbi, v4ErrorsAbi } from '../abis'
import { V4_DEPLOYMENTS, getV4Deployment, hasV4, isV4OnlyChain } from '../addresses'

const op = V4_DEPLOYMENTS[ChainId.OP_MAINNET]

describe('V4 deployments', () => {
  it('has the OP Mainnet RC1 deployment, from the recorded contracts commit', () => {
    expect(op.chainId).toBe(10)
    expect(op.sourceCommit).toBe('24bbcb9c0fe30432d6dc726458cef00057707999')
    // Pinned on purpose: a wrong address here sends user funds to the wrong contract.
    expect(op.core).toBe('0x8612c39F6c59630fBcD47fF2bA219420b4BDEA88')
    expect(op.config).toBe('0x68bc42F886ddf6a4b0B90a9496493dA1f8304536')
    expect(op.factory).toBe('0xd3817f2F9Ef19f838175E9879686Bb2E60893343')
    expect(op.lens).toBe('0x940275246ABAfCc62742c1Cdcd6bE44b262D377f')
    expect(op.router).toBe('0x0c6fffcb5cEf1c9Ee76323a2986Efa97fD7177C7')
    expect(op.pyth).toBe('0xff1a0f4744e8582DF1aE09D5611b887B6a12925C')
    expect(op.tokens).toEqual({
      weth: '0x4200000000000000000000000000000000000006',
      usdc: '0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85',
    })
    expect(op.pythFeedIds).toEqual({
      'ETH/USD': '0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace',
      'USDC/USD': '0xeaa020c61cc479712813461ce153894a96a6c00b21ed0cfc2798d1f9a9e9c94a',
    })
  })

  it('stores every address checksummed and scans from the Core creation block', () => {
    for (const d of Object.values(V4_DEPLOYMENTS)) {
      const addresses = [
        d.core,
        d.config,
        d.factory,
        d.lens,
        d.router,
        d.lpImplementation,
        d.poolManager,
        d.pyth,
        d.multicall3,
        d.tokens.weth,
        d.tokens.usdc,
      ]
      for (const address of addresses) {
        expect(isAddress(address)).toBe(true)
        expect(getAddress(address)).toBe(address)
      }
      expect(new Set(addresses).size).toBe(addresses.length)
      expect(d.coreDeployBlock).toBeGreaterThan(0n)
    }
    // Core was created in block 160856909; verification ran at 160857427.
    expect(op.coreDeployBlock).toBe(160856909n)
  })

  it('knows which chains have V4 and which are V4-only', () => {
    expect(hasV4(ChainId.OP_MAINNET)).toBe(true)
    expect(isV4OnlyChain(ChainId.OP_MAINNET)).toBe(true)
    for (const chainId of [ChainId.BASE_MAINNET, ChainId.ROBINHOOD_MAINNET, ChainId.HEMI_MAINNET, undefined, null]) {
      expect(hasV4(chainId)).toBe(false)
      expect(isV4OnlyChain(chainId)).toBe(false)
      expect(getV4Deployment(chainId)).toBeUndefined()
    }
  })

  it('has RPC endpoints for every V4 chain', () => {
    for (const chainId of Object.keys(V4_DEPLOYMENTS).map(Number)) {
      expect(RPC_FALLBACKS[chainId]?.length).toBeGreaterThan(1)
      expect(RPC_FALLBACKS[chainId][0]).toBe(RPC_URLS[chainId])
    }
  })
})

describe('V4 ABIs', () => {
  const names = (abi: readonly { type: string; name?: string }[], type: string) =>
    abi.filter((item) => item.type === type).map((item) => item.name)

  it('carry the entry points the FE calls', () => {
    expect(names(routerAbi, 'function')).toEqual(
      expect.arrayContaining([
        'exactInput',
        'exactOutput',
        'addLiquidity',
        'quoteExactInput',
        'quoteExactOutput',
        'maxExactOut',
      ]),
    )
    expect(names(lensAbi, 'function')).toEqual(expect.arrayContaining(['getPool', 'previewAddLiquidity', 'claimable']))
    expect(names(coreAbi, 'function')).toEqual(expect.arrayContaining(['removeLiquidity', 'claimFees']))
    expect(names(coreAbi, 'event')).toEqual(
      expect.arrayContaining(['PoolRegistered', 'LiquidityAdded', 'LiquidityRemoved', 'BrownFiSwap']),
    )
    expect(names(configAbi, 'function')).toEqual(expect.arrayContaining(['canDeposit', 'oracleData', 'paused']))
    expect(names(factoryAbi, 'function')).toContain('createPool')
    expect(names(lpTokenAbi, 'function')).toEqual(expect.arrayContaining(['balanceOf', 'totalSupply', 'claimable']))
    expect(names(pythAbi, 'function')).toEqual(['getUpdateFee', 'updatePriceFeeds'])
  })

  it('match the Solidity signatures the Router was built with', () => {
    // BFV4Router.sol — a changed argument order would silently swap amounts.
    const signature = (name: 'exactInput' | 'exactOutput' | 'addLiquidity' | 'quoteExactInput' | 'maxExactOut') =>
      toFunctionSelector(getAbiItem({ abi: routerAbi, name }))
    expect(signature('exactInput')).toBe(
      toFunctionSelector('exactInput(bytes32,bool,uint256,uint256,address,uint256,bytes[])'),
    )
    expect(signature('exactOutput')).toBe(
      toFunctionSelector('exactOutput(bytes32,bool,uint256,uint256,address,uint256,bytes[])'),
    )
    expect(signature('addLiquidity')).toBe(
      toFunctionSelector('addLiquidity(bytes32,uint256,uint256,uint256,address,uint64,bytes[])'),
    )
    expect(signature('quoteExactInput')).toBe(toFunctionSelector('quoteExactInput(bytes32,bool,uint256)'))
    expect(signature('maxExactOut')).toBe(toFunctionSelector('maxExactOut(bytes32,bool)'))
    expect(toEventSelector(getAbiItem({ abi: coreAbi, name: 'PoolRegistered' }))).toBe(
      toEventSelector('PoolRegistered(bytes32,address,address,address,bytes32,address,address)'),
    )
    expect(toFunctionSelector(getAbiItem({ abi: coreAbi, name: 'removeLiquidity' }))).toBe(
      toFunctionSelector('removeLiquidity(bytes32,uint256,uint256,uint256,uint64)'),
    )
  })

  it('marks the payable Router methods payable and the quotes nonpayable', () => {
    const functions: readonly { type: string; name?: string; stateMutability?: string }[] = routerAbi
    const mutability = (name: string) =>
      functions.find((item) => item.type === 'function' && item.name === name)?.stateMutability
    for (const name of ['exactInput', 'exactOutput', 'addLiquidity']) expect(mutability(name)).toBe('payable')
    for (const name of ['quoteExactInput', 'quoteExactOutput', 'maxExactOut'])
      expect(mutability(name)).toBe('nonpayable')
  })

  it('lists the oracle errors the deployed ABIs leave out', () => {
    const errors = names(v4ErrorsAbi, 'error')
    expect(errors).toEqual(
      expect.arrayContaining(['StaleFeed', 'LowConfidence', 'FeedQuorumNotMet', 'InvalidPythFee', 'WrappedError']),
    )
    expect(new Set(errors).size).toBe(errors.length)
  })
})

describe('the V2/V3 address getters never answer for V4', () => {
  it('returns no router or factory, and a placeholder init code hash', () => {
    expect(getRouterAddress(ChainId.OP_MAINNET, VERSION.V4)).toBe('')
    expect(getFactoryAddress(ChainId.OP_MAINNET, VERSION.V4)).toBe('')
    // Bera has V1 maps: before, an unknown version fell through to them.
    expect(getRouterAddress(ChainId.BERA_MAINNET, VERSION.V4)).toBe('')
    expect(getFactoryAddress(ChainId.BERA_MAINNET, VERSION.V4)).toBe('')
    expect(getInitCodeHash(ChainId.OP_MAINNET, VERSION.V4)).toMatch(/^0x[0-9a-f]{64}$/)
    expect(getInitCodeHash(ChainId.HEMI_MAINNET, VERSION.V4)).toMatch(/^0x[0-9a-f]{64}$/)
  })
})
