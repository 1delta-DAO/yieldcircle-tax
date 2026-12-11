import type { EventsQuery, Family, Fetchers, IndexEvent, Truncation } from './types.js'
import { chainIdOf, yearBounds } from './util.js'

/**
 * What one page of each index can hold, and whether it can be split.
 *
 * - Solana (`sol-positions`): newest 500, filters `since` (exclusive), `kinds`, `protocols`;
 *   only the last 365 days.
 * - EVM (`positions`): newest 1000, filter `chainId` only (checked 2026-12-11).
 */
export const INDEX = {
  solana: { cap: 500, windowDays: 365 },
  evm: { cap: 1000, windowDays: null as number | null },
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

export const eventKey = (e: Pick<IndexEvent, 'chain' | 'txHash' | 'logIndex' | 'seq'>) =>
  `${e.chain}|${e.txHash}|${e.logIndex}|${e.seq}`

export interface YearEvents {
  events: IndexEvent[]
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
  // `since` is exclusive: one millisecond before the year starts
  const since = new Date(Date.parse(fromIso) - 1).toISOString()
  const seen = new Map<string, IndexEvent>()
  const truncated: Truncation[] = []
  const add = (page: IndexEvent[]) => {
    for (const e of page) if (e.blockTs >= fromIso && e.blockTs < toIso) seen.set(eventKey(e), e)
  }
  /** a page whose oldest row is already before the year cannot be hiding any of the year's rows */
  const complete = (page: IndexEvent[]) => page.length < cap || page.some((e) => e.blockTs < fromIso)
  const ask = (q: Omit<EventsQuery, 'limit'>) =>
    f.events(wallet, family, { limit: cap, ...(family === 'solana' ? { since } : {}), ...q })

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
          if (!complete(sub))
            truncated.push({ wallet, kind, protocol, reason: `history may be incomplete for ${kind} on ${protocol}` })
        }
      }
    } else {
      const chains = [...new Set(all.map((e) => e.chain))].sort()
      for (const chain of chains) {
        const page = await ask({ chain })
        add(page)
        if (!complete(page))
          truncated.push({ wallet, chain, reason: `history may be incomplete on chain ${chainIdOf(chain)}` })
      }
    }
  }

  const windowDays = INDEX[family].windowDays
  if (windowDays !== null && Date.parse(fromIso) < now.getTime() - windowDays * 86400_000)
    truncated.push({
      wallet,
      reason: `the Solana index serves the last ${windowDays} days: history before ${new Date(
        now.getTime() - windowDays * 86400_000,
      ).toISOString().slice(0, 10)} is missing`,
    })

  const events = [...seen.values()].sort(compareEvents)
  return { events, truncated }
}

export function compareEvents(a: IndexEvent, b: IndexEvent) {
  return (
    (a.blockTs < b.blockTs ? -1 : a.blockTs > b.blockTs ? 1 : 0) ||
    (a.txHash < b.txHash ? -1 : a.txHash > b.txHash ? 1 : 0) ||
    a.logIndex - b.logIndex ||
    a.seq - b.seq
  )
}
