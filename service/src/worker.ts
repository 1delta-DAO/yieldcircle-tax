/**
 * The Cloudflare Worker (plan § M6). Routes:
 *
 *   POST /report                 {wallets, year, currency} → {id}; the job runs in a Queue consumer
 *   GET  /report/:id             {status, progress, summary, coverage, truncated}
 *   GET  /report/:id/:name.csv   the export, from R2
 *
 * Keys live in Worker secrets only. Status in KV, results in R2 (7-day lifecycle rule on reports/).
 */
import { buildReport, familyOf, koinlyCsv, ledgerCsv, positionsCsv } from '@yieldcircle-tax/core'
import { fetchJson, type Cache } from './http.js'
import { makeFetchers, type Env as FetcherEnv } from './fetchers.js'

export interface Env extends FetcherEnv {
  JOBS: KVNamespace
  PRICES: KVNamespace
  BLOBS: R2Bucket
  REPORTS: Queue<Job>
  ALLOWED_ORIGINS?: string
}

interface Job {
  id: string
  wallets: string[]
  year: number
  currency: string
}

interface Status {
  status: 'queued' | 'running' | 'done' | 'failed'
  progress?: { stage: string; done: number; total: number }
  summary?: unknown
  coverage?: unknown
  truncated?: unknown
  files?: string[]
  error?: string
  createdAt: string
}

const FILES = { 'yieldcircle-ledger': ledgerCsv, koinly: koinlyCsv, positions: positionsCsv }
const RESULT_TTL = 7 * 86400
const PER_IP_PER_HOUR = 5

const kvCache = (kv: KVNamespace, prefix: string): Cache => ({
  get: (k) => kv.get(prefix + k),
  // KV needs a TTL of at least 60 s
  put: (k, v, ttl) => kv.put(prefix + k, v, ttl ? { expirationTtl: Math.max(60, ttl) } : undefined),
})
const r2Cache = (r2: R2Bucket, prefix: string): Cache => ({
  get: async (k) => (await r2.get(prefix + k))?.text() ?? null,
  put: async (k, v) => void (await r2.put(prefix + k, v)),
})

function cors(req: Request, env: Env): Record<string, string> {
  const origin = req.headers.get('origin') ?? ''
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return allowed.includes(origin)
    ? { 'access-control-allow-origin': origin, 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type', vary: 'origin' }
    : {}
}

const json = (body: unknown, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

async function supportedCurrencies(env: Env): Promise<Set<string>> {
  const hit = await env.PRICES.get('cg:vs')
  if (hit) return new Set(JSON.parse(hit) as string[])
  const pro = (env.COINGECKO_BASE_URL ?? '').includes('pro-api')
  const base = env.COINGECKO_BASE_URL || 'https://pro-api.coingecko.com/api/v3'
  const list = await fetchJson<string[]>(`${base}/simple/supported_vs_currencies`, {
    headers: env.COINGECKO_API_KEY ? { [pro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: env.COINGECKO_API_KEY } : {},
  })
  await env.PRICES.put('cg:vs', JSON.stringify(list), { expirationTtl: 86400 })
  return new Set(list)
}

async function validate(body: any, env: Env): Promise<Job | string> {
  if (!body || !Array.isArray(body.wallets)) return 'wallets must be an array'
  const wallets = [...new Set(body.wallets.map(String))] as string[]
  if (wallets.length < 1 || wallets.length > 10) return 'between 1 and 10 wallets'
  for (const w of wallets) {
    try {
      familyOf(w)
    } catch {
      return `not a Solana or EVM address: ${w}`
    }
  }
  const year = Number(body.year)
  if (year !== 2025 && year !== 2026) return 'year must be 2025 or 2026'
  const currency = String(body.currency ?? '').toLowerCase()
  if (!(await supportedCurrencies(env)).has(currency)) return `currency not supported by CoinGecko: ${currency}`
  return { id: crypto.randomUUID(), wallets, year, currency }
}

async function rateLimited(req: Request, env: Env): Promise<boolean> {
  const ip = req.headers.get('cf-connecting-ip') ?? 'unknown'
  const key = `rl:${ip}:${Math.floor(Date.now() / 3600_000)}`
  const n = Number((await env.JOBS.get(key)) ?? 0)
  if (n >= PER_IP_PER_HOUR) return true
  await env.JOBS.put(key, String(n + 1), { expirationTtl: 3600 })
  return false
}

const putStatus = (env: Env, id: string, s: Status) => env.JOBS.put(`job:${id}`, JSON.stringify(s), { expirationTtl: RESULT_TTL })

async function run(job: Job, env: Env) {
  const createdAt = new Date().toISOString()
  const f = makeFetchers(env, { kv: kvCache(env.PRICES, 'c:'), blobs: r2Cache(env.BLOBS, 'cache/') })
  let last = 0
  const report = await buildReport(job.wallets, job.year, job.currency, f, {
    onProgress: (stage, done, total) => {
      if (Date.now() - last < 3000 && done !== total) return
      last = Date.now()
      void putStatus(env, job.id, { status: 'running', progress: { stage, done, total }, createdAt })
    },
  })
  const files: string[] = []
  for (const [name, fn] of Object.entries(FILES)) {
    await env.BLOBS.put(`reports/${job.id}/${name}.csv`, fn(report), { httpMetadata: { contentType: 'text/csv; charset=utf-8' } })
    files.push(`${name}.csv`)
  }
  await putStatus(env, job.id, {
    status: 'done',
    summary: report.summary,
    coverage: report.coverage,
    truncated: report.truncated,
    files,
    createdAt,
  })
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const h = cors(req, env)
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h })
    const url = new URL(req.url)
    const parts = url.pathname.split('/').filter(Boolean)

    if (req.method === 'POST' && url.pathname === '/report') {
      const job = await validate(await req.json().catch(() => null), env)
      if (typeof job === 'string') return json({ error: job }, 400, h)
      if (await rateLimited(req, env)) return json({ error: 'at most 5 reports per hour' }, 429, h)
      await putStatus(env, job.id, { status: 'queued', createdAt: new Date().toISOString() })
      await env.REPORTS.send(job)
      return json({ id: job.id }, 202, h)
    }
    if (req.method === 'GET' && parts[0] === 'report' && parts.length === 2) {
      const s = await env.JOBS.get(`job:${parts[1]}`)
      return s ? new Response(s, { headers: { 'content-type': 'application/json', ...h } }) : json({ error: 'not found' }, 404, h)
    }
    if (req.method === 'GET' && parts[0] === 'report' && parts.length === 3 && parts[2]!.endsWith('.csv')) {
      const name = parts[2]!.slice(0, -4)
      if (!(name in FILES)) return json({ error: 'not found' }, 404, h)
      const obj = await env.BLOBS.get(`reports/${parts[1]}/${name}.csv`)
      if (!obj) return json({ error: 'not found' }, 404, h)
      return new Response(obj.body, {
        headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}.csv"`, ...h },
      })
    }
    return json({ error: 'not found' }, 404, h)
  },

  async queue(batch: MessageBatch<Job>, env: Env): Promise<void> {
    for (const msg of batch.messages) {
      try {
        await run(msg.body, env)
        msg.ack()
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e)
        await putStatus(env, msg.body.id, { status: 'failed', error, createdAt: new Date().toISOString() })
        msg.ack()
      }
    }
  },
}
