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
