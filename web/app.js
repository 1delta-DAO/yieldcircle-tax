// The page: POST /report, poll /report/:id, then draw report.json.
// The API is ?api=https://…, else <meta name="api"> (set when the page is deployed on its own,
// e.g. to Pages), else this page's own origin (the Worker serves the page itself).
const API = (new URLSearchParams(location.search).get('api') || document.querySelector('meta[name="api"]')?.content || '').replace(/\/$/, '')
const $ = (id) => document.getElementById(id)

const FLAGS = {
  not_covered: 'On chain but not in the index: check it and add it by hand.',
  no_price: 'No CoinGecko price at that time; the value is empty.',
  derived: 'Priced from the index (underlying price × exchange rate), converted at CoinGecko FX.',
  price_gap: 'CoinGecko and the index differ by more than 2 %.',
  unmatched_delta: 'A balance change neither the index nor a swap explains (often a receipt or share token).',
  amount_from_chain: 'The index had no amount for this event: it was read from the transaction.',
  amount_missing: 'The index has no amount for this event and the transaction could not settle it: the row shows 0.',
  unmapped: 'An event kind the report does not map; kept as its own type.',
  rent_unrefunded: 'Rent paid this year and not refunded in it: SOL still locked in the account.',
  rent_refund_elsewhere: 'A rent refund that went to another address.',
  fee_paid_by_other: 'Someone else paid the network fee (a relayer or another signer).',
  jito_tip: 'A tip to a Jito block builder.',
  tx_failed: 'The transaction failed: only its fee applies.',
  tx_unread: 'The transaction could not be read: its fees, rent and swaps are unknown.',
}

/** The four flows, in fixed categorical order (validated palette, slots 1–4). */
const FLOWS = [
  { type: 'deposit', label: 'Deposited', c: 'var(--s1)' },
  { type: 'withdraw', label: 'Withdrawn', c: 'var(--s2)' },
  { type: 'borrow', label: 'Borrowed', c: 'var(--s3)' },
  { type: 'repay', label: 'Repaid', c: 'var(--s4)' },
]
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const short = (s, n = 6) => (s && s.length > 2 * n + 1 ? `${s.slice(0, n)}…${s.slice(-4)}` : s || '')
const dash = '<span class="muted">–</span>'
const fmt = (v, d = 2) => Number(v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d })
const money = (v, cur) => (v === null || v === undefined || v === '' ? dash : `${fmt(v)} ${esc(cur)}`)
const bigMoney = (v, cur) => (v === null || v === undefined || v === '' ? dash : `${big(v)} ${esc(cur)}`)
/** Thousand, million, billion, trillion, quadrillion. */
const SCALES = [[1, ''], [1e3, 'k'], [1e6, 'M'], [1e9, 'B'], [1e12, 'T'], [1e15, 'Q']]
/**
 * `v` over the largest scale it reaches, at `digits(scaled)` decimals; a value that rounds up to
 * 1,000 moves to the next scale (`1.0M`, not `1,000k`). Past the quadrillions: an exponent.
 */
function scaled(v, digits, from = 0) {
  const a = Math.abs(v)
  if (a >= 999.5e15) return Number(v).toExponential(Math.max(1, digits(1, SCALES.length - 1)))
  let i = Math.max(from, SCALES.findLastIndex(([n]) => a >= n))
  for (;;) {
    const [n, s] = SCALES[i]
    const d = digits(a / n, i)
    if (i < SCALES.length - 1 && Number((a / n).toFixed(d)) >= 1000) i++
    else return `${fmt(v / n, d)}${s}`
  }
}
/** A chart label: `4.0B` rather than `4,000.0M`, `13.6B`, `12k`, `1.5k`; whole below a thousand. */
const compact = (v) => scaled(v, (x, i) => (i === 0 || x >= 100 || (i === 1 && x >= 10) ? 0 : 1))
/**
 * A headline amount: in full below a million (`512,345.67`), above it two decimals and a scale
 * (`13.62B`), the full figure on hover.
 */
const big = (v) => {
  if (Math.abs(v) < 999_999.995) return fmt(v)
  return `<span title="${esc(fmt(v))}">${scaled(v, () => 2, 2)}</span>`
}
const num = (s) => {
  if (s === null || s === undefined || s === '') return dash
  const n = Number(s)
  return Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: Math.abs(n) < 1 ? 8 : 4 }) : esc(s)
}

// ---------- decoration: the tape under the header, the orbit beside the form ----------

$('tape').innerHTML = Array(2).fill(
  ['Deposits', 'Withdrawals', 'Borrows', 'Repayments', 'Liquidations', 'Priced by CoinGecko', 'Solana', 'EVM', 'Germany', 'United States', 'Person', 'Company', 'Fund', 'Koinly CSV']
    .map((t, i) => `<span>${t}</span><b style="--c:var(--s${(i % 4) + 1})">✦</b>`).join(''),
).join('')

/** The year as a ring of twelve months, the four flows circling it. */
function drawOrbit() {
  const at = (r, deg) => [200 + r * Math.cos(((deg - 90) * Math.PI) / 180), 200 + r * Math.sin(((deg - 90) * Math.PI) / 180)]
  let months = ''
  ;[...'JFMAMJJASOND'].forEach((m, i) => {
    const [x1, y1] = at(150, i * 30), [x2, y2] = at(160, i * 30), [tx, ty] = at(178, i * 30)
    months += `<line class="o-tick" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/><text class="o-month" x="${tx}" y="${ty + 4}" text-anchor="middle">${m}</text>`
  })
  $('orbit').innerHTML = `<svg viewBox="0 0 400 400">
    <defs><linearGradient id="og" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#0b8fb5"/><stop offset="1" stop-color="#7ce9f5"/></linearGradient></defs>
    <circle class="o-ring" cx="200" cy="200" r="150"/><circle class="o-track" cx="200" cy="200" r="118"/><circle class="o-track" cx="200" cy="200" r="86"/>
    <g class="o-spin slow"><circle class="o-arc" cx="200" cy="200" r="150"/></g>${months}
    <g class="o-spin a"><circle cx="200" cy="82" r="10" fill="var(--s1)"/></g>
    <g class="o-spin b"><circle cx="200" cy="114" r="7" fill="var(--s2)"/></g>
    <g class="o-spin c"><circle cx="318" cy="200" r="6" fill="var(--s3)"/></g>
    <g class="o-spin d"><circle cx="200" cy="286" r="8" fill="var(--s4)"/></g>
    <text class="o-cur" x="200" y="160" text-anchor="middle">${esc($('currency').value)}</text>
    <text class="o-year" x="200" y="216" text-anchor="middle">${esc($('year').value)}</text>
    <text class="o-cap" x="200" y="242" text-anchor="middle">LENDING YEAR</text></svg>`
}
$('form').addEventListener('change', () => setTimeout(drawOrbit))

// ---------- connect a wallet: reads its address, signs nothing ----------

/** EVM wallets announce themselves (EIP-6963); Solana wallets inject a provider. */
const evmWallets = new Map()
window.addEventListener('eip6963:announceProvider', (e) => evmWallets.set(e.detail.info.uuid, { name: e.detail.info.name, icon: e.detail.info.icon, provider: e.detail.provider }))
window.dispatchEvent(new Event('eip6963:requestProvider'))

function foundWallets() {
  const list = [...evmWallets.values()].map((w) => ({ name: w.name, icon: w.icon, chain: 'EVM', connect: () => w.provider.request({ method: 'eth_requestAccounts' }) }))
  if (!list.length && window.ethereum) list.push({ name: 'Browser wallet', chain: 'EVM', connect: () => window.ethereum.request({ method: 'eth_requestAccounts' }) })
  const sol = [['Phantom', window.phantom?.solana], ['Solflare', window.solflare], ['Backpack', window.backpack]]
  if (!sol.some(([, p]) => p) && window.solana) sol.push(['Solana wallet', window.solana])
  const seen = new Set()
  for (const [name, p] of sol) {
    if (!p?.connect || seen.has(p)) continue
    seen.add(p)
    list.push({ name, chain: 'Solana', connect: async () => [String((await p.connect())?.publicKey ?? p.publicKey)] })
  }
  return list
}

function addWallets(addresses) {
  const have = $('wallets').value.split(/[\s,]+/).filter(Boolean)
  const lower = new Set(have.map((a) => a.toLowerCase()))
  for (const a of addresses) if (a && !lower.has(a.toLowerCase())) have.push(a), lower.add(a.toLowerCase())
  $('wallets').value = have.join('\n')
  $('wallets').rows = Math.max(2, Math.min(have.length, 6))
}

function note(text, bad = false) {
  $('connectNote').textContent = text
  $('connectNote').classList.toggle('bad', bad)
  $('connectNote').hidden = !text
}

function closeWalletMenu() {
  $('walletMenu').hidden = true
  $('connect').setAttribute('aria-expanded', 'false')
}

$('connect').onclick = () => {
  if (!$('walletMenu').hidden) return closeWalletMenu()
  const list = foundWallets()
  $('walletMenu').innerHTML = list.length
    ? list.map((w, i) => `<button type="button" data-w="${i}">${w.icon?.startsWith('data:image/') ? `<img src="${esc(w.icon)}" alt="" />` : '<i></i>'}<span>${esc(w.name)}</span><small>${w.chain}</small></button>`).join('') +
      '<p>Reads the address only. Nothing is signed and no transaction is sent.</p>'
    : '<p>No wallet found in this browser. Paste an address instead.</p>'
  $('walletMenu').hidden = false
  $('connect').setAttribute('aria-expanded', 'true')
  $('walletMenu').onclick = async (e) => {
    const b = e.target.closest('button[data-w]')
    if (!b) return
    const w = list[Number(b.dataset.w)]
    closeWalletMenu()
    try {
      const got = (await w.connect()).filter(Boolean)
      if (!got.length) throw new Error('the wallet gave no address')
      addWallets(got)
      note(`${w.name}: added ${got.length === 1 ? got[0] : `${got.length} addresses`}.`)
    } catch (err) {
      note(`${w.name}: ${err?.code === 4001 ? 'request declined' : err?.message || 'could not connect'}.`, true)
    }
  }
}
document.addEventListener('click', (e) => { if (!e.target.closest('.connect')) closeWalletMenu() })
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeWalletMenu() })

// ---------- example bubbles: wallets with a position earning right now ----------

const usd = (v) => `$${compact(v)}`

async function drawExamples() {
  const r = await fetch(`${API}/examples`).catch(() => null)
  const list = r?.ok ? (await r.json()).examples : []
  if (!list?.length) return
  const lo = Math.log(Math.min(...list.map((x) => x.perDayUsd))), hi = Math.log(Math.max(...list.map((x) => x.perDayUsd)))
  $('bubbles').innerHTML = list.map((x, i) => {
    const size = Math.round(112 + 64 * (hi > lo ? (Math.log(x.perDayUsd) - lo) / (hi - lo) : 0.5))
    const pair = x.supplied.join(' + ') + (x.borrowed.length ? ` ⇄ ${x.borrowed.join(' + ')}` : '')
    return `<button type="button" class="bubble" data-w="${esc(x.wallet)}" title="${esc(x.wallet)}"
      style="--c:var(--s${(i % 4) + 1});--size:${size}px;--dur:${5 + (i % 5)}s;--delay:-${(i * 1.3) % 6}s;--lift:${(i % 3) * 14}px">
      ${x.logo ? `<img src="${esc(x.logo)}" alt="" loading="lazy" referrerpolicy="no-referrer" />` : ''}
      <b>${esc(pair)}</b><span>${esc(x.venue)}</span>
      <em>+${usd(x.perDayUsd)}/day</em>${x.aprPct === null ? '' : `<small>${fmt(x.aprPct, 1)}% APR</small>`}
      <i>${esc(short(x.wallet))}</i></button>`
  }).join('')
  $('examples').hidden = false
}
$('bubbles').onclick = (e) => {
  const b = e.target.closest('.bubble')
  if (!b) return
  $('wallets').value = b.dataset.w
  $('wallets').rows = 2
  note('')
  window.scrollTo({ top: 0, behavior: 'smooth' })
  $('form').requestSubmit()
}
drawExamples()

let report = null
let filter = 'all'
let breakdownBy = 'venue'

// ---------- running a report ----------

/** A tax jurisdiction fixes the currency its estimate is computed in. */
const JUR = { de: { cur: 'EUR', name: 'Germany' }, us: { cur: 'USD', name: 'United States' } }
const jurOf = (cur) => Object.keys(JUR).find((j) => JUR[j].cur === cur) ?? ''
/** Reports built or opened in this session, by wallets, year and currency: switching back costs nothing. */
const built = new Map()
const builtKey = (wallets, year, cur) => `${[...wallets].sort().join(',')}|${year}|${cur}`

function syncForm() {
  const j = $('jurisdiction').value
  if (j) $('currency').value = JUR[j].cur
  $('currency').disabled = !!j
  $('currencyHint').textContent = j ? 'auto' : ''
}
$('jurisdiction').onchange = syncForm
syncForm()
drawOrbit()

/** Builds a report, or opens the one this session already has for the same wallets, year and currency. */
async function start(wallets, year, currency) {
  $('formError').hidden = true
  const known = built.get(builtKey(wallets, year, currency))
  if (known) {
    location.hash = known
    return follow(known)
  }
  $('go').disabled = true
  try {
    const r = await fetch(`${API}/report`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ wallets, year, currency }),
    })
    const body = await r.json()
    if (!r.ok) throw new Error(body.error || `HTTP ${r.status}`)
    location.hash = body.id
    follow(body.id)
  } catch (err) {
    $('formError').textContent = err.message
    $('formError').hidden = false
    $('go').disabled = false
  }
}

$('form').addEventListener('submit', (e) => {
  e.preventDefault()
  const wallets = $('wallets').value.split(/[\s,]+/).map((w) => w.trim()).filter(Boolean)
  start(wallets, Number($('year').value), $('currency').value)
})

/** Each report followed gets a number: a reset, or a newer report, ends the older one's polling. */
let run = 0

async function follow(id) {
  const my = ++run
  $('result').hidden = true
  $('failed').hidden = true
  $('progress').hidden = false
  $('go').disabled = true
  for (;;) {
    const r = await fetch(`${API}/report/${id}`).catch(() => null)
    if (my !== run) return
    if (!r || !r.ok) return showFailed(r && r.status === 404 ? 'This report is not here (reports are kept for 7 days).' : 'Could not reach the API.')
    const s = await r.json()
    if (my !== run) return
    if (s.wallets && !$('wallets').value) $('wallets').value = s.wallets.join('\n')
    if (s.status === 'done') return loadReport(id, my)
    if (s.status === 'failed') return showFailed(`The report failed: ${s.error}`)
    const p = s.progress
    $('stage').textContent = p ? p.stage.replace(/ \d+\/\d+$/, '').replace(/^\w/, (c) => c.toUpperCase()) : 'Queued'
    $('count').textContent = p ? `${p.done} / ${p.total}` : ''
    $('meterFill').style.width = p && p.total ? `${Math.round((100 * p.done) / p.total)}%` : '4%'
    await new Promise((ok) => setTimeout(ok, 1200))
  }
}

function showFailed(msg) {
  $('progress').hidden = true
  $('failedMsg').textContent = msg
  $('failed').hidden = false
  $('go').disabled = false
}

async function loadReport(id, my) {
  const loaded = await (await fetch(`${API}/report/${id}/report.json`)).json()
  if (my !== run) return
  report = loaded
  report.id = id
  built.set(builtKey(report.wallets, report.year, report.currency), id)
  // the form shows what this report is
  $('wallets').value = report.wallets.join('\n')
  $('year').value = String(report.year)
  $('jurisdiction').value = jurOf(report.currency)
  $('currency').value = report.currency
  syncForm()
  $('progress').hidden = true
  $('go').disabled = false
  $('result').hidden = false
  draw()
}

/** Back to the page as it first loads: no report, an empty form, no #id in the address. */
function reset() {
  run++
  report = null
  for (const id of ['progress', 'result', 'failed', 'formError']) $(id).hidden = true
  closeWalletMenu()
  $('form').reset()
  $('wallets').rows = 2
  note('')
  syncForm()
  drawOrbit()
  $('go').disabled = false
  history.replaceState(null, '', location.pathname + location.search)
  window.scrollTo({ top: 0, behavior: 'smooth' })
  $('wallets').focus({ preventScroll: true })
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-reset]')) reset()
})

function txLink(chain, tx) {
  const base = report.explorers?.[chain]
  return base ? `<a class="mono" href="${esc(base + tx)}" target="_blank" rel="noopener">${esc(short(tx))}</a>` : `<span class="mono">${esc(short(tx))}</span>`
}

// ---------- aggregates ----------

const chainName = (c) => ({ solana: 'Solana', 'eip155:1': 'Ethereum', 'eip155:10': 'OP Mainnet', 'eip155:56': 'BNB Chain', 'eip155:137': 'Polygon', 'eip155:143': 'Monad', 'eip155:8453': 'Base', 'eip155:42161': 'Arbitrum', 'eip155:43114': 'Avalanche' })[c] || c

/** Sums value (currency), token amount and count per group and flow type. */
function aggregate(rows, keyOf) {
  const groups = new Map()
  for (const r of rows) {
    const k = keyOf(r)
    if (k === null) continue
    let g = groups.get(k)
    if (!g) groups.set(k, (g = { key: k, total: 0, events: 0, unpriced: 0, flows: {} }))
    const f = (g.flows[r.type] ??= { value: 0, amount: 0, n: 0 })
    f.n++
    g.events++
    f.amount += Number(r.amount) || 0
    if (r.value === null) g.unpriced++
    else {
      f.value += r.value
      if (FLOWS.some((x) => x.type === r.type)) g.total += r.value
    }
  }
  return [...groups.values()].sort((a, b) => b.total - a.total)
}

// ---------- drawing ----------

function draw() {
  const r = report
  const s = r.summary
  const cur = r.currency
  const off = r.chainReads === false
  document.querySelectorAll('.cur').forEach((el) => (el.textContent = cur))
  $('resultTitle').textContent = `Tax year ${r.year} · ${JUR[jurOf(cur)]?.name ?? 'records only'} · ${cur}`
  $('resultWallets').textContent = r.wallets.join(' · ')
  $('downloads').innerHTML = ['yieldcircle-ledger', 'koinly', 'positions']
    .map((n) => `<a href="${API}/report/${r.id}/${n}.csv" download><span aria-hidden="true">↓</span>${n}.csv</a>`).join('')
  // capped index splits are one message, not one line per kind × protocol
  const capped = (r.truncated || []).filter((t) => t.kind && t.protocol)
  const notes = (r.truncated || []).filter((t) => !(t.kind && t.protocol)).map((t) => esc(t.reason))
  if (capped.length) {
    const kinds = [...new Set(capped.map((t) => t.kind))].join(', ')
    const venues = [...new Set(capped.map((t) => t.protocol))].join(', ')
    notes.push(`History may be incomplete: the index returns at most 500 events per query, and <b>${esc(kinds)}</b> on <b>${esc(venues)}</b> reached that limit. Older events of those kinds may be missing.`)
  }
  $('warnings').innerHTML = notes.map((t) => `<div class="warn"><span aria-hidden="true">⚠</span><span>${t}</span></div>`).join('')

  // hero: the four flows
  const all = aggregate(r.rows, () => 'all')[0] || { flows: {} }
  $('hero').innerHTML = FLOWS.map(({ type, label, c }) => {
    const f = all.flows[type] || { value: 0, n: 0 }
    return `<div class="h" style="--c:${c}"><div class="k"><span class="sw"></span>${label}</div>
      <div class="v">${big(f.value)}<small>${esc(cur)}</small></div>
      <div class="s">${f.n} ${f.n === 1 ? 'event' : 'events'}</div></div>`
  }).join('')
  const liq = all.flows.liquidation
  const liqDebt = all.flows.liquidation_repay
  const priced = s.prices.coin + s.prices.onchain + s.prices.derived
  const pricedOf = priced + s.prices.none
  const stats = [
    `<b>${s.rows.toLocaleString()}</b> rows in <b>${s.transactions.toLocaleString()}</b> transactions`,
    `<b>${pricedOf ? Math.round((100 * priced) / pricedOf) : 100}%</b> priced (${s.prices.coin} CoinGecko${s.prices.onchain ? `, ${s.prices.onchain} onchain` : ''}${s.prices.derived ? `, ${s.prices.derived} derived` : ''})`,
    liq ? `<b>${liq.n}</b> ${liq.n === 1 ? 'liquidation' : 'liquidations'}: <b>${money(liq.value, cur)}</b> of collateral seized${liqDebt ? ` for <b>${money(liqDebt.value, cur)}</b> of debt` : ''}` : null,
    off ? 'fees, rent and coverage: <b>not read</b> (index-only)' : `fees <b>${money(s.feesValue, cur)}</b>`,
    off ? null : `rent locked <b>${num(s.rentLocked)} SOL</b>`,
    off ? null : `not covered <b>${s.notCovered}</b>`,
    `<b>${r.rows.filter((x) => x.flags.length).length}</b> flagged rows`,
  ].filter(Boolean)
  $('stats').innerHTML = stats.map((x) => `<span>${x}</span>`).join('')

  drawMonths()
  drawBreakdown()
  setJurisdiction(jurOf(cur))

  const missing = (r.coverage || []).flatMap((c) => c.missing.filter((m) => m.class !== 'setup'))
  $('notCoveredCard').hidden = missing.length === 0
  $('notCovered').innerHTML = missing.map((m) => `<tr>
      <td>${esc(m.blockTs.slice(0, 10))}</td><td>${esc(m.venue)}</td><td class="mono">${esc(short(m.account))}</td>
      <td>${esc(m.instructions.join(', ') || '–')}</td><td>${txLink('solana', m.sig)}</td></tr>`).join('')

  $('positions').innerHTML = r.positions.map((p) => `<tr>
      <td>${esc(p.venue)}</td><td>${esc(p.market)}</td><td>${esc(p.side)}</td><td>${esc(p.symbol)}</td>
      <td class="num">${num(p.in.amount)}<span class="sub">${money(p.in.value, cur)}</span>${p.opening ? `<span class="sub">+ ${num(p.opening.amount)} held 1 Jan</span>` : ''}</td>
      <td class="num">${num(p.out.amount)}<span class="sub">${money(p.out.value, cur)}</span></td>
      <td class="num">${p.interest === null ? dash : `${num(p.interest)} <span class="muted">${esc(p.symbol)}</span>`}</td>
      <td>${esc(p.status)}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">No positions in this year.</td></tr>'

  const types = [...new Set(r.rows.map((x) => x.type))]
  $('chips').innerHTML = ['all', ...types, 'flagged']
    .map((t) => `<button type="button" data-t="${esc(t)}" aria-pressed="${t === filter}">${esc(t.replace('_', ' '))}</button>`).join('')
  $('chips').onclick = (e) => {
    const t = e.target.closest('button')?.dataset.t
    if (t) {
      filter = t
      $('chips').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.t === t)))
      drawRows()
    }
  }
  drawRows()
  $('legend').innerHTML = Object.entries(FLAGS).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')
}

/** Months of the year, up to the last month with data or the current month. */
function monthData() {
  const r = report
  const byMonth = aggregate(r.rows, (x) => (x.time.slice(0, 4) === String(r.year) ? Number(x.time.slice(5, 7)) - 1 : null))
  const now = new Date()
  let last = now.getUTCFullYear() === r.year ? now.getUTCMonth() : 11
  for (const g of byMonth) last = Math.max(last, g.key)
  return Array.from({ length: last + 1 }, (_, m) => byMonth.find((g) => g.key === m) || { key: m, flows: {}, events: 0, total: 0 })
}

function drawMonths() {
  const cur = report.currency
  const months = monthData()
  $('monthLegend').innerHTML = FLOWS.map((f) => `<span><i class="sw" style="--c:${f.c}"></i>${f.label}</span>`).join('')

  // geometry
  const W = 1040, H = 280, L = 52, R = 8, T = 12, B = 26
  const pw = W - L - R, ph = H - T - B
  const max = Math.max(1, ...months.flatMap((m) => FLOWS.map((f) => m.flows[f.type]?.value || 0)))
  const step = niceStep(max / 4)
  const top = Math.ceil(max / step) * step
  const y = (v) => T + ph - (v / top) * ph
  const slot = pw / months.length
  const groupW = Math.min(slot * 0.72, 88)
  const gap = 2
  const barW = (groupW - gap * (FLOWS.length - 1)) / FLOWS.length

  let svg = ''
  for (let v = 0; v <= top + 1e-9; v += step)
    svg += `<line class="gridline" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 8}" y="${y(v) + 4}" text-anchor="end">${compact(v)}</text>`
  months.forEach((m, i) => {
    const x0 = L + i * slot + (slot - groupW) / 2
    FLOWS.forEach((f, j) => {
      const v = m.flows[f.type]?.value || 0
      if (v <= 0) return
      const h = Math.max(1, T + ph - y(v))
      svg += barPath(x0 + j * (barW + gap), T + ph - h, barW, h, f.c)
    })
    svg += `<text class="axis" x="${L + i * slot + slot / 2}" y="${H - 8}" text-anchor="middle">${MONTHS[m.key]}</text>`
    svg += `<rect class="hit" data-m="${i}" x="${L + i * slot}" y="${T}" width="${slot}" height="${ph}" rx="6"/>`
  })
  svg += `<line class="baseline" x1="${L}" x2="${W - R}" y1="${T + ph}" y2="${T + ph}"/>`
  $('monthChart').innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Deposited, withdrawn, borrowed and repaid per month, in ${esc(cur)}">${svg}</svg>`

  // hover: one tooltip per month listing all four flows
  const tip = $('tip')
  $('monthChart').onmousemove = (e) => {
    const hit = e.target.closest('.hit')
    $('monthChart').querySelectorAll('.hit.on').forEach((h) => h !== hit && h.classList.remove('on'))
    if (!hit) return (tip.hidden = true)
    hit.classList.add('on')
    const m = months[Number(hit.dataset.m)]
    tip.innerHTML = `<div class="t">${MONTHS[m.key]} ${report.year}</div>` +
      FLOWS.map((f) => {
        const x = m.flows[f.type]
        return `<div class="l"><span><i class="sw" style="--c:${f.c}"></i>${f.label}</span><b>${x ? money(x.value, cur) : dash}</b></div>`
      }).join('') + `<div class="l muted" style="margin-top:6px"><span>Events</span><b>${m.events}</b></div>`
    tip.hidden = false
    const pad = 14
    const tw = tip.offsetWidth, th = tip.offsetHeight
    tip.style.left = `${Math.min(e.clientX + pad, innerWidth - tw - 8)}px`
    tip.style.top = `${Math.max(8, e.clientY - th - pad)}px`
  }
  $('monthChart').onmouseleave = () => {
    tip.hidden = true
    $('monthChart').querySelectorAll('.hit.on').forEach((h) => h.classList.remove('on'))
  }

  // the table view: same numbers
  $('monthTable').innerHTML = `<table class="tbl"><thead><tr><th>Month</th>${FLOWS.map((f) => `<th class="num">${f.label}</th>`).join('')}<th class="num">Events</th></tr></thead><tbody>${months
    .map((m) => `<tr><td>${MONTHS[m.key]}</td>${FLOWS.map((f) => `<td class="num">${m.flows[f.type] ? money(m.flows[f.type].value, cur) : dash}</td>`).join('')}<td class="num">${m.events || dash}</td></tr>`)
    .join('')}</tbody></table>`

  document.querySelectorAll('[data-view]').forEach((b) => {
    b.onclick = () => {
      const table = b.dataset.view === 'table'
      $('monthTable').hidden = !table
      $('monthChart').hidden = table
      $('monthLegend').hidden = table
      document.querySelectorAll('[data-view]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)))
    }
  })
}

/** A bar with 4px rounded top corners, square at the baseline. */
function barPath(x, y, w, h, c) {
  const r = Math.min(4, w / 2, h)
  return `<path fill="${c}" d="M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z"/>`
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw || 1))
  const n = raw / p
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p
}

function drawBreakdown() {
  const r = report
  const cur = r.currency
  const keyOf = { venue: (x) => x.venue || '—', asset: (x) => (x.asset ? `${x.symbol || short(x.asset)}` : null), chain: (x) => chainName(x.chain) }[breakdownBy]
  const rows = r.rows.filter((x) => FLOWS.some((f) => f.type === x.type) || x.type === 'liquidation')
  const groups = aggregate(rows, keyOf)
  const grand = groups.reduce((s, g) => s + g.total, 0) || 1
  const showTokens = breakdownBy === 'asset'
  $('breakdownHint').textContent = showTokens
    ? 'Per asset: token amounts, and their value at the time of each event.'
    : `Value at the time of each event, in ${cur}. Share = this ${breakdownBy}'s part of all four flows.`

  const cell = (g, type) => {
    const f = g.flows[type]
    if (!f) return `<td class="num">${dash}</td>`
    return showTokens
      ? `<td class="num">${num(f.amount)}<span class="sub">${money(f.value, cur)}</span></td>`
      : `<td class="num">${money(f.value, cur)}<span class="sub">${f.n} ${f.n === 1 ? 'event' : 'events'}</span></td>`
  }
  const totals = { flows: {} }
  for (const g of groups) for (const [t, f] of Object.entries(g.flows)) {
    const x = (totals.flows[t] ??= { value: 0, amount: 0, n: 0 })
    x.value += f.value
    x.amount += f.amount
    x.n += f.n
  }
  const hasLiq = groups.some((g) => g.flows.liquidation)
  const cols = [...FLOWS, ...(hasLiq ? [{ type: 'liquidation', label: 'Liquidated' }] : [])]
  $('breakdown').innerHTML = `<table class="tbl"><thead><tr><th>${breakdownBy[0].toUpperCase() + breakdownBy.slice(1)}</th>${cols
    .map((f) => `<th class="num">${f.c ? `<span class="sw" style="--c:${f.c};margin-right:6px"></span>` : ''}${f.label}</th>`).join('')}${
    showTokens ? '' : '<th class="num">Share</th>'}</tr></thead><tbody>${groups
    .map((g) => {
      const pct = (100 * g.total) / grand
      return `<tr><td><b>${esc(g.key)}</b>${g.unpriced ? `<span class="sub">${g.unpriced} unpriced</span>` : ''}</td>${cols.map((f) => cell(g, f.type)).join('')}${
        showTokens ? '' : `<td class="num"><div class="share"><i style="width:${Math.max(2, pct * 0.8)}px"></i>${fmt(pct, 1)}%</div></td>`}</tr>`
    })
    .join('')}</tbody>${
    showTokens || groups.length < 2 ? '' : `<tfoot><tr><td>Total</td>${cols.map((f) => `<td class="num">${totals.flows[f.type] ? money(totals.flows[f.type].value, cur) : dash}</td>`).join('')}<td></td></tr></tfoot>`
  }</table>`

  $('breakdownTabs').onclick = (e) => {
    const by = e.target.closest('button')?.dataset.by
    if (!by) return
    breakdownBy = by
    $('breakdownTabs').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.by === by)))
    drawBreakdown()
  }
}

function drawRows() {
  const all = report.rows.filter((x) => filter === 'all' || (filter === 'flagged' ? x.flags.length : x.type === filter))
  const shown = all.slice(0, 500)
  $('rows').innerHTML = shown.map((x) => `<tr>
      <td class="mono">${esc(x.time.slice(0, 16).replace('T', ' '))}</td>
      <td class="type">${esc(x.type.replace('_', ' '))}</td>
      <td>${esc(x.venue)}</td>
      <td class="num">${num(x.amount)}</td>
      <td>${esc(x.symbol || short(x.asset))}</td>
      <td class="num">${x.price === null ? dash : num(x.price)}</td>
      <td class="num">${money(x.value, x.currency)}</td>
      <td class="muted">${esc(x.priceSource ?? '')}${x.granularity && x.granularity !== 'event' ? ` · ${esc(x.granularity)}` : ''}</td>
      <td>${x.flags.map((f) => `<span class="flag" title="${esc(FLAGS[f] || '')}">${esc(f)}</span>`).join('')}</td>
      <td>${txLink(x.chain, x.tx)}</td></tr>`).join('')
  $('rowsNote').textContent = all.length > shown.length ? `Showing the first ${shown.length} of ${all.length} rows; the CSV has them all.` : `${all.length} rows.`
}

// ---------- tax estimate ----------

const TAX = {
  de: { cur: 'EUR', income: 'Other taxable income (zvE)', hint: 'Zu versteuerndes Einkommen from everything else, in EUR (after Werbungskosten, Sonderausgaben, allowances). § 22 Nr. 3: staking, other lending and similar income, which counts against the same € 256 Freigrenze.' },
  us: { cur: 'USD', income: 'Other taxable income', hint: 'Federal taxable income from everything else, in USD, after the standard or itemized deduction. Federal only: no state tax.' },
}
/** A company or a fund: labels and hints by jurisdiction. */
const ENTITY_TAX = {
  corporation: {
    de: { income: 'Other taxable profit', hint: 'A GmbH or AG: the profit from everything else, in EUR (negative for a loss). Körperschaftsteuer 15 %, Soli and Gewerbesteuer at the Hebesatz of the municipality; interest paid is deducted; accrual basis.' },
    us: { income: 'Other taxable income', hint: 'A C corporation: taxable income from everything else, in USD (negative for a loss). Flat 21 % federal; interest paid is deducted; accrual basis. No state tax.' },
  },
  fund: {
    de: { hint: 'An investment fund under the InvStG: no tax at fund level on lending income that is not German-source; investors are taxed on distributions, the Vorabpauschale and unit sales. Accrual basis.' },
    us: { hint: 'A fund taxed as a partnership: no federal tax at fund level; income and interest paid pass to the partners on Schedule K-1. Accrual basis.' },
  },
}
let jurisdiction = ''
const entityOf = () => $('taxEntity').value
/** Shows the fields that apply to the jurisdiction and the taxpayer. */
function syncTaxFields() {
  const j = jurisdiction
  const ent = entityOf()
  for (const el of $('taxForm').querySelectorAll('[data-for], [data-ent]'))
    el.hidden = (el.dataset.for && el.dataset.for !== j) || (el.dataset.ent && !el.dataset.ent.split(' ').includes(ent))
  const t = ent === 'individual' ? TAX[j] : ENTITY_TAX[ent][j]
  if (t.income) $('taxIncomeLabel').textContent = `${t.income}, ${TAX[j].cur}`
  $('taxIncomeHint').textContent = t.hint
  $('consultTitle').textContent = ent === 'corporation' ? "Report for the company's tax adviser" : ent === 'fund' ? "Report for the fund's tax adviser" : 'Report for your tax consultant'
}
$('taxEntity').onchange = () => {
  // a company's other profit may be a loss
  $('taxIncome').min = entityOf() === 'corporation' ? '' : '0'
  if (jurisdiction) {
    syncTaxFields()
    estimate()
  }
}
const pct = (v) => (v === null || v === undefined ? dash : `${(v * 100).toLocaleString(undefined, { maximumFractionDigits: 1 })} %`)
const KIND = { income: 'income', interest_paid: 'interest paid', disposal: 'disposal', review: 'review' }

/** Shows the estimate for the jurisdiction the open report is priced for; '' when it is priced for neither. */
function setJurisdiction(j) {
  jurisdiction = j
  for (const b of document.querySelectorAll('.jur button')) b.setAttribute('aria-pressed', String(b.dataset.j === j))
  $('taxForm').hidden = !j
  $('taxIncomeHint').hidden = !j
  if (!j) {
    $('owed').hidden = $('consult').hidden = true
    $('taxOut').innerHTML = `<div class="warn"><span>This report is in ${esc(report.currency)}: records only. Pick a tax jurisdiction above for an estimate; the report is then built in that country's currency.</span></div>`
    return
  }
  syncTaxFields()
  estimate()
}
/** The switcher: the same wallets and year under another country's rules, which means in its currency. */
for (const seg of document.querySelectorAll('.jur'))
  seg.onclick = (e) => {
    const j = e.target.closest('button')?.dataset.j
    if (!j || !report || j === jurisdiction) return
    if (report.currency === JUR[j].cur) return setJurisdiction(j)
    start(report.wallets, report.year, JUR[j].cur)
  }
$('taxForm').addEventListener('submit', (e) => {
  e.preventDefault()
  estimate()
})

async function estimate() {
  const out = $('taxOut')
  if (!report) return
  if (!jurisdiction) return
  const ent = entityOf()
  const q = new URLSearchParams({ jurisdiction, entity: ent })
  if (ent !== 'fund') q.set('income', $('taxIncome').value || '0')
  if (ent === 'corporation') {
    if (jurisdiction === 'de') q.set('hebesatz', $('taxHebesatz').value || '400')
  } else if (ent === 'individual') {
    if (jurisdiction === 'de') {
      q.set('joint', $('taxJoint').value)
      q.set('church', $('taxChurch').value)
      q.set('other22', $('taxOther22').value || '0')
    } else q.set('status', $('taxStatus').value)
  }
  const r = await fetch(`${API}/report/${report.id}/tax?${q}`)
  const e = await r.json()
  if (!r.ok) {
    out.innerHTML = `<div class="warn">${esc(e.error || `HTTP ${r.status}`)}</div>`
    $('owed').hidden = $('consult').hidden = true
    return
  }
  $('consultLink').href = `${API}/report/${report.id}/tax-report.html?${q}`
  $('consult').hidden = false
  drawTax(e)
}

const OUTCOME = { income: 'income', cost: 'interest paid', none: 'no tax effect', open: 'open', review: 'review' }
const CERTAINTY = { law: 'statute', guidance: 'official guidance', unsettled: 'not settled', method: 'method of this report', data: 'data' }

function ruleHtml(r) {
  return `<div class="rule"><div class="rule-t">${esc(r.title)}<span class="cert ${r.certainty}">${CERTAINTY[r.certainty]}</span></div>
    <p>${esc(r.why)}</p>
    <p class="basis">${r.url ? `<a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.basis)}</a>` : esc(r.basis)}</p></div>`
}

function drawTax(e) {
  const cur = e.currency
  const rules = new Map(e.rules.map((r) => [r.id, r]))
  const ent = e.entity || 'individual'
  const free = ent === 'individual' && e.taxableIncome < e.totals.income
  const country = e.jurisdiction === 'de' ? 'Germany' : 'United States'
  const who = { individual: '', corporation: ' · company', fund: ' · fund' }[ent]

  // the header: what is owed, before anything else
  $('owed').hidden = false
  $('owed').innerHTML = `<div><div class="k">${ent === 'fund' ? 'Tax at fund level' : 'Estimated tax owed'} · ${country}${who} ${e.year}</div><div class="v">${big(e.tax)}<small>${esc(cur)}</small></div></div>
    <div class="why">${esc(e.steps.slice(0, 2).map((s) => s.text).join(' '))}<span class="more">See why, position by position ↓</span></div>`

  const incomeTile = { k: 'Lending income', v: bigMoney(e.totals.income, cur), s: ((n) => `${n} ${n === 1 ? 'item' : 'items'} counted`)(e.items.filter((i) => i.kind === 'income' && i.counted).length) }
  const tiles =
    ent === 'individual'
      ? [
          incomeTile,
          { k: 'Taxable', v: bigMoney(e.taxableIncome, cur), s: free ? 'below the € 256 Freigrenze' : 'added to your other income' },
          { k: 'Estimated tax owed', v: bigMoney(e.tax, cur), s: `effective ${pct(e.effectiveRate)} on the income`, main: true },
          { k: 'Marginal rate', v: pct(e.marginalRate), s: free ? 'once over the Freigrenze' : 'on the next unit of income' },
        ]
      : ent === 'corporation'
        ? [
            incomeTile,
            { k: 'Taxable profit', v: bigMoney(e.taxableIncome, cur), s: e.totals.deducted ? `after ${money(e.totals.deducted, cur)} interest paid` : 'nothing to deduct' },
            { k: 'Estimated tax owed', v: bigMoney(e.tax, cur), s: `effective ${pct(e.effectiveRate)} · marginal ${pct(e.marginalRate)}`, main: true },
            { k: 'Result after tax', v: bigMoney(e.result.afterTax, cur), s: 'income − interest paid − tax' },
          ]
        : [
            incomeTile,
            { k: 'Net of interest paid', v: bigMoney(e.result.net, cur), s: 'the fund\'s lending result' },
            { k: 'Tax at fund level', v: bigMoney(e.tax, cur), s: e.jurisdiction === 'de' ? 'not German-source income' : 'a partnership: passed through', main: true },
            { k: 'To the investors', v: bigMoney(e.result.afterTax, cur), s: 'taxed in their hands' },
          ]
  const lines = e.lines.map((l) => `<tr><td>${esc(l.label)}</td><td class="num">${money(l.amount, cur)}</td></tr>`).join('')
  const steps = e.steps.map((s) => `<li>${esc(s.text)}${s.rules.map((id) => rules.get(id)).filter(Boolean).map((r) => ` <span class="ref" title="${esc(r.why)}">${esc(r.basis)}</span>`).join('')}</li>`).join('')
  const positions = e.positions.map((p) => `<details class="pos">
      <summary>
        <span class="pos-n"><b>${esc(p.venue)}</b><span class="sub">${esc(p.market)} · ${esc(p.side)} ${esc(p.symbol)}</span></span>
        <span class="kind ${p.outcome}">${OUTCOME[p.outcome]}</span>
        <span class="pos-s">${esc(p.summary)}</span>
        <span class="pos-v">${p.value === null ? '' : money(p.value, cur)}</span>
      </summary>
      <div class="pos-body">
        <div><div class="lbl">The numbers</div><ul class="tax-notes">${p.facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul></div>
        <div><div class="lbl">The rules applied</div>${p.rules.map((id) => rules.get(id)).filter(Boolean).map(ruleHtml).join('')}</div>
      </div></details>`).join('')
  const singles = e.items.filter((i) => !i.ref)
  const items = singles.map((i) => `<tr class="${i.counted || i.kind === 'income' ? '' : 'dim'}">
      <td class="mono nowrap">${esc((i.date || '').slice(0, 10)) || dash}</td>
      <td><span class="kind ${i.kind}">${KIND[i.kind]}</span></td>
      <td>${esc(i.venue)}<span class="sub">${esc(i.market)}</span></td>
      <td class="num">${num(i.amount)} <span class="muted">${esc(i.symbol)}</span></td>
      <td class="num">${money(i.value, cur)}</td>
      <td>${i.counted ? '<span class="ok">counted</span>' : '<span class="muted">not counted</span>'}</td>
      <td class="muted">${esc(i.treatment)}</td></tr>`).join('')
  const other = [
    e.totals.interestPaid
      ? `Interest paid on loans: ${money(e.totals.interestPaid, cur)} (${ent === 'corporation' ? 'deducted as a business expense' : ent === 'fund' ? 'passed to the investors' : 'not deducted'}).`
      : null,
    e.totals.accruedOpen ? `${e.totals.accruedOpen} open position${e.totals.accruedOpen === 1 ? '' : 's'}: interest accrued by 31 December not computed.` : null,
    e.totals.disposals ? `Disposals (liquidations, swaps): ${money(e.totals.disposals, cur)} of proceeds; the gain needs your cost basis.` : null,
    e.totals.review ? `To review (interest unknown or implausible): ${money(e.totals.review, cur)}, not counted.` : null,
  ].filter(Boolean)
  $('taxOut').innerHTML = `
    <div class="tax-tiles">${tiles.map((x) => `<div class="tile${x.main ? ' main' : ''}"><div class="k">${x.k}</div><div class="v">${x.v}</div><div class="s">${esc(x.s)}</div></div>`).join('')}</div>
    <div class="tax-cols">
      <div>
        <h3>The tax, line by line</h3>
        <table class="tbl"><tbody>${lines}</tbody><tfoot><tr><td>Total</td><td class="num">${money(e.tax, cur)}</td></tr></tfoot></table>
        ${other.length ? `<ul class="tax-notes">${other.map((x) => `<li>${x}</li>`).join('')}</ul>` : ''}
        ${e.investors?.length ? `<h3 style="margin-top:16px">To the investors</h3>
        <table class="tbl"><tbody>${e.investors.map((l) => `<tr><td>${esc(l.label)}<span class="sub" style="font-family:inherit">${esc(l.note)}</span></td><td class="num">${money(l.amount, cur)}</td></tr>`).join('')}</tbody></table>` : ''}
      </div>
      <div>
        <h3>Why this figure</h3>
        <ol class="tax-notes steps">${steps}</ol>
      </div>
    </div>
    <h3 style="margin-top:20px">Position by position</h3>
    <p class="hint">Each position, what it comes to for tax, and the rule that decides it. Open one to see the numbers and the reasoning.</p>
    <div class="pos-list">${positions || '<p class="muted">No positions in this year.</p>'}</div>
    ${singles.length ? `<h3 style="margin-top:20px">Single events</h3>
    <div class="scroll"><table class="tbl"><thead><tr><th>Date</th><th>Kind</th><th>Venue</th><th class="num">Amount</th><th class="num">Value</th><th></th><th>Treatment</th></tr></thead><tbody>${items}</tbody></table></div>` : ''}
    <details class="assume"><summary>Assumptions and sources</summary>
      <ul class="tax-notes">${e.caveats.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
      <p class="hint">Sources: ${e.sources.map((s) => `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a>`).join(' · ')}</p></details>`
}

if (location.hash.length > 1) follow(location.hash.slice(1))
