import { describe, expect, it } from 'vitest'
import { evmTxDetail } from '../src/tx/evm.js'
import { instructionNames, solanaTxDetail } from '../src/tx/solana.js'
import { WSOL } from '../src/util.js'
import { W } from './helpers.js'

const JITO = '96gYZGLnJYVFmbjzopPSU6QiEV5fGqZNyN9nmNhvrZU5'
const key = (pubkey: string, signer = false) => ({ pubkey, signer, writable: true, source: 'transaction' })
const tb = (accountIndex: number, mint: string, amount: string, owner = W, decimals = 6) => ({
  accountIndex,
  mint,
  owner,
  uiTokenAmount: { amount, decimals },
})
const sys = (type: string, info: Record<string, unknown>) => ({ program: 'system', parsed: { type, info } })

describe('solanaTxDetail', () => {
  // keys: 0 wallet, 1 new JUP ATA, 2 closed BONK ATA, 3 Jito tip account, 4 USDC ATA
  const raw = {
    blockTime: 1772366400,
    transaction: {
      signatures: ['sig1'],
      message: {
        accountKeys: [key(W, true), key('newAta'), key('closedAta'), key(JITO), key('usdcAta')],
        instructions: [sys('transfer', { source: W, destination: JITO, lamports: 100000 })],
      },
    },
    meta: {
      err: null,
      fee: 5000,
      preBalances: [10_000_000_000, 0, 2039280, 1_000_000_000, 2039280],
      postBalances: [10_000_000_000 - 105000, 2039280, 0, 1_000_100_000, 2039280],
      preTokenBalances: [tb(2, 'BONK', '0', W, 5), tb(4, 'USDC', '10000000')],
      postTokenBalances: [tb(1, 'JUP', '5000000'), tb(4, 'USDC', '0')],
      innerInstructions: [
        {
          index: 1,
          instructions: [
            sys('createAccount', { source: W, newAccount: 'newAta', lamports: 2039280, space: 165 }),
            { program: 'spl-token', parsed: { type: 'closeAccount', info: { account: 'closedAta', destination: W, owner: W } } },
          ],
        },
      ],
      logMessages: ['Program log: Instruction: Route', 'Program log: Instruction: CloseAccount', 'Program log: Instruction: Route'],
    },
  }

  it('finds the fee, the tip, rent paid and refunded, and nets them out of the SOL delta', () => {
    const d = solanaTxDetail(raw, W)
    expect(d.txHash).toBe('sig1')
    expect(d.fee).toEqual([{ asset: WSOL, raw: 5000n }])
    expect(d.tips).toEqual([{ asset: WSOL, raw: 100000n, to: JITO }])
    expect(d.rent).toEqual([
      { account: 'newAta', raw: 2039280n, dir: 'paid' },
      { account: 'closedAta', raw: 2039280n, dir: 'refunded' },
    ])
    expect(d.deltas).toEqual([
      { asset: 'USDC', raw: -10000000n, decimals: 6 },
      { asset: 'JUP', raw: 5000000n, decimals: 6 },
    ])
    expect(instructionNames(raw)).toEqual(['Route', 'CloseAccount'])
  })

  it('books no fee when someone else paid it', () => {
    const relayed = structuredClone(raw)
    relayed.transaction.message.accountKeys.unshift(key('relayer', true))
    relayed.meta.preBalances.unshift(1e9)
    relayed.meta.postBalances.unshift(1e9 - 5000)
    for (const t of [...relayed.meta.preTokenBalances, ...relayed.meta.postTokenBalances]) t.accountIndex++
    const d = solanaTxDetail(relayed, W)
    expect(d.feePayer).toBe('relayer')
    expect(d.fee).toEqual([])
    // the wallet's own lamports no longer pay the fee, so 5000 lamports are left over as SOL
    expect(d.deltas.find((x) => x.asset === WSOL)?.raw).toBe(-5000n)
  })

  it('separates rent from wrapped SOL in a wSOL account that stays open', () => {
    const wrap = {
      blockTime: 1772366400,
      transaction: { signatures: ['sig2'], message: { accountKeys: [key(W, true), key('wsolAta')], instructions: [] } },
      meta: {
        err: null,
        fee: 5000,
        preBalances: [5_000_000_000, 0],
        postBalances: [5_000_000_000 - 5000 - 1_002_039_280, 1_002_039_280],
        preTokenBalances: [],
        postTokenBalances: [tb(1, WSOL, '1000000000', W, 9)],
        innerInstructions: [{ index: 0, instructions: [sys('createAccount', { source: W, newAccount: 'wsolAta', lamports: 1_002_039_280 })] }],
        logMessages: [],
      },
    }
    const d = solanaTxDetail(wrap, W)
    expect(d.rent).toEqual([{ account: 'wsolAta', raw: 2039280n, dir: 'paid' }])
    expect(d.deltas).toEqual([]) // wrapping SOL is not a change in SOL
  })

  it('a failed transaction still cost its fee, nothing else', () => {
    const failed = structuredClone(raw) as any
    failed.meta.err = { InstructionError: [0, 'Custom'] }
    const d = solanaTxDetail(failed, W)
    expect(d.ok).toBe(false)
    expect(d.fee).toEqual([{ asset: WSOL, raw: 5000n }])
    expect(d.deltas).toEqual([])
    expect(d.rent).toEqual([])
  })
})

describe('evmTxDetail', () => {
  const me = '0x' + '11'.repeat(20)
  const pool = '0x' + '22'.repeat(20)
  const pad = (a: string) => '0x' + a.slice(2).padStart(64, '0')
  const T = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'

  it('adds the L1 fee and reads ERC-20 transfers to and from the wallet', () => {
    const d = evmTxDetail(
      {
        tx: { hash: '0xabc', from: me, to: pool, value: '0x0' },
        receipt: {
          status: '0x1',
          gasUsed: '0x5208', // 21000
          effectiveGasPrice: '0x3b9aca00', // 1 gwei
          l1Fee: '0x2540be400', // 1e10
          logs: [
            { address: '0xUSDC', topics: [T, pad(me), pad(pool)], data: '0x' + (5_000_000).toString(16) },
            { address: '0xWETH', topics: [T, pad(pool), pad(me)], data: '0x' + (10n ** 15n).toString(16) },
            // an NFT transfer (4 topics) is not a token amount
            { address: '0xNFT', topics: [T, pad(pool), pad(me), pad('0x01')], data: '0x' },
          ],
        },
        blockTimestamp: '0x69a4f000',
      },
      me,
      'eip155:8453',
    )
    expect(d.fee).toEqual([{ asset: 'native', raw: 21000n * 1_000_000_000n + 10_000_000_000n }])
    expect(d.deltas).toEqual([
      { asset: '0xusdc', raw: -5_000_000n },
      { asset: '0xweth', raw: 10n ** 15n },
    ])
  })

  it('books no fee for a transaction a relayer sent', () => {
    const d = evmTxDetail({ tx: { from: '0x' + '99'.repeat(20) }, receipt: { status: '0x1', gasUsed: '0x1', effectiveGasPrice: '0x1', logs: [] } }, me, 'eip155:1')
    expect(d.fee).toEqual([])
  })
})
