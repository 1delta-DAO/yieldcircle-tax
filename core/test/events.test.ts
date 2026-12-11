import { describe, expect, it } from 'vitest'
import { protocolKeyOf, yearEvents } from '../src/events.js'
import type { EventsQuery, Family, IndexEvent } from '../src/types.js'
import { W, ev } from './helpers.js'

/** A fake index over a fixed event list that honours limit, since, kinds, protocols and chain like the real one. */
function fakeIndex(all: IndexEvent[]) {
  const calls: EventsQuery[] = []
  return {
    calls,
    events: async (_w: string, _f: Family, q: EventsQuery) => {
      calls.push(q)
      return all
        .filter((e) => !q.since || e.blockTs > q.since)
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

describe('yearEvents', () => {
  it('takes one page when it is under the cap', async () => {
    const idx = fakeIndex(many(10, { kind: 'deposit', lenderKey: 'KAMINO_a' }))
    const r = await yearEvents(W, 'solana', 2026, idx, NOW)
    expect(r.events).toHaveLength(10)
    expect(r.truncated).toEqual([])
    expect(idx.calls).toHaveLength(1)
    expect(idx.calls[0]!.since).toBe('2025-12-31T23:59:59.999Z')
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

  it('keeps only the year', async () => {
    const all = [
      ...many(3, { kind: 'deposit', lenderKey: 'KAMINO_a' }, Date.UTC(2025, 11, 31, 23, 59)),
      ...many(2, { kind: 'deposit', lenderKey: 'KAMINO_a' }, Date.UTC(2027, 0, 1)),
    ]
    const r = await yearEvents(W, 'evm', 2026, fakeIndex(all.map((e) => ({ ...e, chain: 'eip155:1' }))), NOW)
    expect(r.events.map((e) => e.blockTs)).toEqual(['2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z'])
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

  it('says when the year reaches past the Solana index window', async () => {
    const r = await yearEvents(W, 'solana', 2025, fakeIndex([]), NOW)
    expect(r.truncated[0]!.reason).toMatch(/last 365 days/)
  })
})
