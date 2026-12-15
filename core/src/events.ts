import type { EventsQuery, Family, Fetchers, IndexEvent, Truncation } from './types.js'
import { chainIdOf, yearBounds } from './util.js'

/**
 * What one page of each index can hold, and whether it can be split.
 *
 * - Solana (`sol-positions`): newest 500, filters `since` (exclusive), `until` (exclusive),
 *   `kinds`, `protocols`. One wallet's ledger is served whole (pos-indexer, no 365-day window
 *   since 2026-12); it reaches back to `historyFrom`, where the program backfill starts.
 * - EVM (`positions`): newest 1000, filter `chainId` only (checked 2026-12-11).
 */
export const INDEX = {
  solana: { cap: 500, historyFrom: '2025-01-01T00:00:00.000Z' as string | null },
  evm: { cap: 1000, historyFrom: null as string | null },
} as const

/** The kinds the index books, asked for one by one when a page is capped. */
export const KNOWN_KINDS = ['deposit', 'withdraw', 'borrow', 'repay', 'liquidated', 'redeemed', 'claim', 'transfer']

/** The protocol a lender key belongs to, as the index's `protocols=` filter matches it: the instance stripped. */
export function protocolKeyOf(lenderKey: string): string {
  if (lenderKey.startsWith('vault.')) return lenderKey
  for (const p of ['KAMINO', 'PROJECT_0', 'SAVE', 'JUPITER_LEND', 'LOOPSCALE', 'ZODIAL', 'DEFITUNA', 'JUPITER_OFFERBOOK'])
    if (lenderKey === p || lenderKey.startsWith(`${p}_`) || (p === 'LOOPSCALE' && lenderKey.startsWith(p))) return p
  return lenderKey
}

/** As far back as `since` reaches: the index serves what its ledger holds. */
export const PRIOR_SINCE = '2015-01-01T00:00:00.000Z'

export const eventKey = (e: Pick<IndexEvent, 'chain' | 'txHash' | 'logIndex' | 'seq'>) =>
  `${e.chain}|${e.txHash}|${e.logIndex}|${e.seq}`

export interface YearEvents {
  events: IndexEvent[]
  /** what the index has from before the year: the opening balance of positions carried into it */
  prior: IndexEvent[]
  /** false when a page was capped, so the oldest of `prior` may be missing: then `prior` is not to be used */
  priorComplete: boolean
  /**
   * The year is over: `later` holds rows after it (the newest page, so not every one). A position
   * that moves after the year was still open when it ended. null while the year runs.
   */
  later: IndexEvent[] | null
  truncated: Truncation[]
}

/**
 * Every event of `year` for one wallet, deduplicated by (txHash, logIndex, seq).
 *
 * The route returns the newest page and cannot page back (plan § M1), so a capped page is
 * split: Solana by `kinds=`, then `kinds=` × `protocols=`; EVM by chain. A split that is still
 * capped is reported as truncated, never silently cut.
 */
export async function yearEvents(
  wallet: string,
  family: Family,
  year: number,
  f: Pick<Fetchers, 'events'>,
  now: Date = new Date(),
): Promise<YearEvents> {
  const { cap } = INDEX[family]
  const { fromIso, toIso } = yearBounds(year)
  // everything the index has before the year too: positions carried into the year need their
  // opening balance. `since` is exclusive. A past year's pages start at its end (`until`,
  // exclusive), so the years after it do not fill them.
  const since = PRIOR_SINCE
  const until = Date.parse(toIso) <= now.getTime() ? toIso : undefined
  const seen = new Map<string, IndexEvent>()
  const before = new Map<string, IndexEvent>()
  const after = new Map<string, IndexEvent>()
  const truncated: Truncation[] = []
  let priorComplete = true
  const add = (page: IndexEvent[]) => {
    for (const e of page)
      if (e.blockTs >= fromIso && e.blockTs < toIso) seen.set(eventKey(e), e)
      else if (e.blockTs < fromIso) before.set(eventKey(e), e)
      else after.set(eventKey(e), e)
  }
  /** a page whose oldest row is already before the year cannot be hiding any of the year's rows */
  const yearComplete = (page: IndexEvent[]) => page.length < cap || page.some((e) => e.blockTs < fromIso)
  /** a page that holds the year but is capped may still be missing older rows before it */
  const complete = (page: IndexEvent[]) => {
    const ok = yearComplete(page)
    if (ok && page.length >= cap) priorComplete = false
    return ok
  }
  const ask = (q: Omit<EventsQuery, 'limit'>) =>
    f.events(wallet, family, { limit: cap, ...(family === 'solana' ? { since, ...(until ? { until } : {}) } : {}), ...q })

  const all = await ask({})
  add(all)

  if (!complete(all)) {
    if (family === 'solana') {
      const kinds = [...new Set([...all.map((e) => e.kind), ...KNOWN_KINDS])].sort()
      for (const kind of kinds) {
        const page = await ask({ kinds: [kind] })
        add(page)
        if (complete(page)) continue
        const protocols = [...new Set(page.map((e) => protocolKeyOf(e.lenderKey)))].sort()
        for (const protocol of protocols) {
          const sub = await ask({ kinds: [kind], protocols: [protocol] })
          add(sub)
          if (!complete(sub)) {
            priorComplete = false
            truncated.push({ wallet, kind, protocol, reason: `history may be incomplete for ${kind} on ${protocol}` })
          }
        }
      }
    } else {
      const chains = [...new Set(all.map((e) => e.chain))].sort()
      for (const chain of chains) {
        const page = await ask({ chain })
        add(page)
        if (!complete(page)) priorComplete = false
        if (!yearComplete(page))
          truncated.push({ wallet, chain, reason: `history may be incomplete on chain ${chainIdOf(chain)}` })
      }
    }
  }

  // the pages of a past year stop at its end: one more page says which positions moved after it
  if (until) add(await f.events(wallet, family, { limit: cap, since: new Date(Date.parse(toIso) - 1).toISOString() }))

  const historyFrom = INDEX[family].historyFrom
  if (historyFrom !== null && fromIso < historyFrom)
    truncated.push({
      wallet,
      reason: `the Solana index's history starts on ${historyFrom.slice(0, 10)}: anything before it is missing`,
    })

  const events = [...seen.values()].sort(compareEvents)
  const prior = [...before.values()].sort(compareEvents)
  const later = Date.parse(toIso) <= now.getTime() ? [...after.values()].sort(compareEvents) : null
  return { events, prior, priorComplete, later, truncated }
}

export function compareEvents(a: IndexEvent, b: IndexEvent) {
  return (
    (a.blockTs < b.blockTs ? -1 : a.blockTs > b.blockTs ? 1 : 0) ||
    (a.txHash < b.txHash ? -1 : a.txHash > b.txHash ? 1 : 0) ||
    a.logIndex - b.logIndex ||
    a.seq - b.seq
  )
}
