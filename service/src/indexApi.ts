import { chainIdOf, mapIndexEvent, mapLimit, mapOpenPosition, type EventsQuery, type Family, type IndexEvent, type OpenPosition } from '@yieldcircle-tax/core'
import { fetchJson } from './http.js'

export interface IndexUrls {
  sol: string
  evm: string
}

/** One page of `/accounts/:a/events`. Solana takes since/until/kinds/protocols; EVM takes chainId. */
export async function indexEvents(urls: IndexUrls, wallet: string, family: Family, q: EventsQuery): Promise<IndexEvent[]> {
  const p = new URLSearchParams({ limit: String(q.limit) })
  if (family === 'solana') {
    if (q.since) p.set('since', q.since)
    if (q.until) p.set('until', q.until)
    if (q.kinds?.length) p.set('kinds', q.kinds.join(','))
    if (q.protocols?.length) p.set('protocols', q.protocols.join(','))
  } else if (q.chain) p.set('chainId', String(chainIdOf(q.chain)))
  const base = family === 'solana' ? urls.sol : urls.evm
  const r = await fetchJson<{ events?: Record<string, unknown>[] }>(`${base}/accounts/${wallet}/events?${p}`)
  return (r.events ?? []).map(mapIndexEvent)
}

export async function indexOpenPositions(urls: IndexUrls, wallet: string, family: Family): Promise<OpenPosition[]> {
  const base = family === 'solana' ? urls.sol : urls.evm
  const r = await fetchJson<{ positions?: Record<string, unknown>[] }>(`${base}/positions/${wallet}`)
  return (r.positions ?? []).map(mapOpenPosition)
}

/** A position earning right now, for the page's example bubbles. */
export interface Example {
  wallet: string
  venue: string
  /** what is supplied, then what is borrowed against it */
  supplied: string[]
  borrowed: string[]
  logo: string | null
  aprPct: number | null
  perDayUsd: number
  equityUsd: number
}

const VENUES: [RegExp, string][] = [
  [/^vault\.jupiter-lend/, 'Jupiter Lend Earn'],
  [/^JUPITER_LEND/, 'Jupiter Lend'],
  [/^KAMINO/, 'Kamino'],
  [/^SAVE/, 'Save'],
  [/^MARGINFI/, 'marginfi'],
  [/^DRIFT/, 'Drift'],
]

/** A wallet with more events than this in the year takes too long to show as an example. */
export const EXAMPLE_MAX_EVENTS = 100

/**
 * Wallets with a position earning the most per day, from the Solana index's earners board: one
 * bubble per wallet, at most two per venue and asset so the set is varied. Protocol-owned accounts
 * are left out, and so are wallets with more than `maxEvents` events this year: a click on a
 * bubble builds the report, and a busy wallet takes minutes.
 */
export async function indexExamples(urls: IndexUrls, n = 14, maxEvents = EXAMPLE_MAX_EVENTS, now = new Date()): Promise<Example[]> {
  const r = await fetchJson<{ rows?: any[] }>(`${urls.sol}/earners?limit=80`, { tries: 2 })
  const candidates: Example[] = []
  const wallets = new Set<string>()
  for (const row of r.rows ?? []) {
    if (candidates.length >= 3 * n) break
    if (row.accountKind || !row.account || wallets.has(row.account) || !(row.perDayUsd > 0)) continue
    const legs: any[] = Array.isArray(row.legs) ? row.legs : []
    const supplied = legs.filter((l) => l.side !== 'borrow' && l.symbol).map((l) => String(l.symbol))
    const borrowed = legs.filter((l) => l.side === 'borrow' && l.symbol).map((l) => String(l.symbol))
    if (!supplied.length) continue
    const key = String(row.lenderKey ?? '')
    const venue = VENUES.find(([re]) => re.test(key))?.[1] ?? String(legs[0]?.marketName ?? key.split(/[_.:]/)[0])
    wallets.add(row.account)
    candidates.push({
      wallet: row.account,
      venue,
      supplied: supplied.slice(0, 2),
      borrowed: borrowed.slice(0, 1),
      logo: typeof legs[0]?.logoUri === 'string' && legs[0].logoUri.startsWith('https://') ? legs[0].logoUri : null,
      aprPct: Number.isFinite(row.netAprPct) ? Math.round(row.netAprPct * 10) / 10 : null,
      perDayUsd: Math.round(row.perDayUsd),
      equityUsd: Math.round(row.equityUsd ?? 0),
    })
  }

  // one page of maxEvents + 1 tells whether a wallet is over the limit; a failed check drops it
  const since = `${now.getUTCFullYear()}-01-01T00:00:00Z`
  const small = await mapLimit(candidates, 8, (c) =>
    indexEvents(urls, c.wallet, 'solana', { since, limit: maxEvents + 1 }).then(
      (ev) => ev.length <= maxEvents,
      () => false,
    ),
  )

  const out: Example[] = []
  const kinds = new Map<string, number>()
  candidates.forEach((c, i) => {
    if (out.length >= n || !small[i]) return
    const kind = `${c.venue}|${c.supplied.join()}|${c.borrowed.join()}`
    if ((kinds.get(kind) ?? 0) >= 2) return
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
    out.push(c)
  })
  return out
}
