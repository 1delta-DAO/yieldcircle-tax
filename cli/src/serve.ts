#!/usr/bin/env tsx
/**
 * pnpm start [--port 8787] [--year 2026] [--currency EUR] [--no-prompt]
 *
 * In a terminal it also asks for an address and prints the report there (prompt.ts).
 *
 * The API and the test page on this machine, with the keys from .env: the same routes as the
 * Worker (service/src/api.ts), jobs run in-process, results kept in memory, caches in .cache/.
 * Listens on 127.0.0.1 only.
 */
import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cached, chainReadsFrom, fetchJson, handle, indexExamples, makeFetchers, runJob, type ApiDeps, type Status } from '@yieldcircle-tax/service'
import { diskCache, loadEnv } from './env.js'
import { promptLoop } from './prompt.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const webDir = join(root, 'web')
const arg = (name: string) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : undefined)
const port = Number(arg('--port')) || 8787

const env = loadEnv(root)
const cache = diskCache(join(root, '.cache'))
const f = makeFetchers(env, { kv: cache, blobs: cache })
const chainReads = chainReadsFrom(env)
const statuses = new Map<string, Status>()
const blobs = new Map<string, string>()

const cgBase = env.COINGECKO_BASE_URL || (env.COINGECKO_API_KEY ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3')
const cgHeaders: Record<string, string> = env.COINGECKO_API_KEY
  ? { [cgBase.includes('pro-api') ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: env.COINGECKO_API_KEY }
  : {}

const deps: ApiDeps = {
  jobs: {
    get: async (id) => statuses.get(id) ?? null,
    put: async (id, s) => void statuses.set(id, s),
    hit: async () => 1,
  },
  blobs: {
    put: async (k, v) => void blobs.set(k, v),
    get: async (k) => blobs.get(k) ?? null,
  },
  enqueue: async (job) => {
    setImmediate(() => void runJob(job, deps.jobs, deps.blobs, f, { chainReads }))
  },
  currencies: async () =>
    new Set(await cached(cache, 'cg:vs', 86400, () => fetchJson<string[]>(`${cgBase}/simple/supported_vs_currencies`, { headers: cgHeaders }))),
  examples: () =>
    cached(cache, 'examples:v2', 600, () =>
      indexExamples({ sol: env.SOL_INDEX_URL || 'https://sol-positions.1delta.io', evm: env.EVM_INDEX_URL || 'https://positions.1delta.io' }),
    ),
  allowedOrigins: [],
  perIpPerHour: Infinity,
  years: [2025, 2026],
  maxWallets: 10,
}

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }

createServer(async (req, res) => {
  try {
    const url = `http://127.0.0.1:${port}${req.url ?? '/'}`
    const body = req.method === 'POST' ? await new Promise<string>((ok) => {
      let s = ''
      req.on('data', (c) => (s += c))
      req.on('end', () => ok(s))
    }) : undefined
    const r = await handle(new Request(url, { method: req.method, headers: req.headers as Record<string, string>, body }), deps)
    if (r) {
      const headers: Record<string, string> = {}
      r.headers.forEach((v, k) => (headers[k] = v))
      res.writeHead(r.status, headers)
      res.end(Buffer.from(await r.arrayBuffer()))
      return
    }
    // static files from web/
    const path = new URL(url).pathname
    const file = normalize(join(webDir, path === '/' ? 'index.html' : path))
    if (!file.startsWith(webDir) || !existsSync(file) || !statSync(file).isFile()) {
      res.writeHead(404).end('not found')
      return
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
    res.end(readFileSync(file))
  } catch (e) {
    res.writeHead(500).end(e instanceof Error ? e.message : 'error')
  }
}).listen(port, '127.0.0.1', () => {
  console.log(`yieldcircle-tax dev: http://127.0.0.1:${port}`)
  console.log(chainReads ? 'chain reads: on' : 'chain reads: off (index-only reports; set SOLANA_RPC_URL to a provider or CHAIN_READS=on)')
  if (!env.COINGECKO_API_KEY) console.log('note: no COINGECKO_API_KEY, using the public API (slow)')
  if (process.stdin.isTTY && !process.argv.includes('--no-prompt'))
    void promptLoop({
      base: `http://127.0.0.1:${port}`,
      root,
      year: Number(arg('--year')) || new Date().getUTCFullYear(),
      currency: (arg('--currency') ?? 'EUR').toUpperCase(),
    })
})
