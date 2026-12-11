/** Fetch helpers shared by the Worker and the CLI: retry with backoff, a token bucket, a cache. */

export interface Cache {
  get(key: string): Promise<string | null>
  /** ttl in seconds; omitted = keep for good */
  put(key: string, value: string, ttl?: number): Promise<void>
}

export const noCache: Cache = { get: async () => null, put: async () => {} }

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    body: string,
  ) {
    super(`HTTP ${status} for ${redact(url)}: ${body.slice(0, 200)}`)
  }
}

/**
 * A URL safe to show anywhere (logs, the Worker's public job status). RPC providers put keys in
 * the path or the query, so only the hosts we know carry none keep theirs (CoinGecko sends its
 * key in a header; the 1delta index takes none), and even then credential-like params are masked.
 * Every other URL is cut to its origin.
 */
export function redact(url: string): string {
  try {
    const u = new URL(url)
    if (!/(^|\.)(coingecko\.com|1delta\.io)$/.test(u.hostname)) return `${u.origin}/***`
    for (const [k] of [...(u.searchParams as unknown as Iterable<[string, string]>)])
      if (/key|token|secret|auth/i.test(k)) u.searchParams.set(k, '***')
    return u.toString()
  } catch {
    return '<url>'
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** At most `perMinute` calls a minute, and at most `concurrent` in flight. */
export class Limiter {
  private tokens: number
  private last = Date.now()
  private active = 0
  private queue: (() => void)[] = []
  constructor(
    private perMinute: number,
    private concurrent = 8,
  ) {
    this.tokens = Math.min(perMinute, concurrent)
  }
  private refill() {
    const now = Date.now()
    this.tokens = Math.min(this.perMinute, this.tokens + ((now - this.last) / 60_000) * this.perMinute)
    this.last = now
  }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    while (this.active >= this.concurrent) await new Promise<void>((r) => this.queue.push(r))
    this.active++
    try {
      for (;;) {
        this.refill()
        if (this.tokens >= 1) break
        await sleep(Math.ceil(((1 - this.tokens) / this.perMinute) * 60_000))
      }
      this.tokens -= 1
      return await fn()
    } finally {
      this.active--
      this.queue.shift()?.()
    }
  }
}

export interface FetchOpts {
  method?: string
  headers?: Record<string, string>
  body?: string
  tries?: number
  limiter?: Limiter
}

/** JSON over HTTP, retrying 429 and 5xx with backoff (honouring Retry-After). */
export async function fetchJson<T = any>(url: string, o: FetchOpts = {}): Promise<T> {
  const tries = o.tries ?? 6
  let lastErr: unknown
  for (let i = 0; i < tries; i++) {
    const call = () =>
      fetch(url, {
        method: o.method ?? 'GET',
        headers: { accept: 'application/json', 'user-agent': 'yieldcircle-tax/0.1', ...o.headers },
        body: o.body,
      })
    try {
      const res = await (o.limiter ? o.limiter.run(call) : call())
      if (res.ok) return (await res.json()) as T
      const body = await res.text()
      if (res.status === 429 || res.status >= 500) {
        const ra = Number(res.headers.get('retry-after'))
        lastErr = new HttpError(res.status, url, body)
        await sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 1000 * 2 ** i)
        continue
      }
      throw new HttpError(res.status, url, body)
    } catch (e) {
      if (e instanceof HttpError && e.status !== 429 && e.status < 500) throw e
      lastErr = e
      await sleep(1000 * 2 ** i)
    }
  }
  if (lastErr instanceof HttpError) throw lastErr
  // a network error's message may quote the URL it failed on: never pass a key through
  const msg = lastErr instanceof Error ? lastErr.message.split(url).join(redact(url)) : ''
  throw new Error(`request to ${redact(url)} failed${msg ? `: ${msg}` : ''}`)
}

/** `fn` through the cache: JSON-encoded, bigint-safe is not needed (raw RPC JSON only). */
export async function cached<T>(cache: Cache, key: string, ttl: number | undefined, fn: () => Promise<T>): Promise<T> {
  const hit = await cache.get(key)
  if (hit !== null) return JSON.parse(hit) as T
  const v = await fn()
  if (v !== null && v !== undefined) await cache.put(key, JSON.stringify(v), ttl)
  return v
}
