import { describe, expect, it } from 'vitest'
import { chunks, deriveFromIndex, granularityOf, loadPrices, priceAt, priceGap } from '../src/prices.js'
import type { Series } from '../src/types.js'

const H = 3600
const T0 = Date.UTC(2026, 2, 1) / 1000
const hourly: Series = { points: [[T0, 100], [T0 + H, 110], [T0 + 2 * H, 120]], source: 'coin', granularity: 'hourly', ref: 'x' }

describe('priceAt', () => {
  it('exactly on a candle', () => expect(priceAt(hourly, T0 + H)?.value).toBe(110))
  it('between two: the one containing ts, never the later one', () => {
    const p = priceAt(hourly, T0 + H + 1799)!
    expect(p.value).toBe(110)
    expect(p.at).toBe(new Date((T0 + H) * 1000).toISOString())
    expect(p.granularity).toBe('hourly')
  })
  it('before the first: no price', () => expect(priceAt(hourly, T0 - 1)).toBeNull())
  it('too long after the last: no price', () => expect(priceAt(hourly, T0 + 5 * H)).toBeNull())
})

describe('granularity and windows', () => {
  it('reads the spacing', () => {
    expect(granularityOf(hourly.points)).toBe('hourly')
    expect(granularityOf([[0, 1], [86400, 1], [172800, 1]])).toBe('daily')
  })
  it('asks in windows of at most 90 days, up to now', () => {
    const from = Date.UTC(2026, 0, 1) / 1000
    const to = Date.UTC(2027, 0, 1) / 1000
    const now = Date.UTC(2026, 11, 11) / 1000
    const w = chunks(from, to, now)
    expect(w).toHaveLength(4)
    expect(w[0]).toEqual([from, from + 90 * 86400])
    expect(w.at(-1)![1]).toBe(now)
  })
})

describe('derived and cross-check', () => {
  it('derives a price from the index value at the hour’s FX', () => {
    expect(deriveFromIndex(2, 300, 0.9, T0)).toEqual({ value: 135, at: new Date(T0 * 1000).toISOString(), source: 'derived', granularity: 'event' })
    expect(deriveFromIndex(2, null, 0.9, T0)).toBeNull()
  })
  it('flags more than 2 % against the index', () => {
    expect(priceGap(90, 0.9, 100)).toBe(false) // 100 USD vs 100
    expect(priceGap(92.7, 0.9, 100)).toBe(true) // 103 USD vs 100
    expect(priceGap(0.0109, 1, 0.01)).toBe(false) // under a cent apart
  })
})

describe('loadPrices', () => {
  const now = new Date(Date.UTC(2026, 11, 11))
  const calls: string[] = []
  const f = {
    coinId: async (_c: string, a: string) => ({ USDC: 'usd-coin' })[a] ?? null,
    coinSeries: async (id: string, cur: string, from: number) => {
      calls.push(`${id}:${cur}`)
      const p = ({ 'usd-coin:eur': 0.9, 'usd-coin:usd': 1, 'bitcoin:eur': 90000, 'bitcoin:usd': 100000, 'solana:eur': 180 } as Record<string, number>)[`${id}:${cur}`]
      return p ? Array.from({ length: 24 * 90 }, (_, i) => [from + i * H, p] as [number, number]) : []
    },
    topPool: async (_c: string, a: string) => (a === 'LONGTAIL' ? 'pool1' : null),
    poolSeries: async (_c: string, _p: string, _a: string, _tf: string, from: number) =>
      Array.from({ length: 24 * 90 }, (_, i) => [from + i * H, 2] as [number, number]),
  }

  it('coin page first, onchain pool next (converted from USD), nothing for the rest', async () => {
    const book = await loadPrices(
      [
        { chain: 'solana', asset: 'USDC' },
        { chain: 'solana', asset: 'So11111111111111111111111111111111111111112' },
        { chain: 'solana', asset: 'LONGTAIL' },
        { chain: 'solana', asset: 'RECEIPT' },
      ],
      'EUR',
      2026,
      f as any,
      { now },
    )
    const ts = T0 + 30
    expect(book.at('solana', 'USDC', ts)).toMatchObject({ value: 0.9, source: 'coin', granularity: 'hourly' })
    expect(book.at('solana', 'So11111111111111111111111111111111111111112', ts)?.value).toBe(180)
    expect(book.at('solana', 'LONGTAIL', ts)).toMatchObject({ value: 1.8, source: 'onchain' })
    expect(book.at('solana', 'RECEIPT', ts)).toBeNull()
    expect(book.fx(ts)).toBeCloseTo(0.9)
    expect(calls.filter((c) => c === 'usd-coin:eur')).toHaveLength(4) // one per 90-day window
  })
})
