import { chainIdOf, type Fetchers } from '@yieldcircle-tax/core'
import { CoinGecko } from './coingecko.js'
import { EvmRpc } from './evm.js'
import { Limiter, noCache, type Cache } from './http.js'
import { indexEvents, indexOpenPositions } from './indexApi.js'

export { indexExamples, type Example } from './indexApi.js'
import { SolanaRpc } from './solana.js'

export { CoinGecko } from './coingecko.js'
export { EvmRpc } from './evm.js'
export { SolanaRpc, discriminator } from './solana.js'
export { Limiter, fetchJson, cached, noCache, redact, type Cache } from './http.js'

/** The settings both the Worker and the CLI read (names as in .env.example). */
export interface Env {
  COINGECKO_API_KEY?: string
  COINGECKO_BASE_URL?: string
  COINGECKO_RPM?: string
  SOLANA_RPC_URL?: string
  /** on | off; default on only with a provider SOLANA_RPC_URL (the public one blocks Workers) */
  CHAIN_READS?: string
  SOLANA_RPC_RPS?: string
  SOL_INDEX_URL?: string
  EVM_INDEX_URL?: string
  [k: `RPC_URL_${number}`]: string | undefined
}

export interface Caches {
  /** prices, the id map: may expire */
  kv: Cache
  /** raw transactions: never expire */
  blobs: Cache
}

/** Every fetcher core needs, built from env. */
export function makeFetchers(env: Env, caches: Caches = { kv: noCache, blobs: noCache }): Fetchers {
  const isPublicSol = !env.SOLANA_RPC_URL || env.SOLANA_RPC_URL.includes('api.mainnet-beta.solana.com')
  const solRps = Number(env.SOLANA_RPC_RPS) || (isPublicSol ? 3 : 25)
  const sol = new SolanaRpc(
    env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com',
    new Limiter(solRps * 60, isPublicSol ? 2 : 8),
    caches.blobs,
  )
  const evmUrls: Record<number, string> = {}
  for (const [k, v] of Object.entries(env)) {
    const m = /^RPC_URL_(\d+)$/.exec(k)
    if (m && v) evmUrls[Number(m[1])] = String(v)
  }
  const evm = new EvmRpc(evmUrls, new Limiter(1200, 8), caches.blobs)
  const cg = new CoinGecko(
    {
      baseUrl: env.COINGECKO_BASE_URL || (env.COINGECKO_API_KEY ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3'),
      apiKey: env.COINGECKO_API_KEY || undefined,
      perMinute: Number(env.COINGECKO_RPM) || undefined,
    },
    caches.kv,
  )
  const urls = {
    sol: env.SOL_INDEX_URL || 'https://sol-positions.1delta.io',
    evm: env.EVM_INDEX_URL || 'https://positions.1delta.io',
  }

  return {
    events: (wallet, family, q) => indexEvents(urls, wallet, family, q),
    openPositions: (wallet, family) => indexOpenPositions(urls, wallet, family),
    tx: (chain, hash) => (chain === 'solana' ? sol.tx(hash) : evm.tx(chainIdOf(chain)!, hash)),
    positionAccounts: (wallet) => sol.positionAccounts(wallet),
    signatures: (account, fromTs) => sol.signatures(account, fromTs),
    coinId: (chain, asset) => cg.coinId(chain, asset),
    coinSeries: (id, currency, from, to) => cg.coinSeries(id, currency, from, to),
    topPool: (chain, asset) => cg.topPool(chain, asset),
    poolSeries: (chain, pool, asset, tf, from, to) => cg.poolSeries(chain, pool, asset, tf, from, to),
    tokenMeta: async (chain, asset) => {
      if (chain === 'solana') {
        const decimals = await sol.mintDecimals(asset)
        if (decimals === null) return null
        return { decimals, symbol: (await cg.symbol(chain, asset).catch(() => null)) ?? `${asset.slice(0, 4)}…` }
      }
      const m = await evm.tokenMeta(chainIdOf(chain)!, asset)
      return m && { ...m, symbol: m.symbol || ((await cg.symbol(chain, asset).catch(() => null)) ?? `${asset.slice(0, 6)}…`) }
    },
  }
}
export * from './api.js'

/**
 * Whether reports read the chain (fees, rent, loop swaps, coverage check). Deferred by default:
 * on only when CHAIN_READS=on, or when SOLANA_RPC_URL is a provider URL and CHAIN_READS is unset.
 */
export function chainReadsFrom(env: Env): boolean {
  const flag = (env.CHAIN_READS ?? '').toLowerCase()
  if (flag === 'on') return true
  if (flag === 'off') return false
  return !!env.SOLANA_RPC_URL && !env.SOLANA_RPC_URL.includes('api.mainnet-beta.solana.com')
}
