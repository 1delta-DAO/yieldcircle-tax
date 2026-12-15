/**
 * The report for a tax consultant: one self-contained HTML page, made to be printed or saved as
 * PDF. It leads with what is owed, then shows how that follows, position by position, each with
 * its numbers, its events, the rule applied and what the consultant should check. It states
 * nothing the estimate does not: every line comes from `estimateTax` and the rule book.
 */
import type { Report } from '../report.js'
import type { Row } from '../types.js'
import { positionRef, rowsOf, type PositionRuling, type TaxEstimate } from './estimate.js'
import { CERTAINTY_LABEL, type TaxRule } from './rules.js'

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const money = (v: number | null | undefined, cur: string) =>
  v === null || v === undefined ? '–' : `${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`
const num = (s: string | null) => {
  if (s === null || s === '') return '–'
  const n = Number(s)
  return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) < 1 ? 8 : 6 }) : s
}
const pct = (v: number | null) => (v === null ? '–' : `${(v * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })} %`)
const day = (t: string | null) => (t ? t.slice(0, 10) : '–')

const OUTCOME: Record<PositionRuling['outcome'], string> = {
  income: 'Income',
  cost: 'Interest paid',
  none: 'No tax effect',
  open: 'Open',
  review: 'To review',
}
const COUNTRY = { de: 'Germany', us: 'United States (federal)' }
const WHO: Record<TaxEstimate['entity'], { de: string; us: string }> = {
  individual: { de: '', us: '' },
  corporation: { de: 'company (Kapitalgesellschaft)', us: 'C corporation' },
  fund: { de: 'investment fund (InvStG)', us: 'fund (partnership)' },
}

const CSS = `
*{box-sizing:border-box}
body{margin:0;background:#fff;color:#14171a;font:13px/1.5 "IBM Plex Sans",system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
.page{max-width:920px;margin:0 auto;padding:32px 28px 48px}
h1{font-size:22px;margin:0;letter-spacing:-.01em}
h2{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:#0b6f8c;margin:32px 0 10px;padding-bottom:6px;border-bottom:2px solid #0b8fb5}
h3{font-size:15px;margin:0}
p{margin:6px 0}
a{color:#0b6f8c}
.mono{font-family:"IBM Plex Mono",ui-monospace,Menlo,Consolas,monospace;font-size:11.5px}
.muted{color:#5d6670}
.brand{display:flex;justify-content:space-between;align-items:baseline;gap:16px;font-size:11px;letter-spacing:.14em;text-transform:uppercase;font-weight:600;color:#0b6f8c;margin-bottom:14px}
.brand span:last-child{color:#5d6670;letter-spacing:.04em;text-transform:none;font-weight:400}
.meta{color:#5d6670;margin-top:4px}
.owed{display:grid;grid-template-columns:1.3fr 1fr 1fr 1fr;gap:0;border:1px solid #c9d3da;border-radius:10px;margin-top:18px;overflow:hidden}
.owed>div{padding:14px 16px;border-left:1px solid #c9d3da}
.owed>div:first-child{border-left:0;background:#e9f7fa}
.owed .k{font-size:10.5px;letter-spacing:.07em;text-transform:uppercase;font-weight:600;color:#5d6670}
.owed .v{font-family:"IBM Plex Mono",ui-monospace,Menlo,monospace;font-size:17px;font-weight:500;margin-top:4px;white-space:nowrap}
.owed>div:first-child .v{font-size:24px;color:#075a73}
.owed .s{font-size:11.5px;color:#5d6670;margin-top:2px}
.note{border-left:3px solid #c9d3da;padding:2px 0 2px 12px;color:#3c444c;margin:10px 0}
ol.steps{margin:0;padding-left:20px}
ol.steps li{margin:6px 0}
table{width:100%;border-collapse:collapse;font-size:12px;margin:8px 0}
th{text-align:left;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:#5d6670;border-bottom:1px solid #c9d3da;padding:5px 8px 5px 0;white-space:nowrap}
td{border-bottom:1px solid #e6ebef;padding:5px 8px 5px 0;vertical-align:top}
.r{text-align:right;font-family:"IBM Plex Mono",ui-monospace,Menlo,monospace;font-size:11.5px;white-space:nowrap}
th.r{font-family:inherit;font-size:10.5px}
tfoot td{font-weight:600;border-top:1px solid #14171a;border-bottom:0}
.pos{border:1px solid #c9d3da;border-radius:10px;padding:16px 18px;margin:14px 0;break-inside:avoid}
.pos-head{display:flex;justify-content:space-between;gap:12px;align-items:baseline;flex-wrap:wrap}
.pill{display:inline-block;font-size:10px;letter-spacing:.06em;text-transform:uppercase;font-weight:600;border:1px solid #9aa7b1;border-radius:999px;padding:1px 8px;color:#3c444c;white-space:nowrap}
.pill.income{border-color:#1d8a55;color:#156b41}.pill.review{border-color:#b77a12;color:#8a5a08}.pill.cost{border-color:#0b8fb5;color:#0b6f8c}
.sum{font-weight:600;margin:8px 0 4px}
ul{margin:4px 0;padding-left:18px}
li{margin:2px 0}
.rule{margin:10px 0 0;padding:10px 12px;background:#f5f8fa;border-radius:8px;break-inside:avoid}
.rule .t{font-weight:600}
.rule .b{color:#5d6670;font-size:11.5px}
.rule .c{margin-top:4px}
.rule .c b{font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:#0b6f8c;margin-right:6px}
.foot{margin-top:36px;padding-top:12px;border-top:1px solid #c9d3da;color:#5d6670;font-size:11.5px}
.print{float:right;font:inherit;font-size:12px;border:1px solid #0b8fb5;background:#0b8fb5;color:#fff;border-radius:999px;padding:6px 16px;cursor:pointer}
@media print{.print{display:none}.page{padding:0;max-width:none}body{font-size:11.5px}@page{margin:16mm 14mm}}
`

function ruleBlock(r: TaxRule): string {
  const basis = r.url ? `<a href="${esc(r.url)}">${esc(r.basis)}</a>` : esc(r.basis)
  return `<div class="rule"><div class="t">${esc(r.title)}</div><div class="b">${basis} · ${esc(CERTAINTY_LABEL[r.certainty])}</div>
    <div>${esc(r.why)}</div><div class="c"><b>For the consultant</b>${esc(r.consultant)}</div></div>`
}

function eventsTable(rows: Row[], cur: string, explorers: Record<string, string>): string {
  if (!rows.length) return ''
  const tx = (r: Row) => {
    const base = explorers[r.chain]
    return base ? `<a href="${esc(base + r.tx)}">${esc(r.tx)}</a>` : esc(r.tx)
  }
  return `<table><thead><tr><th>Time (UTC)</th><th>Event</th><th class="r">Amount</th><th class="r">Price</th><th class="r">Value</th><th>Transaction</th></tr></thead><tbody>${rows
    .map(
      (r) => `<tr><td class="mono">${esc(r.time.slice(0, 16).replace('T', ' '))}</td><td>${esc(r.type.replace('_', ' '))}${r.flags.length ? ` <span class="muted">(${esc(r.flags.join(', '))})</span>` : ''}</td>
      <td class="r">${num(r.amount)} ${esc(r.symbol)}</td><td class="r">${r.price === null ? '–' : num(String(r.price))}</td><td class="r">${money(r.value, cur)}</td>
      <td class="mono" style="word-break:break-all">${tx(r)}</td></tr>`,
    )
    .join('')}</tbody></table>`
}

export function consultantReport(report: Report & { explorers?: Record<string, string> }, e: TaxEstimate): string {
  const cur = e.currency
  const rules = new Map(e.rules.map((r) => [r.id, r]))
  const explorers = report.explorers ?? {}
  const byRef = new Map(report.positions.map((p) => [positionRef(p), p]))
  const pr = e.profile
  const entity = e.entity ?? 'individual'
  const who = WHO[entity][e.jurisdiction]
  const title = `${COUNTRY[e.jurisdiction]}${who ? `, ${who}` : ''}`
  const assumed =
    entity === 'corporation'
      ? [
          `Other taxable profit of the year: ${money(pr.otherIncome, cur)}`,
          ...(e.jurisdiction === 'de' ? [`Gewerbesteuer Hebesatz: ${pr.hebesatz ?? 400} %`] : []),
        ]
      : entity === 'fund'
        ? [e.jurisdiction === 'de' ? 'An Investmentfonds under the InvStG, with no German-source income' : 'A partnership for US tax, not publicly traded']
        : e.jurisdiction === 'de'
      ? [
          `Other taxable income (zvE): ${money(pr.otherIncome, cur)}`,
          `Assessment: ${pr.joint ? 'joint (Zusammenveranlagung)' : 'single'}`,
          `Church tax: ${pr.churchRate ? `${Math.round(pr.churchRate * 100)} %` : 'none'}`,
          `Other § 22 Nr. 3 income in the year: ${money(pr.other22 ?? 0, cur)}`,
        ]
      : [`Other taxable income: ${money(pr.otherIncome, cur)}`, `Filing status: ${pr.filingStatus === 'mfj' ? 'married filing jointly' : 'single'}`]

  // what the consultant has to settle: unsettled rules in use, records that need a check, and what the report lacks
  const open: string[] = []
  for (const r of e.rules) if (r.certainty === 'unsettled' || r.certainty === 'method') open.push(`<b>${esc(r.title)}.</b> ${esc(r.consultant)}`)
  const review = e.positions.filter((p) => p.outcome === 'review')
  if (review.length) open.push(`<b>${review.length} position${review.length === 1 ? '' : 's'} to review</b> (${esc(review.map((p) => `${p.venue} ${p.symbol}`).join(', '))}): not counted; see each below.`)
  if (e.totals.disposals) open.push(`<b>Disposals with proceeds of ${money(e.totals.disposals, cur)}.</b> The gain or loss needs acquisition dates and cost, which this report does not have.`)
  if (e.totals.interestPaid)
    open.push(
      entity === 'corporation'
        ? `<b>Interest paid of ${money(e.totals.interestPaid, cur)}.</b> Deducted as a business expense (${money(e.totals.deducted, cur)} with a price); check the interest limitation rules against all of the company's debt.`
        : entity === 'fund'
          ? `<b>Interest paid of ${money(e.totals.interestPaid, cur)}.</b> ${e.jurisdiction === 'us' ? 'Allocated to the partners: investment interest or trade expense depends on whether the fund is an investor or a trader.' : 'Lowers the fund\'s result; check the borrowing against the fund\'s leverage limits.'}`
          : `<b>Interest paid of ${money(e.totals.interestPaid, cur)}.</b> Not deducted: depends on what the borrowed funds were used for.`,
    )
  if (e.totals.accruedOpen)
    open.push(
      `<b>${e.totals.accruedOpen} position${e.totals.accruedOpen === 1 ? '' : 's'} open at the year's end.</b> Interest accrued by 31 December is not in the figures: book it from the protocols' year-end balances.`,
    )
  if (e.totals.unpriced) open.push(`<b>${e.totals.unpriced} income item(s) without a price.</b> Not counted; need a value from another source.`)
  const data = report.truncated.map((t) => esc(t.reason))

  const singles = e.items.filter((i) => !i.ref)
  const owedNote =
    entity === 'fund'
      ? 'the fund pays none: the income passes to its investors'
      : e.tax > 0
        ? `additional ${entity === 'corporation' ? 'corporate' : 'income'} tax caused by this lending income`
        : e.tax < 0
          ? 'tax saved: the interest paid exceeds the income'
          : e.totals.income > 0
            ? 'the lending income is not taxed (see the calculation)'
            : 'no lending income counted'
  const forWhom =
    entity === 'corporation' ? "For the company's tax adviser" : entity === 'fund' ? "For the fund's tax adviser and administrator" : "For the holder's tax consultant"
  const intro =
    entity === 'corporation'
      ? 'An estimate of the corporate tax the lending result of these wallets adds to the other profit stated below, on the accrual basis, with interest paid deducted.'
      : entity === 'fund'
        ? 'An estimate of the tax on the lending result of these wallets at fund level, on the accrual basis, and of what passes to the investors.'
        : 'An estimate of the income tax the lending income of these wallets adds, on top of the other income stated below.'
  const investorTable = e.investors?.length
    ? `<h2>What passes to the investors</h2>
<table><thead><tr><th>Item</th><th class="r">Amount</th><th>Treatment</th></tr></thead><tbody>${e.investors
        .map((l) => `<tr><td>${esc(l.label)}</td><td class="r">${money(l.amount, cur)}</td><td>${esc(l.note)}</td></tr>`)
        .join('')}</tbody></table>`
    : ''

  const positions = e.positions
    .map((p) => {
      const src = byRef.get(p.ref)
      const mine = src?.side === 'borrow' ? ['borrow', 'repay', 'liquidation_repay'] : ['deposit', 'withdraw', 'liquidation']
      const own = src ? rowsOf(src, report.rows).filter((r) => r.chain === src.chain && mine.includes(r.type)) : []
      return `<div class="pos">
      <div class="pos-head"><h3>${esc(p.venue)} · ${esc(p.market)} · ${esc(p.side)} ${esc(p.symbol)}</h3><span class="pill ${p.outcome}">${OUTCOME[p.outcome]}</span></div>
      <div class="muted mono">${esc(p.wallet)} · ${esc(p.chain)} · ${esc(p.status)}${src?.position ? ` · account ${esc(src.position)}` : ''}</div>
      <p class="sum">${esc(p.summary)}${p.date ? ` <span class="muted" style="font-weight:400">(${day(p.date)})</span>` : ''}</p>
      <ul>${p.facts.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
      ${eventsTable(own, cur, explorers)}
      ${p.rules.map((id) => rules.get(id)).filter((r): r is TaxRule => !!r).map(ruleBlock).join('')}
    </div>`
    })
    .join('')

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Lending tax report ${e.year} · ${esc(title)}</title><style>${CSS}</style></head>
<body><div class="page">
<button class="print" onclick="print()">Print or save as PDF</button>
<div class="brand"><span>YieldCircle · Tax Records</span><span>Generated ${esc(report.generatedAt.slice(0, 10))}</span></div>
<h1>DeFi lending: tax report ${e.year}, ${esc(title)}</h1>
<div class="meta">${forWhom}. Wallet${report.wallets.length === 1 ? '' : 's'}: <span class="mono">${report.wallets.map(esc).join(', ')}</span></div>

<div class="owed">
  <div><div class="k">${entity === 'fund' ? 'Tax at fund level' : 'Estimated tax owed'}</div><div class="v">${money(e.tax, cur)}</div><div class="s">${owedNote}</div></div>
  <div><div class="k">Lending income</div><div class="v">${money(e.totals.income, cur)}</div><div class="s">counted in ${e.year}</div></div>
  ${
    entity === 'individual'
      ? `<div><div class="k">Taxable</div><div class="v">${money(e.taxableIncome, cur)}</div><div class="s">after any exemption limit</div></div>`
      : `<div><div class="k">Net of interest paid</div><div class="v">${money(e.result?.net ?? null, cur)}</div><div class="s">${entity === 'fund' ? 'the lending result' : `${money(e.taxableIncome, cur)} taxable`}</div></div>`
  }
  ${
    entity === 'fund'
      ? `<div><div class="k">After fund tax</div><div class="v">${money(e.result?.afterTax ?? null, cur)}</div><div class="s">passed to the investors</div></div>`
      : `<div><div class="k">Marginal rate</div><div class="v">${pct(e.marginalRate)}</div><div class="s">on the next unit of income</div></div>`
  }
</div>
<p class="note">${intro} It is not a tax return and not tax advice. It covers lending positions in the markets YieldCircle indexes, not everything the wallets did.</p>

<h2>How the figure comes about</h2>
<ol class="steps">${e.steps.map((s) => `<li>${esc(s.text)}</li>`).join('')}</ol>
<table style="max-width:460px"><tbody>${e.lines.map((l) => `<tr><td>${esc(l.label)}</td><td class="r">${money(l.amount, cur)}</td></tr>`).join('')}</tbody>
<tfoot><tr><td>Estimated tax owed</td><td class="r">${money(e.tax, cur)}</td></tr></tfoot></table>
<p class="muted">Stated by ${entity === 'individual' ? 'the holder' : 'the client'}, not checked: ${assumed.map(esc).join(' · ')}.</p>

${investorTable}

<h2>For the consultant to settle</h2>
${open.length ? `<ul>${open.map((o) => `<li>${o}</li>`).join('')}</ul>` : '<p>Nothing open.</p>'}
${data.length ? `<p class="muted"><b>Limits of the records:</b></p><ul class="muted">${data.map((d) => `<li>${d}</li>`).join('')}</ul>` : ''}

<h2>Positions</h2>
<table><thead><tr><th>Position</th><th>Outcome</th><th class="r">Interest</th><th class="r">Value</th><th>Counted</th><th>Rule</th></tr></thead><tbody>${e.positions
    .map(
      (p) => `<tr><td>${esc(p.venue)} · ${esc(p.market)}<br><span class="muted">${esc(p.side)} ${esc(p.symbol)}, ${esc(p.status)}</span></td><td>${OUTCOME[p.outcome]}</td>
      <td class="r">${p.amount === null ? '–' : `${num(p.amount)} ${esc(p.symbol)}`}</td><td class="r">${money(p.value, cur)}</td><td>${p.counted ? 'yes' : 'no'}</td><td>${esc(rules.get(p.rules[0] ?? '')?.basis ?? '')}</td></tr>`,
    )
    .join('')}</tbody></table>
${positions || '<p>No positions in this year.</p>'}

${
  singles.length
    ? `<h2>Single events</h2><table><thead><tr><th>Date</th><th>Venue</th><th class="r">Amount</th><th class="r">Value</th><th>Counted</th><th>Treatment</th></tr></thead><tbody>${singles
        .map(
          (i) => `<tr><td class="mono">${day(i.date)}</td><td>${esc(i.venue)}<br><span class="muted">${esc(i.market)}</span></td><td class="r">${num(i.amount)} ${esc(i.symbol)}</td>
          <td class="r">${money(i.value, cur)}</td><td>${i.counted ? 'yes' : 'no'}</td><td>${esc(i.treatment)}<br><span class="muted">${esc(rules.get(i.rules[0] ?? '')?.consultant ?? '')}</span></td></tr>`,
        )
        .join('')}</tbody></table>`
    : ''
}

<h2>Assumptions and sources</h2>
<ul>${e.caveats.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
<p>${e.sources.map((s) => `<a href="${esc(s.url)}">${esc(s.title)}</a>`).join(' · ')}</p>
<p class="muted">Prices: CoinGecko, at the time of each event. The full ledger (every event, priced) is in yieldcircle-ledger.csv.</p>

<div class="foot">YieldCircle Tax Records. This report records what happened on chain and applies the rules named above to it. It is not tax advice; the consultant applies the law to the holder's full situation.</div>
</div></body></html>`
}
