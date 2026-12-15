import { chainIdOf, mapIndexEvent, mapOpenPosition, type EventsQuery, type Family, type IndexEvent, type OpenPosition } from '@yieldcircle-tax/core'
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

/**
 * Wallets with a position earning the most per day, from the Solana index's earners board: one
 * bubble per wallet, at most two per venue and asset so the set is varied. Protocol-owned accounts
 * are left out.
 */
export async function indexExamples(urls: IndexUrls, n = 14): Promise<Example[]> {
  const r = await fetchJson<{ rows?: any[] }>(`${urls.sol}/earners?limit=80`, { tries: 2 })
  const out: Example[] = []
  const wallets = new Set<string>()
  const kinds = new Map<string, number>()
  for (const row of r.rows ?? []) {
    if (out.length >= n) break
    if (row.accountKind || !row.account || wallets.has(row.account) || !(row.perDayUsd > 0)) continue
    const legs: any[] = Array.isArray(row.legs) ? row.legs : []
    const supplied = legs.filter((l) => l.side !== 'borrow' && l.symbol).map((l) => String(l.symbol))
    const borrowed = legs.filter((l) => l.side === 'borrow' && l.symbol).map((l) => String(l.symbol))
    if (!supplied.length) continue
    const key = String(row.lenderKey ?? '')
    const venue = VENUES.find(([re]) => re.test(key))?.[1] ?? String(legs[0]?.marketName ?? key.split(/[_.:]/)[0])
    const kind = `${venue}|${supplied.join()}|${borrowed.join()}`
    if ((kinds.get(kind) ?? 0) >= 2) continue
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
    wallets.add(row.account)
    out.push({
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
  return out
}
