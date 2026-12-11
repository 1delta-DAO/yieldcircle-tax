import { CHAINS, type Chain } from '@yieldcircle-tax/core'
import { cached, fetchJson, Limiter, type Cache } from './http.js'

/**
 * The CoinGecko client: the id map, market_chart/range, and the onchain (GeckoTerminal) fallback.
 * The key goes in a header, never in a URL, so it cannot end up in a log line.
 */
export interface CoinGeckoConfig {
  baseUrl: string
  apiKey?: string
  /** calls a minute; defaults by plan: 500 (paid), 30 (Demo), 10 (no key) */
  perMinute?: number
}

type IdMap = Record<string, Record<string, { id: string; symbol: string }>>

const DAY = 86400

export class CoinGecko {
  private limiter: Limiter
  private headers: Record<string, string>
  private idMap: Promise<IdMap> | null = null

  constructor(
    private cfg: CoinGeckoConfig,
    private cache: Cache,
  ) {
    const pro = cfg.baseUrl.includes('pro-api')
    this.headers = cfg.apiKey ? { [pro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: cfg.apiKey } : {}
    this.limiter = new Limiter(cfg.perMinute ?? (cfg.apiKey ? (pro ? 500 : 30) : 10), 6)
  }

  private get<T = any>(path: string): Promise<T> {
    return fetchJson<T>(`${this.cfg.baseUrl}${path}`, { headers: this.headers, limiter: this.limiter, tries: 7 })
  }

  /** (platform → address → coin) for the platforms in CHAINS, from /coins/list?include_platform=true, cached 24 h. */
  private ids(): Promise<IdMap> {
    this.idMap ??= cached(this.cache, 'cg:idmap:v1', DAY, async () => {
      const list = await this.get<{ id: string; symbol: string; platforms?: Record<string, string> }[]>(
        '/coins/list?include_platform=true',
      )
      const wanted = new Set(Object.values(CHAINS).map((c) => c.platform))
      const map: IdMap = {}
      for (const coin of list)
        for (const [platform, address] of Object.entries(coin.platforms ?? {})) {
          if (!address || !wanted.has(platform)) continue
          const key = platform === 'solana' ? address : address.toLowerCase()
          ;(map[platform] ??= {})[key] ??= { id: coin.id, symbol: coin.symbol.toUpperCase() }
        }
      return map
    })
    return this.idMap
  }

  private async lookup(chain: Chain, asset: string) {
    const info = CHAINS[chain]
    if (!info) return null
    const m = (await this.ids())[info.platform]
    return m?.[chain === 'solana' ? asset : asset.toLowerCase()] ?? null
  }

  async coinId(chain: Chain, asset: string): Promise<string | null> {
    return (await this.lookup(chain, asset))?.id ?? null
  }

  async symbol(chain: Chain, asset: string): Promise<string | null> {
    return (await this.lookup(chain, asset))?.symbol ?? null
  }

  /**
   * `/coins/{id}/market_chart/range` as [unix seconds, price]. A window that ended more than a day
   * ago never changes and is cached for good; a recent one for an hour.
   */
  coinSeries(id: string, currency: string, from: number, to: number): Promise<[number, number][]> {
    const done = to < Date.now() / 1000 - DAY
    return cached(this.cache, `cg:range:${id}:${currency}:${from}:${to}`, done ? undefined : 3600, async () => {
      const r = await this.get<{ prices?: [number, number][] }>(
        `/coins/${encodeURIComponent(id)}/market_chart/range?vs_currency=${encodeURIComponent(currency)}&from=${from}&to=${to}`,
      )
      return (r.prices ?? []).map(([ms, p]) => [Math.floor(ms / 1000), p] as [number, number])
    })
  }

  /** The token's top pool on the onchain API, cached 24 h. */
  topPool(chain: Chain, asset: string): Promise<string | null> {
    const net = CHAINS[chain]?.network
    if (!net) return Promise.resolve(null)
    return cached(this.cache, `cg:toppool:${net}:${asset}`, DAY, async () => {
      try {
        const r = await this.get<any>(`/onchain/networks/${net}/tokens/${asset}`)
        const id: string | undefined = r?.data?.relationships?.top_pools?.data?.[0]?.id
        return id ? id.replace(new RegExp(`^${net}_`), '') : null
      } catch (e) {
        if (String(e).includes('HTTP 404')) return null
        throw e
      }
    }).then((v) => v ?? null)
  }

  /** Pool OHLCV closes in USD as [unix seconds, price], paged back with before_timestamp. */
  poolSeries(chain: Chain, pool: string, asset: string, timeframe: 'hour' | 'day', from: number, to: number): Promise<[number, number][]> {
    const net = CHAINS[chain]?.network
    if (!net) return Promise.resolve([])
    const done = to < Date.now() / 1000 - DAY
    return cached(this.cache, `cg:ohlcv:${net}:${pool}:${asset}:${timeframe}:${from}:${to}`, done ? undefined : 3600, async () => {
      const out: [number, number][] = []
      let before = to
      for (let i = 0; i < 20; i++) {
        const r = await this.get<any>(
          `/onchain/networks/${net}/pools/${pool}/ohlcv/${timeframe}?aggregate=1&limit=1000&currency=usd&token=${asset}&before_timestamp=${before}`,
        )
        const list: number[][] = r?.data?.attributes?.ohlcv_list ?? []
        if (!list.length) break
        for (const [t, , , , c] of list) if (t! >= from && t! < to) out.push([t!, c!])
        const oldest = Math.min(...list.map((x) => x[0]!))
        if (oldest <= from || list.length < 1000) break
        before = oldest
      }
      return out.sort((a, b) => a[0] - b[0])
    })
  }
}
