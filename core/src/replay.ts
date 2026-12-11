import type { Fetchers } from './types.js'

/**
 * Record and replay fetcher calls, for fixtures from mainnet (plan ground rules: no made-up
 * numbers). `recording` wraps live fetchers and keeps every answer; `replaying` answers from
 * that record and fails on any call it does not have, so a golden test can never reach the network.
 */
export type CallLog = Record<string, unknown>

const METHODS: (keyof Fetchers)[] = [
  'events', 'openPositions', 'tx', 'positionAccounts', 'signatures', 'coinId', 'coinSeries', 'topPool', 'poolSeries', 'tokenMeta',
]

const callKey = (method: string, args: unknown[]) => `${method}:${JSON.stringify(args)}`

export function recording(f: Fetchers, log: CallLog): Fetchers {
  const out = {} as Record<string, unknown>
  for (const m of METHODS)
    out[m] = async (...args: unknown[]) => {
      const v = await (f[m] as (...a: unknown[]) => Promise<unknown>)(...args)
      log[callKey(m, args)] = v ?? null
      return v
    }
  return out as unknown as Fetchers
}

export function replaying(log: CallLog): Fetchers {
  const out = {} as Record<string, unknown>
  for (const m of METHODS)
    out[m] = async (...args: unknown[]) => {
      const k = callKey(m, args)
      if (!(k in log)) throw new Error(`not in the fixture: ${k.slice(0, 160)}`)
      return log[k]
    }
  return out as unknown as Fetchers
}
