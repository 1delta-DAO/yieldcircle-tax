/**
 * The CoinGecko proxy Worker: the read-only CoinGecko routes under /api/v3, with the API key added
 * on the way out (it never reaches the caller) and the answers kept in the edge cache.
 *
 *   GET /api/v3/<path>?…   as https://pro-api.coingecko.com/api/v3/<path>?…, for the paths in ROUTES
 *
 * So `COINGECKO_BASE_URL=https://<this worker>/api/v3` points any CoinGecko client at it.
 */
import { canonicalQuery, edgeCached, gate, json, withHeaders, workerCtx, type Ctx, type ProxyEnv } from './shared.js'

export interface Env extends ProxyEnv {
  COINGECKO_API_KEY?: string
  COINGECKO_BASE_URL?: string
}

const DAY = 86400
const MONTH = 30 * DAY
const PREFIX = '/api/v3'

const num = (q: URLSearchParams, k: string): number | null => {
  const v = q.get(k)
  return v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null
}
/** A window that ended more than a day ago no longer changes. */
const closedBy = (k: string) => (q: URLSearchParams, now: number) => {
  const t = num(q, k)
  return t !== null && t < now - DAY ? MONTH : 300
}

/** The paths let through, each with how long its answer is cached (seconds). First match wins. */
export const ROUTES: [RegExp, (q: URLSearchParams, now: number) => number][] = [
  [/^\/ping$/, () => 0],
  [/^\/simple\/supported_vs_currencies$/, () => DAY],
  [/^\/simple\/(price|token_price\/[\w-]+)$/, () => 60],
  [/^\/coins\/list$/, () => DAY],
  [/^\/coins\/markets$/, () => 60],
  [/^\/coins\/[\w.-]+\/(market_chart|ohlc)\/range$/, closedBy('to')],
  [/^\/coins\/[\w.-]+\/(market_chart|ohlc)$/, () => 300],
  [/^\/coins\/[\w.-]+\/history$/, () => DAY],
  [/^\/coins\/[\w-]+\/contract\/\w+\/market_chart\/range$/, closedBy('to')],
  [/^\/coins\/[\w-]+\/contract\/\w+$/, () => 3600],
  [/^\/coins\/[\w.-]+$/, () => 3600],
  [/^\/onchain\/networks\/[\w-]+\/tokens\/\w+$/, () => DAY],
  [/^\/onchain\/networks\/[\w-]+\/tokens\/\w+\/pools$/, () => 3600],
  [/^\/onchain\/networks\/[\w-]+\/pools\/\w+$/, () => 300],
  [/^\/onchain\/networks\/[\w-]+\/pools\/\w+\/ohlcv\/(minute|hour|day)$/, closedBy('before_timestamp')],
  [/^\/onchain\/simple\/networks\/[\w-]+\/token_price\/[\w,]+$/, () => 60],
]

/** A key sent by the caller is dropped, never forwarded. */
const KEY_PARAM = /api[-_]?key/i

export async function handleCoinGecko(req: Request, env: Env, ctx: Ctx, now = Date.now() / 1000): Promise<Response> {
  const url = new URL(req.url)
  if (url.pathname === '/' || url.pathname === '/health') return json({ ok: true, service: 'coingecko-proxy' })
  const g = await gate(req, env)
  if (g instanceof Response) return g
  if (req.method !== 'GET') return json({ error: 'GET only' }, 405, g.cors)
  if (!url.pathname.startsWith(`${PREFIX}/`)) return json({ error: 'not found' }, 404, g.cors)
  const path = url.pathname.slice(PREFIX.length)
  const route = ROUTES.find(([re]) => re.test(path))
  if (!route) return json({ error: `not a proxied CoinGecko path: ${path}` }, 404, g.cors)

  const qs = canonicalQuery(url.searchParams, KEY_PARAM)
  const ttl = route[1](url.searchParams, now)
  const base = (env.COINGECKO_BASE_URL || (env.COINGECKO_API_KEY ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3')).replace(/\/$/, '')
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'yieldcircle-tax-proxy/0.1' }
  if (env.COINGECKO_API_KEY) headers[base.includes('pro-api') ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] = env.COINGECKO_API_KEY
  const target = `${base}${path}${qs ? `?${qs}` : ''}`
  const res = await edgeCached(ctx, `https://coingecko.proxy${path}${qs ? `?${qs}` : ''}`, ttl, () => ctx.fetch(target, { headers }))
  return withHeaders(res, g.cors)
}

export default {
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => handleCoinGecko(req, env, workerCtx(ctx)),
}
