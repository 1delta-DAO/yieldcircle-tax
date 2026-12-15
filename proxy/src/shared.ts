/**
 * What the three proxy Workers share: who may call them (browser origins, or a bearer token for
 * servers), a per-IP rate limit, CORS, and the edge cache in front of the upstream.
 */

export interface ProxyEnv {
  /** comma-separated browser origins; `*` lets anyone in (local dev) */
  ALLOWED_ORIGINS?: string
  /** optional secret: `authorization: Bearer <token>` gets in from anywhere, without the rate limit */
  PROXY_TOKEN?: string
  /** the Workers rate-limit binding, keyed by client IP; absent = no limit */
  LIMIT?: RateLimit
}

/** The runtime pieces a handler needs, injectable for tests. */
export interface Ctx {
  fetch: (input: string | Request, init?: RequestInit) => Promise<Response>
  /** the edge cache; null where there is none */
  cache: Cache | null
  waitUntil(p: Promise<unknown>): void
}

export const workerCtx = (ctx: ExecutionContext): Ctx => ({
  fetch: (input, init) => fetch(input, init),
  cache: typeof caches === 'undefined' ? null : caches.default,
  waitUntil: (p) => ctx.waitUntil(p),
})

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

const origins = (env: ProxyEnv) => (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

export const clientIp = (req: Request) => req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'local'

/**
 * Lets a request in or answers it: CORS preflight, a 403 for an unknown origin without the token,
 * a 429 past the rate limit. `cors` goes on every response the caller sends.
 *
 * An Origin header is only a browser's word: the rate limit, not the origin list, is what keeps a
 * script from spending the upstream quota.
 */
export async function gate(req: Request, env: ProxyEnv): Promise<{ cors: Record<string, string> } | Response> {
  const list = origins(env)
  const origin = req.headers.get('origin') ?? ''
  const anyOrigin = list.includes('*')
  const cors: Record<string, string> =
    anyOrigin || (origin && list.includes(origin))
      ? {
          'access-control-allow-origin': origin || '*',
          'access-control-allow-methods': 'GET,POST,OPTIONS',
          'access-control-allow-headers': 'content-type,authorization',
          vary: 'origin',
        }
      : {}
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })

  const auth = req.headers.get('authorization') ?? ''
  const trusted = !!env.PROXY_TOKEN && sameText(auth, `Bearer ${env.PROXY_TOKEN}`)
  if (!trusted && !anyOrigin && !(origin && list.includes(origin))) return json({ error: 'origin not allowed' }, 403, cors)
  if (!trusted && env.LIMIT) {
    const { success } = await env.LIMIT.limit({ key: clientIp(req) })
    if (!success) return json({ error: 'rate limit reached, retry in a minute' }, 429, { 'retry-after': '60', ...cors })
  }
  return { cors }
}

export function withHeaders(res: Response, headers: Record<string, string>): Response {
  const out = new Response(res.body, res)
  for (const [k, v] of Object.entries(headers)) out.headers.set(k, v)
  return out
}

/** The query with its params sorted and those named in `drop` removed: one cache entry per request. */
export function canonicalQuery(q: URLSearchParams, drop: RegExp = /$^/): string {
  const kept = [...(q as unknown as Iterable<[string, string]>)].filter(([k]) => !drop.test(k))
  kept.sort(([a, x], [b, y]) => (a === b ? (x < y ? -1 : x > y ? 1 : 0) : a < b ? -1 : 1))
  return new URLSearchParams(kept).toString()
}

/**
 * `upstream()` through the edge cache under `key` (a URL that carries no secret). Only 200s are
 * stored, for `ttl` seconds; 0 skips the cache. Only the content type of the upstream response is
 * passed on, so no upstream cookie or header leaks through.
 */
export async function edgeCached(ctx: Ctx, key: string, ttl: number, upstream: () => Promise<Response>): Promise<Response> {
  const cacheKey = new Request(key)
  if (ctx.cache && ttl > 0) {
    const hit = await ctx.cache.match(cacheKey)
    if (hit) return withHeaders(hit, { 'x-proxy-cache': 'HIT' })
  }
  let res: Response
  try {
    res = await upstream()
  } catch {
    return json({ error: 'upstream unreachable' }, 502)
  }
  const headers: Record<string, string> = {
    'content-type': res.headers.get('content-type') ?? 'application/json',
    'cache-control': res.ok && ttl > 0 ? `public, max-age=${ttl}` : 'no-store',
    'x-proxy-cache': 'MISS',
  }
  const retry = res.headers.get('retry-after')
  if (retry) headers['retry-after'] = retry
  const out = new Response(res.body, { status: res.status, headers })
  if (ctx.cache && ttl > 0 && res.status === 200) {
    const copy = out.clone()
    ctx.waitUntil(ctx.cache.put(cacheKey, copy))
  }
  return out
}
