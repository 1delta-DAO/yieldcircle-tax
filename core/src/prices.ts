import { CHAINS, canonicalAsset } from './chains.js'
import type { Chain, Fetchers, Price, Series } from './types.js'
import { NATIVE, WSOL, iso, mapLimit } from './util.js'

/**
 * CoinGecko is the source of record (design.md § 4).
 *
 * Granularity: `/coins/{id}/market_chart/range` answers 5-minute points for a range under a
 * day, hourly for 1–90 days and daily beyond. We ask in windows of at most 90 days, so every
 * plan gets hourly prices: 5 calls per token and year. See design.md § 4, "Granularity".
 */
export const CHUNK_DAYS = 90

/** The reference coin for converting USD (onchain pools, the index) to the report currency. */
export const FX_COIN = 'bitcoin'

export function granularityOf(points: [number, number][]): string {
  if (points.length < 2) return 'unknown'
  const gaps: number[] = []
  for (let i = 1; i < points.length; i++) gaps.push((points[i]![0] - points[i - 1]![0]))
  gaps.sort((a, b) => a - b)
  const median = gaps[Math.floor(gaps.length / 2)]!
  if (median <= 600) return '5m'
  if (median <= 4000) return 'hourly'
  return 'daily'
}

/** How old the candle containing `ts` may be before we say there is no price. */
export const MAX_AGE: Record<string, number> = { '5m': 900, hourly: 2 * 3600, daily: 26 * 3600, unknown: 26 * 3600 }

/** The latest point at or before `ts` (unix seconds), never a later one. */
export function priceAt(series: Series, ts: number): Price | null {
  const p = series.points
  let lo = 0
  let hi = p.length - 1
  let best = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (p[mid]![0] <= ts) {
      best = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  if (best < 0) return null
  const [t, value] = p[best]!
  if (ts - t > (MAX_AGE[series.granularity] ?? MAX_AGE.unknown!)) return null
  return { value, at: iso(t), source: series.source, granularity: series.granularity }
}

/** [from, to) in windows of CHUNK_DAYS, `to` capped at now. */
export function chunks(from: number, to: number, nowS: number): [number, number][] {
  const end = Math.min(to, nowS)
  const out: [number, number][] = []
  for (let a = from; a < end; a += CHUNK_DAYS * 86400) out.push([a, Math.min(a + CHUNK_DAYS * 86400, end)])
  return out
}

const merge = (pages: [number, number][][]) => {
  const m = new Map<number, number>()
  for (const pg of pages) for (const [t, v] of pg) m.set(Math.floor(t > 1e11 ? t / 1000 : t), v)
  return [...m].sort((a, b) => a[0] - b[0])
}

export interface PriceBook {
  currency: string
  /** CoinGecko (coin or onchain) price for an asset at `ts`, or null */
  at(chain: Chain, asset: string, ts: number): Price | null
  /** report currency per USD at `ts` (1 for USD), or null */
  fx(ts: number): number | null
  /** where each asset's price came from, for the summary */
  refs: Map<string, string | null>
  /** tokens whose series could not be loaded (their rows carry `no_price`) */
  errors: string[]
}

export interface PriceNeed {
  chain: Chain
  asset: string
}

const assetKey = (c: Chain, a: string) => `${c}|${canonicalAsset(c, a)}`

/**
 * Loads one series per distinct token for the year: coin page first, then the onchain pool.
 * Tokens with neither get no series; their rows are derived from the index (`deriveFromIndex`).
 */
export async function loadPrices(
  needs: PriceNeed[],
  currency: string,
  year: number,
  f: Pick<Fetchers, 'coinId' | 'coinSeries' | 'topPool' | 'poolSeries'>,
  opts: { now?: Date; concurrency?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<PriceBook> {
  const cur = currency.toLowerCase()
  const nowS = Math.floor((opts.now ?? new Date()).getTime() / 1000)
  const from = Date.UTC(year, 0, 1) / 1000
  const to = Date.UTC(year + 1, 0, 1) / 1000
  const win = chunks(from, to, nowS)

  const coin = async (id: string, vs: string): Promise<Series | null> => {
    const pages = await Promise.all(win.map(([a, b]) => f.coinSeries(id, vs, a, b)))
    const points = merge(pages)
    return points.length ? { points, source: 'coin', granularity: granularityOf(points), ref: id } : null
  }

  // the USD → currency conversion, from one reference coin quoted in both
  let fx: (ts: number) => number | null = () => 1
  if (cur !== 'usd') {
    const [a, b] = await Promise.all([coin(FX_COIN, cur), coin(FX_COIN, 'usd')])
    fx = (ts) => {
      const pa = a && priceAt(a, ts)
      const pb = b && priceAt(b, ts)
      return pa && pb && pb.value > 0 ? pa.value / pb.value : null
    }
  }

  const uniq = new Map<string, PriceNeed>()
  for (const n of needs) if (n.asset) uniq.set(assetKey(n.chain, n.asset), { chain: n.chain, asset: canonicalAsset(n.chain, n.asset) })
  const series = new Map<string, Series | null>()
  const refs = new Map<string, string | null>()
  let done = 0
  const errors: string[] = []
  const list = [...uniq]
  await mapLimit(list, opts.concurrency ?? 4, async ([key, { chain, asset }]) => {
    const info = CHAINS[chain]
    let s: Series | null = null
    try {
      const id = asset === NATIVE || asset === WSOL ? (info?.nativeCoin ?? null) : await f.coinId(chain, asset)
      if (id) s = await coin(id, cur)
      if (!s) {
        const pool = await f.topPool(chain, asset)
        if (pool) {
          const pages = await Promise.all(win.map(([a, b]) => f.poolSeries(chain, pool, asset, 'hour', a, b)))
          const usd = merge(pages)
          if (usd.length) {
            const points = usd
              .map(([t, v]) => [t, v * (fx(t) ?? NaN)] as [number, number])
              .filter(([, v]) => Number.isFinite(v))
            if (points.length)
              s = { points, source: 'onchain', granularity: granularityOf(points), ref: `${info?.network ?? chain}:${pool}` }
          }
        }
      }
    } catch (e) {
      errors.push(`${chain} ${asset}: ${e instanceof Error ? e.message : e}`)
    }
    series.set(key, s)
    refs.set(key, s?.ref ?? null)
    opts.onProgress?.(++done, list.length)
  })

  return {
    currency: cur,
    at: (chain, asset, ts) => {
      const s = series.get(assetKey(chain, asset))
      return s ? priceAt(s, ts) : null
    },
    fx,
    refs,
    errors,
  }
}

/**
 * A token with no CoinGecko series (a receipt, PT or vault token): its value is the index's,
 * from the underlying's price and the recorded exchange rate, converted at CoinGecko's
 * USD/currency rate for that hour. Marked `derived`.
 */
export function deriveFromIndex(amount: number, amountUsd: number | null, fxAt: number | null, ts: number): Price | null {
  if (amountUsd === null || fxAt === null || !(amount > 0)) return null
  return { value: (amountUsd / amount) * fxAt, at: iso(ts), source: 'derived', granularity: 'event' }
}

/** More than 2 % (and a cent) between our USD value and the index's flags the row. */
export function priceGap(valueCur: number | null, fxAt: number | null, indexUsd: number | null): boolean {
  if (valueCur === null || fxAt === null || !fxAt || indexUsd === null || indexUsd === 0) return false
  const usd = Math.abs(valueCur) / fxAt
  const diff = Math.abs(usd - Math.abs(indexUsd))
  return diff > 0.01 && diff / Math.abs(indexUsd) > 0.02
}
