import { describe, expect, it } from 'vitest'
import { swapLegs } from '../src/swaps.js'
import { WSOL } from '../src/util.js'
import { ev } from './helpers.js'

describe('swapLegs', () => {
  it('a loop open (borrow USDC, swap to SOL, deposit SOL) leaves one swap', () => {
    // the wallet ends where it started: every move is inside the transaction
    const legs = swapLegs({ chain: 'solana', deltas: [] }, [
      ev({ kind: 'borrow', asset: 'USDC', amountRaw: '100000000' }),
      ev({ kind: 'deposit', asset: WSOL, amountRaw: '1000000000', decimals: 9 }),
    ])
    expect(legs).toEqual([
      { asset: 'USDC', raw: -100000000n, type: 'swap_out', unmatched: false },
      { asset: WSOL, raw: 1000000000n, type: 'swap_in', unmatched: false },
    ])
  })

  it('a loop close (withdraw SOL, swap to USDC, repay) with change left in the wallet', () => {
    const legs = swapLegs({ chain: 'solana', deltas: [{ asset: 'USDC', raw: 2_000_000n }] }, [
      ev({ kind: 'withdraw', asset: WSOL, amountRaw: '1000000000' }),
      ev({ kind: 'repay', asset: 'USDC', amountRaw: '100000000' }),
    ])
    expect(legs.map((l) => [l.type, l.asset, l.raw])).toEqual([
      ['swap_out', WSOL, -1000000000n],
      ['swap_in', 'USDC', 102000000n],
    ])
  })

  it('a plain deposit leaves nothing', () => {
    expect(swapLegs({ chain: 'solana', deltas: [{ asset: 'USDC', raw: -1_000_000n }] }, [ev()])).toEqual([])
  })

  it('a one-sided remainder (a share token minted) is kept but flagged', () => {
    const legs = swapLegs({ chain: 'solana', deltas: [{ asset: 'USDC', raw: -1_000_000n }, { asset: 'kvUSDC', raw: 990_000n }] }, [ev()])
    expect(legs).toEqual([{ asset: 'kvUSDC', raw: 990_000n, type: 'swap_in', unmatched: true }])
  })

  it('treats ETH and WETH as one asset', () => {
    const legs = swapLegs({ chain: 'eip155:8453', deltas: [{ asset: 'native', raw: -(10n ** 18n) }] }, [
      ev({ chain: 'eip155:8453', kind: 'deposit', asset: '0x4200000000000000000000000000000000000006', amountRaw: (10n ** 18n).toString() }),
    ])
    expect(legs).toEqual([])
  })
})
