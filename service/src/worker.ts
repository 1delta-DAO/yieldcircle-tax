/**
 * The Cloudflare Worker (plan § M6): the API in api.ts on R2 (job status, results and raw
 * transactions) and a Queue (report jobs), plus the test page in web/ as static assets.
 * Keys live in Worker secrets only.
 */
import { fetchJson, type Cache } from './http.js'
import { chainReadsFrom, makeFetchers, type Env as FetcherEnv } from './fetchers.js'
import { indexExamples } from './indexApi.js'
import { handle, runJob, type ApiDeps, type BlobStore, type Job, type JobStore } from './api.js'

export interface Env extends FetcherEnv {
  JOBS: KVNamespace
  PRICES: KVNamespace
  BLOBS: R2Bucket
  REPORTS: Queue<Job>
  ALLOWED_ORIGINS?: string
  /** reports one IP may start per hour; default 5 */
  REPORTS_PER_HOUR?: string
}

const RESULT_TTL = 7 * 86400

const kvCache = (kv: KVNamespace, prefix: string): Cache => ({
  get: (k) => kv.get(prefix + k),
  // KV needs a TTL of at least 60 s
  put: (k, v, ttl) => kv.put(prefix + k, v, ttl ? { expirationTtl: Math.max(60, ttl) } : undefined),
})
const r2Cache = (r2: R2Bucket, prefix: string): Cache => ({
  get: async (k) => (await r2.get(prefix + k))?.text() ?? null,
  put: async (k, v) => void (await r2.put(prefix + k, v)),
})

/**
 * Job status lives in R2, next to the report (and expires with it, by the lifecycle rule): R2 reads
 * see the latest write everywhere. KV did not: a read is cached where it happens for 60 s, so a page
 * polling from one place saw "queued" for a minute while the queue consumer, elsewhere, had long
 * finished. The per-IP counter can be eventually consistent and stays in KV.
 */
const statusKey = (id: string) => `reports/${id}/status.json`

const jobStore = (env: Env): JobStore => ({
  get: async (id) => {
    const obj = await env.BLOBS.get(statusKey(id))
    if (obj) return JSON.parse(await obj.text())
    // jobs created before the status moved to R2
    const old = await env.JOBS.get(`job:${id}`)
    return old ? JSON.parse(old) : null
  },
  put: async (id, s) => void (await env.BLOBS.put(statusKey(id), JSON.stringify(s), { httpMetadata: { contentType: 'application/json' } })),
  hit: async (ip) => {
    const key = `rl:${ip}:${Math.floor(Date.now() / 3600_000)}`
    const n = Number((await env.JOBS.get(key)) ?? 0) + 1
    await env.JOBS.put(key, String(n), { expirationTtl: 3600 })
    return n
  },
})

const blobStore = (env: Env): BlobStore => ({
  put: async (key, body, contentType) => void (await env.BLOBS.put(key, body, { httpMetadata: { contentType } })),
  get: async (key) => (await env.BLOBS.get(key))?.body ?? null,
})

function deps(env: Env): ApiDeps {
  return {
    jobs: jobStore(env),
    blobs: blobStore(env),
    enqueue: async (job) => void (await env.REPORTS.send(job)),
    currencies: async () => {
      const hit = await env.PRICES.get('cg:vs')
      if (hit) return new Set(JSON.parse(hit) as string[])
      const pro = (env.COINGECKO_BASE_URL ?? '').includes('pro-api')
      const base = env.COINGECKO_BASE_URL || 'https://pro-api.coingecko.com/api/v3'
      const list = await fetchJson<string[]>(`${base}/simple/supported_vs_currencies`, {
        headers: env.COINGECKO_API_KEY ? { [pro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: env.COINGECKO_API_KEY } : {},
      })
      await env.PRICES.put('cg:vs', JSON.stringify(list), { expirationTtl: 86400 })
      return new Set(list)
    },
    examples: async () => {
      const hit = await env.PRICES.get('examples:v2')
      if (hit) return JSON.parse(hit)
      const list = await indexExamples({ sol: env.SOL_INDEX_URL || 'https://sol-positions.1delta.io', evm: env.EVM_INDEX_URL || 'https://positions.1delta.io' })
      if (list.length) await env.PRICES.put('examples:v2', JSON.stringify(list), { expirationTtl: 600 })
      return list
    },
    allowedOrigins: (env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    perIpPerHour: Number(env.REPORTS_PER_HOUR) || 5,
    years: [2025, 2026],
    maxWallets: 10,
  }
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    // the test page is served from static assets before the Worker runs; everything else is the API
    return (await handle(req, deps(env))) ?? new Response('not found', { status: 404 })
  },

  async queue(batch: MessageBatch<Job>, env: Env): Promise<void> {
    const f = makeFetchers(env, { kv: kvCache(env.PRICES, 'c:'), blobs: r2Cache(env.BLOBS, 'cache/') })
    for (const msg of batch.messages) {
      await runJob(msg.body, jobStore(env), blobStore(env), f, { chainReads: chainReadsFrom(env) })
      msg.ack()
    }
  },
}
