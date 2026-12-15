import { describe, expect, it } from 'vitest'
import { fillMeta, protocolKeyOf, yearEvents } from '../src/events.js'
import type { EventsQuery, Family, IndexEvent } from '../src/types.js'
import { W, ev } from './helpers.js'

/** A fake index over a fixed event list that honours limit, since, until, kinds, protocols and chain like the real one. */
function fakeIndex(all: IndexEvent[]) {
  const calls: EventsQuery[] = []
  return {
    calls,
    events: async (_w: string, _f: Family, q: EventsQuery) => {
      calls.push(q)
      return all
        .filter((e) => !q.since || e.blockTs > q.since)
        .filter((e) => !q.until || e.blockTs < q.until)
        .filter((e) => !q.kinds || q.kinds.includes(e.kind))
        .filter((e) => !q.protocols || q.protocols.includes(protocolKeyOf(e.lenderKey)))
        .filter((e) => !q.chain || e.chain === q.chain)
        .sort((a, b) => (a.blockTs < b.blockTs ? 1 : -1))
        .slice(0, q.limit)
    },
  }
}

const many = (n: number, p: Partial<IndexEvent>, start = Date.UTC(2026, 0, 2)) =>
  Array.from({ length: n }, (_, i) =>
    ev({ ...p, txHash: `${p.kind}-${p.lenderKey}-${i}`, blockTs: new Date(start + i * 60_000).toISOString() }),
  )

const NOW = new Date('2026-12-11T00:00:00Z')

describe('fillMeta', () => {
  it('gives an event booked without a market the market, symbol and decimals of its position', () => {
    const borrow = ev({ kind: 'borrow', side: 'borrow', posId: 'loan1', lenderKey: 'LOOPSCALE_a_b', marketUid: 'LOOPSCALE_a_b:solana:USDC', marketName: 'Loan USDC' })
    const repay = ev({ kind: 'repay', side: 'borrow', posId: 'loan1', lenderKey: 'LOOPSCALE', lenderName: 'Loopscale', marketUid: '', marketName: '', symbol: '', decimals: -1, txHash: 'tx2' })
    const other = ev({ kind: 'repay', side: 'borrow', posId: 'loan2', lenderKey: 'LOOPSCALE', marketUid: '', symbol: '', decimals: -1, txHash: 'tx3' })
    fillMeta([repay, other, borrow])
    expect(repay).toMatchObject({ marketUid: borrow.marketUid, marketName: 'Loan USDC', lenderKey: 'LOOPSCALE_a_b', symbol: 'USDC', decimals: 6 })
    // no event of its own position: the token is still known
    expect(other).toMatchObject({ marketUid: '', symbol: 'USDC', decimals: 6 })
  })
})

describe('yearEvents', () => {
  it('takes one page when it is under the cap', async () => {
    const idx = fakeIndex(many(10, { kind: 'deposit', lenderKey: 'KAMINO_a' }))
    const r = await yearEvents(W, 'solana', 2026, idx, NOW)
    expect(r.events).toHaveLength(10)
    expect(r.truncated).toEqual([])
    expect(idx.calls).toHaveLength(1)
    // as far back as the index serves: positions carried into the year need their history
    expect(idx.calls[0]!.since).toBe('2015-01-01T00:00:00.000Z')
    expect(idx.calls[0]!.until).toBeUndefined() // the year is not over
  })

  it('splits a capped page by kind, and dedupes', async () => {
    // 571 events, like wallet A in the coverage check
    const all = [
      ...many(300, { kind: 'deposit', lenderKey: 'KAMINO_a' }),
      ...many(171, { kind: 'withdraw', lenderKey: 'KAMINO_a' }),
      ...many(100, { kind: 'borrow', lenderKey: 'JUPITER_LEND_main_8' }),
    ]
    const r = await yearEvents(W, 'solana', 2026, fakeIndex(all), NOW)
    expect(r.events).toHaveLength(571)
    expect(r.truncated).toEqual([])
  })

  it('splits by kind × protocol when one kind is still capped', async () => {
    const all = [...many(400, { kind: 'deposit', lenderKey: 'KAMINO_a' }), ...many(300, { kind: 'deposit', lenderKey: 'PROJECT_0_x' })]
    const idx = fakeIndex(all)
    const r = await yearEvents(W, 'solana', 2026, idx, NOW)
    expect(r.events).toHaveLength(700)
    expect(r.truncated).toEqual([])
    expect(idx.calls.some((q) => q.protocols?.[0] === 'PROJECT_0')).toBe(true)
  })

  it('marks a split that stays capped as truncated', async () => {
    const all = many(650, { kind: 'deposit', lenderKey: 'KAMINO_a' })
    const r = await yearEvents(W, 'solana', 2026, fakeIndex(all), NOW)
    expect(r.events).toHaveLength(500)
    expect(r.truncated).toEqual([
      { wallet: W, kind: 'deposit', protocol: 'KAMINO', reason: 'history may be incomplete for deposit on KAMINO' },
    ])
  })

  it('keeps the year apart from what came before it', async () => {
    const all = [
      ...many(3, { kind: 'deposit', lenderKey: 'KAMINO_a' }, Date.UTC(2025, 11, 31, 23, 59)),
      ...many(2, { kind: 'deposit', lenderKey: 'KAMINO_a' }, Date.UTC(2027, 0, 1)),
    ]
    const r = await yearEvents(W, 'evm', 2026, fakeIndex(all.map((e) => ({ ...e, chain: 'eip155:1' }))), NOW)
    expect(r.events.map((e) => e.blockTs)).toEqual(['2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z'])
    expect(r.prior.map((e) => e.blockTs)).toEqual(['2025-12-31T23:59:00.000Z'])
    expect(r.priorComplete).toBe(true)
  })

  it('splits EVM by chain, and an EVM page that reaches back before the year is complete', async () => {
    const base = many(1000, { kind: 'deposit', lenderKey: 'AAVE_V3' }).map((e) => ({ ...e, chain: 'eip155:8453' as const }))
    const arb = many(5, { kind: 'repay', lenderKey: 'AAVE_V3' }, Date.UTC(2026, 5, 1)).map((e) => ({ ...e, chain: 'eip155:42161' as const }))
    const idx = fakeIndex([...base, ...arb])
    const r = await yearEvents(W, 'evm', 2026, idx, NOW)
    expect(idx.calls.map((q) => q.chain ?? 'all')).toEqual(['all', 'eip155:42161', 'eip155:8453'])
    expect(r.events).toHaveLength(1005) // base chain capped at 1000…
    expect(r.truncated.map((t) => t.chain)).toEqual(['eip155:8453']) // …and says so
  })

  it('reads a past year from its end, so the years after it do not crowd its pages', async () => {
    // 2026 alone would fill a page; 2025 has 20 rows and 5 before it
    const all = [
      ...many(5, { kind: 'deposit', lenderKey: 'KAMINO_a' }, Date.UTC(2024, 11, 1)),
      ...many(20, { kind: 'withdraw', lenderKey: 'KAMINO_a' }, Date.UTC(2025, 5, 1)),
      ...many(600, { kind: 'deposit', lenderKey: 'KAMINO_a' }),
    ]
    const idx = fakeIndex(all)
    const r = await yearEvents(W, 'solana', 2025, idx, NOW)
    expect(idx.calls).toHaveLength(2)
    expect(idx.calls[0]!.until).toBe('2026-01-01T00:00:00.000Z')
    expect(r.events).toHaveLength(20)
    expect(r.prior).toHaveLength(5)
    expect(r.priorComplete).toBe(true)
    expect(r.truncated).toEqual([])
    // one page after the year: which positions still moved once it ended
    expect(idx.calls[1]!.since).toBe('2025-12-31T23:59:59.999Z')
    expect(r.later).toHaveLength(500)
    expect((await yearEvents(W, 'solana', 2026, fakeIndex(all), NOW)).later).toBeNull()
  })

  it('says when the year starts before the Solana index history', async () => {
    const r = await yearEvents(W, 'solana', 2024, fakeIndex([]), NOW)
    expect(r.truncated[0]!.reason).toMatch(/history starts on 2025-01-01/)
    expect((await yearEvents(W, 'solana', 2025, fakeIndex([]), NOW)).truncated).toEqual([])
  })

  it('does not offer a history before the year that a capped page may have cut', async () => {
    // the year fits, but the page is full: older rows past it are not served
    const all = [...many(10, { kind: 'deposit', lenderKey: 'KAMINO_a' }, Date.UTC(2025, 5, 1)), ...many(495, { kind: 'withdraw', lenderKey: 'KAMINO_a' })]
    const r = await yearEvents(W, 'evm', 2026, fakeIndex(all.map((e) => ({ ...e, chain: 'eip155:1' as const }))), NOW)
    expect(r.events).toHaveLength(495)
    expect(r.priorComplete).toBe(true) // 505 rows, under the EVM cap of 1000
    const capped = [...many(600, { kind: 'deposit', lenderKey: 'KAMINO_a' }, Date.UTC(2025, 0, 2)), ...many(450, { kind: 'withdraw', lenderKey: 'KAMINO_a' })]
    const r2 = await yearEvents(W, 'evm', 2026, fakeIndex(capped.map((e) => ({ ...e, chain: 'eip155:1' as const }))), NOW)
    expect(r2.events).toHaveLength(450)
    expect(r2.truncated).toEqual([])
    expect(r2.priorComplete).toBe(false)
  })
})
