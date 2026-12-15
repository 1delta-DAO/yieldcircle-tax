/**
 * The HTTP API, independent of where it runs: the Cloudflare Worker (worker.ts) and the local
 * dev server (cli/src/serve.ts) give it their own job store, blob store and queue.
 *
 *   POST /report                  {wallets, year, currency} → {id}
 *   GET  /report/:id              {status, progress, summary, coverage, truncated, files}
 *   GET  /report/:id/report.json  the whole report: rows, positions, summary, coverage
 *   GET  /report/:id/<name>.csv   yieldcircle-ledger, koinly, positions
 *   GET  /report/:id/tax?jurisdiction=de|us&entity=individual|corporation|fund&income=…
 *        tax estimate for the lending income
 *        individual de: joint=1, church=0|8|9, other22=…   individual us: status=single|mfj
 *        corporation: income may be negative; de: hebesatz=200…1000   fund: no income
 *   GET  /examples                wallets with a position earning right now, for the page's bubbles
 *   GET  /report/:id/tax-report.html?…  the same estimate as a printable report for a tax consultant
 */
import {
  CHAINS,
  buildReport,
  consultantReport,
  familyOf,
  koinlyCsv,
  ledgerCsv,
  positionsCsv,
  profileFromQuery,
  taxFromQuery,
  type Fetchers,
  type Report,
} from '@yieldcircle-tax/core'

export interface Job {
  id: string
  wallets: string[]
  year: number
  currency: string
}

export interface Status {
  status: 'queued' | 'running' | 'done' | 'failed'
  wallets?: string[]
  year?: number
  currency?: string
  progress?: { stage: string; done: number; total: number }
  summary?: unknown
  coverage?: unknown
  truncated?: unknown
  chainReads?: boolean
  files?: string[]
  error?: string
  createdAt: string
}

export interface JobStore {
  get(id: string): Promise<Status | null>
  put(id: string, s: Status): Promise<void>
  /** counts one request from `ip` in the current hour and returns the count so far */
  hit(ip: string): Promise<number>
}

export interface BlobStore {
  put(key: string, body: string, contentType: string): Promise<void>
  get(key: string): Promise<BodyInit | null>
}

export interface ApiDeps {
  jobs: JobStore
  blobs: BlobStore
  enqueue(job: Job): Promise<void>
  /** the vs_currencies CoinGecko supports, lower case */
  currencies(): Promise<Set<string>>
  allowedOrigins: string[]
  perIpPerHour: number
  years: number[]
  maxWallets: number
  /** wallets to try the page with; absent = no /examples */
  examples?(): Promise<unknown[]>
}

export const FILES = { 'yieldcircle-ledger': ledgerCsv, koinly: koinlyCsv, positions: positionsCsv }

function cors(req: Request, deps: ApiDeps): Record<string, string> {
  const origin = req.headers.get('origin') ?? ''
  return deps.allowedOrigins.includes(origin) || deps.allowedOrigins.includes('*')
    ? { 'access-control-allow-origin': origin || '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type', vary: 'origin' }
    : {}
}

const json = (body: unknown, status: number, headers: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

export async function validate(body: any, deps: ApiDeps): Promise<Job | string> {
  if (!body || !Array.isArray(body.wallets)) return 'wallets must be an array'
  const wallets = [...new Set(body.wallets.map((w: unknown) => String(w).trim()).filter(Boolean))] as string[]
  if (wallets.length < 1 || wallets.length > deps.maxWallets) return `between 1 and ${deps.maxWallets} wallets`
  for (const w of wallets) {
    try {
      familyOf(w)
    } catch {
      return `not a Solana or EVM address: ${w}`
    }
  }
  const year = Number(body.year)
  if (!deps.years.includes(year)) return `year must be one of ${deps.years.join(', ')}`
  const currency = String(body.currency ?? '').toLowerCase()
  if (!(await deps.currencies()).has(currency)) return `currency not supported by CoinGecko: ${currency}`
  return { id: crypto.randomUUID(), wallets, year, currency }
}

const ID = /^[0-9a-f-]{36}$/

/** The tax estimate for `report` as JSON, or as the consultant's printable report when `html`. */
export function taxResponse(report: Report, q: URLSearchParams, html: boolean, headers: Record<string, string> = {}): Response {
  const estimate = taxFromQuery(report, q)
  if (typeof estimate === 'string') return json({ error: estimate }, 400, headers)
  if (html) return new Response(consultantReport(report, estimate), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...headers } })
  return json(estimate, 200, headers)
}

export async function handle(req: Request, deps: ApiDeps): Promise<Response | null> {
  const h = cors(req, deps)
  const url = new URL(req.url)
  if (!url.pathname.startsWith('/report') && url.pathname !== '/examples') return null
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h })
  if (url.pathname === '/examples') {
    if (req.method !== 'GET' || !deps.examples) return json({ error: 'not found' }, 404, h)
    // decoration: an index that is down means no bubbles, not an error page
    const examples = await deps.examples().catch(() => [])
    return json({ examples }, 200, { 'cache-control': 'public, max-age=300', ...h })
  }
  const parts = url.pathname.split('/').filter(Boolean)

  if (req.method === 'POST' && url.pathname === '/report') {
    const job = await validate(await req.json().catch(() => null), deps)
    if (typeof job === 'string') return json({ error: job }, 400, h)
    const ip = req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for') ?? 'local'
    if ((await deps.jobs.hit(ip)) > deps.perIpPerHour) return json({ error: `at most ${deps.perIpPerHour} reports per hour` }, 429, h)
    await deps.jobs.put(job.id, { status: 'queued', wallets: job.wallets, year: job.year, currency: job.currency.toUpperCase(), createdAt: new Date().toISOString() })
    await deps.enqueue(job)
    return json({ id: job.id }, 202, h)
  }
  if (req.method !== 'GET' || parts[0] !== 'report' || !ID.test(parts[1] ?? '')) return json({ error: 'not found' }, 404, h)
  const id = parts[1]!
  if (parts.length === 2) {
    const s = await deps.jobs.get(id)
    return s ? json(s, 200, { 'cache-control': 'no-store', ...h }) : json({ error: 'not found' }, 404, h)
  }
  if (parts.length === 3 && parts[2] === 'report.json') {
    const body = await deps.blobs.get(`reports/${id}/report.json`)
    return body ? new Response(body, { headers: { 'content-type': 'application/json', ...h } }) : json({ error: 'not found' }, 404, h)
  }
  if (parts.length === 3 && (parts[2] === 'tax' || parts[2] === 'tax-report.html')) {
    const profile = profileFromQuery(url.searchParams)
    if (typeof profile === 'string') return json({ error: profile }, 400, h)
    const body = await deps.blobs.get(`reports/${id}/report.json`)
    if (!body) return json({ error: 'not found' }, 404, h)
    return taxResponse((await new Response(body).json()) as Report, url.searchParams, parts[2] === 'tax-report.html', h)
  }
  if (parts.length === 3 && parts[2]!.endsWith('.csv')) {
    const name = parts[2]!.slice(0, -4)
    if (!(name in FILES)) return json({ error: 'not found' }, 404, h)
    const body = await deps.blobs.get(`reports/${id}/${name}.csv`)
    if (!body) return json({ error: 'not found' }, 404, h)
    return new Response(body, {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}.csv"`, ...h },
    })
  }
  return json({ error: 'not found' }, 404, h)
}

/** Runs one report job to the end, writing progress and results; never throws. */
export async function runJob(job: Job, jobs: JobStore, blobs: BlobStore, f: Fetchers, opts: { chainReads?: boolean } = {}): Promise<void> {
  const base = { wallets: job.wallets, year: job.year, currency: job.currency.toUpperCase(), createdAt: new Date().toISOString() }
  try {
    let last = 0
    // progress writes go out one after another, and all land before the final status: a late one
    // must never turn "done" back into "running"
    let writes: Promise<void> = Promise.resolve()
    const report = await buildReport(job.wallets, job.year, job.currency, f, {
      chainReads: opts.chainReads,
      onProgress: (stage, done, total) => {
        if (Date.now() - last < 2000 && done !== total) return
        last = Date.now()
        writes = writes.then(() => jobs.put(job.id, { ...base, status: 'running', progress: { stage, done, total } })).catch(() => {})
      },
    }).finally(() => writes)
    const files: string[] = []
    for (const [name, fn] of Object.entries(FILES)) {
      await blobs.put(`reports/${job.id}/${name}.csv`, fn(report), 'text/csv; charset=utf-8')
      files.push(`${name}.csv`)
    }
    const explorers = Object.fromEntries(Object.entries(CHAINS).map(([c, i]) => [c, i.explorer]))
    await blobs.put(`reports/${job.id}/report.json`, JSON.stringify({ ...report, explorers }), 'application/json')
    await jobs.put(job.id, { ...base, status: 'done', summary: report.summary, coverage: report.coverage, truncated: report.truncated, chainReads: report.chainReads, files })
  } catch (e) {
    await jobs.put(job.id, { ...base, status: 'failed', error: e instanceof Error ? e.message : String(e) })
  }
}
