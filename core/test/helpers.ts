/**
 * Builders for logic tests. These shapes are synthetic: they exercise one rule at a time.
 * Tests against real mainnet data replay recorded fixtures (fixtures/<case>/, see golden.test.ts).
 */
import type { IndexEvent } from '../src/types.js'

export const W = 'WaLLet1111111111111111111111111111111111111'

export function ev(p: Partial<IndexEvent> = {}): IndexEvent {
  return {
    chain: 'solana',
    txHash: 'tx1',
    logIndex: 0,
    seq: 0,
    blockTs: '2026-03-01T12:00:00.000Z',
    family: 'kamino',
    lenderKey: 'KAMINO_main',
    lenderName: 'Kamino Main Market',
    marketUid: 'KAMINO_main:solana:reserve',
    marketName: '',
    posId: 'obligation1',
    kind: 'deposit',
    side: 'supply',
    asset: 'USDC',
    symbol: 'USDC',
    decimals: 6,
    amountRaw: '1000000',
    amountUsd: 1,
    ...p,
  }
}
