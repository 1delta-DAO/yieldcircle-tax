import { describe, expect, it, vi } from 'vitest'
import type { PositionSummary, Report, Row } from '@yieldcircle-tax/core'
import { handleCoinGecko } from '../src/coingecko.js'
import { handlePositions } from '../src/positions.js'
import { handleTax } from '../src/tax.js'
import type { Ctx } from '../src/shared.js'

const ORIGIN = 'https://yieldcircle.io'

function ctxOf(fetcher: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const store = new Map<string, Response>()
  const waits: Promise<unknown>[] = []
  const fetch = vi.fn(async (input: string | Request, init?: RequestInit) => fetcher(String(input instanceof Request ? input.url : input), init))
  const ctx: Ctx = {
    fetch,
    cache: {
      match: async (r: Request) => store.get(r.url)?.clone(),
      put: async (r: Request, res: Response) => void store.set(r.url, res),
    } as unknown as Cache,
    waitUntil: (p) => void waits.push(p),
  }
  return { ctx, fetch, settle: () => Promise.all(waits) }
}

const get = (path: string, headers: Record<string, string> = { origin: ORIGIN }) => new Request(`https://proxy.test${path}`, { headers })
const ok = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'set-cookie': 'x=1' } })

describe('CoinGecko proxy', () => {
  const env = { COINGECKO_API_KEY: 'K', COINGECKO_BASE_URL: 'https://pro-api.coingecko.com/api/v3', ALLOWED_ORIGINS: ORIGIN }

  it('adds the key in a header, drops a key from the caller, caches a closed window', async () => {
    const { ctx, fetch, settle } = ctxOf(() => ok({ prices: [[1000, 0.9]] }))
    const path = '/api/v3/coins/usd-coin/market_chart/range?vs_currency=eur&to=2000&from=1000&x_cg_pro_api_key=evil'
    const res = await handleCoinGecko(get(path), env, ctx, 1_800_000_000)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ prices: [[1000, 0.9]] })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('https://pro-api.coingecko.com/api/v3/coins/usd-coin/market_chart/range?from=1000&to=2000&vs_currency=eur')
    expect((init!.headers as Record<string, string>)['x-cg-pro-api-key']).toBe('K')
    expect(res.headers.get('cache-control')).toBe(`public, max-age=${30 * 86400}`)
    expect(res.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    expect(res.headers.get('set-cookie')).toBeNull()
    await settle()

    const again = await handleCoinGecko(get(path.replace('x_cg_pro_api_key=evil', '')), env, ctx, 1_800_000_000)
    expect(again.headers.get('x-proxy-cache')).toBe('HIT')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('caches a window still open briefly, and an error not at all', async () => {
    const { ctx, settle } = ctxOf(() => new Response('{"error":"busy"}', { status: 429, headers: { 'retry-after': '30' } }))
    const now = 1_800_000_000
    const res = await handleCoinGecko(get(`/api/v3/coins/usd-coin/market_chart/range?vs_currency=eur&from=${now - 3600}&to=${now}`), env, ctx, now)
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('30')
    expect(res.headers.get('cache-control')).toBe('no-store')
    await settle()
    const { ctx: c2 } = ctxOf(() => ok({}))
    const fresh = await handleCoinGecko(get(`/api/v3/coins/usd-coin/market_chart/range?vs_currency=eur&from=${now - 3600}&to=${now}`), env, c2, now)
    expect(fresh.headers.get('cache-control')).toBe('public, max-age=300')
  })

  it('lets through only the listed read-only paths', async () => {
    const { ctx, fetch } = ctxOf(() => ok({}))
    for (const p of ['/api/v3/key', '/api/v3/coins/list/../../key', '/coins/list', '/api/v3/onchain/networks/solana/trades'])
      expect((await handleCoinGecko(get(p), env, ctx)).status).toBe(404)
    expect(fetch).not.toHaveBeenCalled()
    for (const p of ['/api/v3/simple/price?ids=usd-coin&vs_currencies=eur', '/api/v3/onchain/networks/solana/pools/abc/ohlcv/hour?before_timestamp=1'])
      expect((await handleCoinGecko(get(p), env, ctx)).status).toBe(200)
  })

  it('turns away unknown origins unless they hold the token, and applies the rate limit', async () => {
    const { ctx } = ctxOf(() => ok({}))
    const p = '/api/v3/simple/price?ids=usd-coin&vs_currencies=eur'
    expect((await handleCoinGecko(get(p, { origin: 'https://evil.example' }), env, ctx)).status).toBe(403)
    expect((await handleCoinGecko(get(p, {}), env, ctx)).status).toBe(403)
    expect((await handleCoinGecko(get(p, { authorization: 'Bearer T' }), { ...env, PROXY_TOKEN: 'T' }, ctx)).status).toBe(200)
    expect((await handleCoinGecko(get(p, { authorization: 'Bearer X' }), { ...env, PROXY_TOKEN: 'T' }, ctx)).status).toBe(403)
    const LIMIT = { limit: vi.fn(async () => ({ success: false })) } as unknown as RateLimit
    const limited = await handleCoinGecko(get(p, { origin: ORIGIN, 'cf-connecting-ip': '1.2.3.4' }), { ...env, LIMIT }, ctx)
    expect(limited.status).toBe(429)
    expect(LIMIT.limit).toHaveBeenCalledWith({ key: '1.2.3.4' })
    const pre = await handleCoinGecko(new Request(`https://proxy.test${p}`, { method: 'OPTIONS', headers: { origin: ORIGIN } }), env, ctx)
    expect(pre.status).toBe(204)
    expect(pre.headers.get('access-control-allow-origin')).toBe(ORIGIN)
  })
})

describe('positions proxy', () => {
  const env = { ALLOWED_ORIGINS: '*' }
  const SOL = 'EPWi5JoFKimChCgFjN4k9GwFTxWiSphYmBGFU8nbH4cz'
  const EVM = '0x1111111111111111111111111111111111111111'

  it('sends a wallet to the index of its family', async () => {
    const { ctx, fetch } = ctxOf(() => ok({ events: [] }))
    expect((await handlePositions(get(`/accounts/${SOL}/events?since=2026-01-01T00:00:00Z&limit=500`), env, ctx)).status).toBe(200)
    expect((await handlePositions(get(`/positions/${EVM}`), env, ctx)).status).toBe(200)
    expect(fetch.mock.calls.map((c) => c[0])).toEqual([
      `https://sol-positions.1delta.io/accounts/${SOL}/events?limit=500&since=2026-01-01T00%3A00%3A00Z`,
      `https://positions.1delta.io/positions/${EVM}`,
    ])
  })

  it('refuses other routes and non-addresses', async () => {
    const { ctx, fetch } = ctxOf(() => ok({}))
    expect((await handlePositions(get('/accounts/nope/events'), env, ctx)).status).toBe(400)
    expect((await handlePositions(get(`/ingest/state`), env, ctx)).status).toBe(404)
    expect((await handlePositions(get(`/accounts/${SOL}/sync`), env, ctx)).status).toBe(404)
    expect(fetch).not.toHaveBeenCalled()
  })
})

const position: PositionSummary = {
  wallet: 'W', chain: 'solana', venue: 'Kamino', market: 'Main', marketUid: 'm', lenderKey: 'KAMINO', position: 'p1', side: 'supply',
  asset: 'USDC', symbol: 'USDC', in: { amount: '10000', value: 9000 }, out: { amount: '10300', value: 9270 }, status: 'closed', interest: '300', events: 2,
} as PositionSummary
const row = (o: Partial<Row>): Row =>
  ({
    time: '2026-06-01T00:00:00.000Z', wallet: 'W', chain: 'solana', tx: 't', venue: 'Kamino', market: 'Main', position: 'p1', type: 'withdraw',
    asset: 'USDC', symbol: 'USDC', amount: '10300', price: 0.9, value: 9270, currency: 'EUR', priceTime: null, priceSource: 'coin', granularity: null,
    feeAmount: null, feeAsset: null, feeSymbol: null, feeValue: null, indexValueUsd: null, flags: [], logIndex: 0, seq: 0, ...o,
  }) as Row
const report = {
  year: 2026, currency: 'EUR', wallets: ['W'], generatedAt: '', rows: [row({ type: 'deposit', amount: '10000', value: 9000, time: '2026-02-01T00:00:00.000Z' }), row({})],
  positions: [position], coverage: [], truncated: [], chainReads: true, summary: {},
} as unknown as Report

describe('tax API', () => {
  const ID = '0b8e3c1e-1f2a-4c3d-9e8f-123456789abc'
  const env = { ALLOWED_ORIGINS: '*', SERVICE_URL: 'https://service.test' }

  it('queues the report in the currency of the jurisdiction', async () => {
    const { ctx, fetch } = ctxOf(() => new Response(JSON.stringify({ id: ID }), { status: 202 }))
    const req = new Request('https://proxy.test/tax', {
      method: 'POST',
      headers: { 'cf-connecting-ip': '9.9.9.9' },
      body: JSON.stringify({ wallets: ['W'], year: 2026, jurisdiction: 'de' }),
    })
    const res = await handleTax(req, env, ctx)
    expect(res.status).toBe(202)
    expect(await res.json()).toEqual({ id: ID, jurisdiction: 'de', currency: 'EUR' })
    const [url, init] = fetch.mock.calls[0]!
    expect(url).toBe('https://service.test/report')
    expect(JSON.parse(String(init!.body))).toEqual({ wallets: ['W'], year: 2026, currency: 'EUR' })
    expect((init!.headers as Record<string, string>)['cf-connecting-ip']).toBe('9.9.9.9')
    const bad = await handleTax(new Request('https://proxy.test/tax', { method: 'POST', body: JSON.stringify({ wallets: ['W'], year: 2026 }) }), env, ctx)
    expect(bad.status).toBe(400)
  })

  it('answers 202 while the report runs, then relays the estimate', async () => {
    let status = 'running'
    const { ctx, fetch } = ctxOf((url) =>
      url.endsWith(`/report/${ID}`) ? ok({ status, progress: { stage: 'prices', done: 1, total: 4 } }) : ok({ tax: 1 }),
    )
    const running = await handleTax(get(`/tax/${ID}?jurisdiction=de`), env, ctx)
    expect(running.status).toBe(202)
    expect(await running.json()).toMatchObject({ status: 'running', progress: { stage: 'prices' } })
    status = 'done'
    const done = await handleTax(get(`/tax/${ID}/report.html?jurisdiction=de&entity=corporation`), env, ctx)
    expect(done.status).toBe(200)
    expect(fetch.mock.calls.at(-1)![0]).toBe(`https://service.test/report/${ID}/tax-report.html?jurisdiction=de&entity=corporation`)
  })

  it('estimates a posted report without storing anything', async () => {
    const { ctx, fetch } = ctxOf(() => ok({}))
    const post = (q: string, body: string) => handleTax(new Request(`https://proxy.test/tax/estimate${q}`, { method: 'POST', body }), env, ctx)
    const res = await post('?jurisdiction=de&entity=corporation', JSON.stringify(report))
    expect(res.status).toBe(200)
    const est = (await res.json()) as { entity: string; totals: { income: number } }
    expect(est.entity).toBe('corporation')
    expect(est.totals.income).toBeCloseTo(270, 2)
    const html = await handleTax(new Request('https://proxy.test/tax/estimate.html?jurisdiction=de&income=50000', { method: 'POST', body: JSON.stringify(report) }), env, ctx)
    expect(html.headers.get('content-type')).toContain('text/html')
    expect((await post('?jurisdiction=us', JSON.stringify(report))).status).toBe(400)
    expect((await post('?jurisdiction=de', '{"year":2026}')).status).toBe(400)
    expect((await post('?jurisdiction=de', 'nope')).status).toBe(400)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('says so when no report service is configured', async () => {
    const { ctx } = ctxOf(() => ok({}))
    expect((await handleTax(get(`/tax/${ID}?jurisdiction=de`), { ALLOWED_ORIGINS: '*' }, ctx)).status).toBe(503)
  })
})
