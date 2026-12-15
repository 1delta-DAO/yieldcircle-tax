/**
 * The position-index proxy Worker: the per-account reads of the 1delta position index under one
 * host, for Solana and EVM wallets alike (the address picks the index), with a short edge cache.
 *
 *   GET /accounts/:wallet/events?…    lending events (Solana: since, until, kinds, protocols, limit; EVM: chainId, limit)
 *   GET /accounts/:wallet/rewards?…
 *   GET /accounts/:wallet/flows?…
 *   GET /positions/:wallet            open positions
 */
import { familyOf } from '@yieldcircle-tax/core'
import { canonicalQuery, edgeCached, gate, json, withHeaders, workerCtx, type Ctx, type ProxyEnv } from './shared.js'

export interface Env extends ProxyEnv {
  SOL_INDEX_URL?: string
  EVM_INDEX_URL?: string
  /** edge-cache lifetime in seconds, default 60 */
  CACHE_SECONDS?: string
}

const ROUTE = /^\/(?:accounts\/([^/]+)\/(?:events|rewards|flows)|positions\/([^/]+))$/

export async function handlePositions(req: Request, env: Env, ctx: Ctx): Promise<Response> {
  const url = new URL(req.url)
  if (url.pathname === '/' || url.pathname === '/health') return json({ ok: true, service: 'positions-proxy' })
  const g = await gate(req, env)
  if (g instanceof Response) return g
  if (req.method !== 'GET') return json({ error: 'GET only' }, 405, g.cors)
  const m = ROUTE.exec(url.pathname)
  if (!m) return json({ error: 'not found' }, 404, g.cors)
  const wallet = decodeURIComponent(m[1] ?? m[2]!)
  let family: string
  try {
    family = familyOf(wallet)
  } catch {
    return json({ error: `not a Solana or EVM address: ${wallet}` }, 400, g.cors)
  }
  const base = (family === 'solana' ? env.SOL_INDEX_URL || 'https://sol-positions.1delta.io' : env.EVM_INDEX_URL || 'https://positions.1delta.io').replace(/\/$/, '')
  const qs = canonicalQuery(url.searchParams)
  const path = `${url.pathname}${qs ? `?${qs}` : ''}`
  const ttl = Number(env.CACHE_SECONDS ?? 60)
  const res = await edgeCached(ctx, `https://positions.proxy/${family}${path}`, Number.isFinite(ttl) ? ttl : 60, () =>
    ctx.fetch(`${base}${path}`, { headers: { accept: 'application/json', 'user-agent': 'yieldcircle-tax-proxy/0.1' } }),
  )
  return withHeaders(res, g.cors)
}

export default {
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => handlePositions(req, env, workerCtx(ctx)),
}
