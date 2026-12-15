/**
 * The tax-results Worker: the tax estimate as an API of its own, in front of the report service
 * (the yieldcircle-tax Worker, reached through a service binding).
 *
 *   POST /tax                       {wallets, year, jurisdiction} → 202 {id, currency}; queues the report
 *                                   in the currency the jurisdiction needs (de → EUR, us → USD)
 *   GET  /tax/:id?jurisdiction=…&…  202 {status, progress} while the report runs, then the estimate;
 *                                   the query is the profile (entity, income, joint, church, other22,
 *                                   status, hebesatz) as the service's /report/:id/tax takes it
 *   GET  /tax/:id/report.html?…     the same estimate as the printable report for a tax consultant
 *   POST /tax/estimate?…            body: a report.json → the estimate, computed here, nothing stored
 *   POST /tax/estimate.html?…       the same, as the printable report
 */
import { taxCurrency, taxFromQuery, consultantReport, type Report } from '@yieldcircle-tax/core'
import { clientIp, gate, json, workerCtx, type Ctx, type ProxyEnv } from './shared.js'

export interface Env extends ProxyEnv {
  /** service binding to the report Worker */
  API?: Fetcher
  /** the report service over HTTP instead of the binding: local dev only (the service would then
   * see every caller as this Worker's IP and rate-limit them together) */
  SERVICE_URL?: string
  /** largest report.json POST /tax/estimate takes, bytes; default 25 MB */
  MAX_REPORT_BYTES?: string
}

const ID = /^[0-9a-f-]{36}$/

type Upstream = (path: string, init?: RequestInit) => Promise<Response>

function upstreamOf(env: Env, ctx: Ctx): Upstream | null {
  if (env.SERVICE_URL) return (path, init) => ctx.fetch(`${env.SERVICE_URL!.replace(/\/$/, '')}${path}`, init)
  if (env.API) return (path, init) => env.API!.fetch(`https://service${path}`, init)
  return null
}

const isReport = (r: any): r is Report =>
  !!r && typeof r === 'object' && typeof r.year === 'number' && typeof r.currency === 'string' && Array.isArray(r.rows) && Array.isArray(r.positions)

function estimateResponse(report: Report, q: URLSearchParams, html: boolean, cors: Record<string, string>): Response {
  const estimate = taxFromQuery(report, q)
  if (typeof estimate === 'string') return json({ error: estimate }, 400, cors)
  if (html) return new Response(consultantReport(report, estimate), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...cors } })
  return json(estimate, 200, { 'cache-control': 'no-store', ...cors })
}

/** The service's answer, its body as is, with only the content type and our CORS headers. */
function relay(res: Response, cors: Record<string, string>): Response {
  return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store', ...cors } })
}

export async function handleTax(req: Request, env: Env, ctx: Ctx): Promise<Response> {
  const url = new URL(req.url)
  if (url.pathname === '/' || url.pathname === '/health') return json({ ok: true, service: 'tax' })
  const g = await gate(req, env)
  if (g instanceof Response) return g
  const { cors } = g
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] !== 'tax') return json({ error: 'not found' }, 404, cors)

  // stateless: the caller brings the report
  if (req.method === 'POST' && parts.length === 2 && (parts[1] === 'estimate' || parts[1] === 'estimate.html')) {
    const max = Number(env.MAX_REPORT_BYTES) || 25 * 1024 * 1024
    const text = await req.text()
    if (text.length > max) return json({ error: `report larger than ${max} bytes` }, 413, cors)
    let report: unknown
    try {
      report = JSON.parse(text)
    } catch {
      return json({ error: 'body is not JSON' }, 400, cors)
    }
    if (!isReport(report)) return json({ error: 'body is not a report (year, currency, rows, positions)' }, 400, cors)
    try {
      return estimateResponse(report, url.searchParams, parts[1] === 'estimate.html', cors)
    } catch (e) {
      return json({ error: `cannot estimate this report: ${e instanceof Error ? e.message : String(e)}` }, 400, cors)
    }
  }

  const up = upstreamOf(env, ctx)
  if (!up) return json({ error: 'no report service configured (API binding or SERVICE_URL)' }, 503, cors)
  const fwd = { 'cf-connecting-ip': clientIp(req) }

  if (req.method === 'POST' && parts.length === 1) {
    const body = (await req.json().catch(() => null)) as { wallets?: unknown; year?: unknown; jurisdiction?: unknown } | null
    const j = body?.jurisdiction
    if (j !== 'de' && j !== 'us') return json({ error: 'jurisdiction must be de or us' }, 400, cors)
    const currency = taxCurrency(j)
    const res = await up('/report', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...fwd },
      body: JSON.stringify({ wallets: body!.wallets, year: body!.year, currency }),
    })
    if (!res.ok) return relay(res, cors)
    const { id } = (await res.json()) as { id: string }
    return json({ id, jurisdiction: j, currency }, 202, cors)
  }

  if (req.method === 'GET' && ID.test(parts[1] ?? '') && (parts.length === 2 || (parts.length === 3 && parts[2] === 'report.html'))) {
    const id = parts[1]!
    const sres = await up(`/report/${id}`, { headers: fwd })
    if (!sres.ok) return relay(sres, cors)
    const status = (await sres.json()) as { status: string; progress?: unknown; error?: string }
    if (status.status === 'failed') return json({ id, status: 'failed', error: status.error }, 502, cors)
    if (status.status !== 'done') return json({ id, status: status.status, progress: status.progress ?? null }, 202, { 'retry-after': '5', 'cache-control': 'no-store', ...cors })
    const name = parts.length === 3 ? 'tax-report.html' : 'tax'
    return relay(await up(`/report/${id}/${name}${url.search}`, { headers: fwd }), cors)
  }

  return json({ error: 'not found' }, req.method === 'GET' || req.method === 'POST' ? 404 : 405, cors)
}

export default {
  fetch: (req: Request, env: Env, ctx: ExecutionContext) => handleTax(req, env, workerCtx(ctx)),
}
