import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Cache, Env } from '@yieldcircle-tax/service'

/** `.env` at the repo root, then the process environment on top. Values are never printed. */
export function loadEnv(root: string): Env {
  const env: Record<string, string> = {}
  const file = join(root, '.env')
  if (existsSync(file))
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line)
      if (m && m[2] !== '') env[m[1]!] = m[2]!.replace(/^(['"])(.*)\1$/, '$2')
    }
  for (const [k, v] of Object.entries(process.env)) if (v && /^(COINGECKO_|SOLANA_|SOL_INDEX|EVM_INDEX|RPC_URL_)/.test(k)) env[k] = v
  return env as Env
}

/** A cache on disk under `.cache/`: one file per key, with an expiry. */
export function diskCache(dir: string): Cache {
  mkdirSync(dir, { recursive: true })
  const path = (key: string) => join(dir, createHash('sha1').update(key).digest('hex') + '.json')
  return {
    async get(key) {
      const p = path(key)
      if (!existsSync(p)) return null
      const { exp, v } = JSON.parse(readFileSync(p, 'utf8')) as { exp: number | null; v: string }
      return exp !== null && exp < Date.now() ? null : v
    },
    async put(key, v, ttl) {
      writeFileSync(path(key), JSON.stringify({ exp: ttl ? Date.now() + ttl * 1000 : null, v }))
    },
  }
}
