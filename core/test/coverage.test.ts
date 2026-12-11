import { describe, expect, it } from 'vitest'
import { classify, coverageGate } from '../src/coverage.js'
import { W } from './helpers.js'

const logs = (...names: string[]) => ({ meta: { logMessages: names.map((n) => `Program log: Instruction: ${n}`) } })

describe('classify', () => {
  it('books the misses from docs/coverage.md the way the table says', () => {
    expect(classify('project0', ['MarginfiAccountInitializePda'])).toBe('setup')
    expect(classify('project0', ['SyncIndexerFlags'])).toBe('setup') // seen on mainnet, moves nothing
    expect(classify('jupiter-lend', ['InitPosition', 'MintTo', 'InitializeAccount3'])).toBe('setup')
    expect(classify('kamino', ['RefreshReserve', 'RefreshObligation', 'RolloverFixedTermBorrow'])).toBe('economic')
  })
  it('finds the money-moving names per venue', () => {
    expect(classify('kamino', ['RefreshReserve', 'DepositReserveLiquidityAndObligationCollateralV2', 'Transfer'])).toBe('economic')
    expect(classify('kamino', ['WithdrawObligationCollateralAndRedeemReserveCollateralV2'])).toBe('economic')
    expect(classify('project0', ['LendingAccountRepay'])).toBe('economic')
    expect(classify('jupiter-lend', ['Operate'])).toBe('economic')
  })
  it('errs towards showing what it does not know', () => {
    expect(classify('kamino', ['SomethingNew'])).toBe('unknown')
    expect(classify('kamino', [])).toBe('unknown')
  })
})

describe('coverageGate', () => {
  it('lists the year’s signatures the index lacks, and keeps setup ones for rent', async () => {
    const Y = Date.UTC(2026, 0, 1) / 1000
    const r = await coverageGate(
      { wallet: W, year: 2026, indexTx: new Set(['known']) },
      {
        positionAccounts: async () => [{ venue: 'kamino', account: 'obl' }],
        signatures: async () => [
          { sig: 'known', blockTime: Y + 10, ok: true },
          { sig: 'dep', blockTime: Y + 20, ok: true },
          { sig: 'init', blockTime: Y + 30, ok: true },
          { sig: 'failed', blockTime: Y + 40, ok: false },
          { sig: 'old', blockTime: Y - 10, ok: true },
        ],
        tx: async (_c, h) =>
          h === 'dep' ? logs('RefreshReserve', 'DepositReserveLiquidityAndObligationCollateral') : logs('InitObligation', 'InitUserMetadata'),
      },
    )
    expect(r.accounts).toEqual([{ venue: 'kamino', account: 'obl', chainTx: 3, indexHas: 1 }])
    expect(r.missing.map((m) => [m.sig, m.class])).toEqual([
      ['dep', 'economic'],
      ['init', 'setup'],
    ])
    expect(r.setupTx.map((s) => s.sig)).toEqual(['init'])
  })
})
