/**
 * The terminal side of `pnpm start`: paste one or more addresses (optionally a year and a
 * currency), and the report is built through the local API and printed here. The same report
 * opens in the browser, and its CSVs are saved under out/.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'

const B = (s: string) => `\x1b[1m${s}\x1b[0m`
const DIM = (s: string) => `\x1b[2m${s}\x1b[0m`
const Y = (s: string) => `\x1b[33m${s}\x1b[0m`

const money = (v: number | null | undefined) =>
  v === null || v === undefined ? '–' : v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const amt = (s: string | null | undefined) => {
  if (!s) return '–'
  const n = Number(s)
  return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) < 1 ? 8 : 4 }) : s
}

/** A plain table: right-aligns the columns named in `right`. */
function table(head: string[], rows: string[][], right: Set<number>) {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? '').length)))
  const line = (r: string[]) => r.map((c, i) => (right.has(i) ? c.padStart(w[i]!) : c.padEnd(w[i]!))).join('  ')
  return [DIM(line(head)), ...rows.map(line)].join('\n')
}

export interface PromptOptions {
  base: string
  root: string
  year: number
  currency: string
}

export function parseInput(line: string, defaults: { year: number; currency: string }) {
  const wallets: string[] = []
  let { year, currency } = defaults
  for (const t of line.split(/[\s,]+/).filter(Boolean)) {
    if (/^20\d\d$/.test(t)) year = Number(t)
    else if (/^[a-zA-Z]{3,4}$/.test(t)) currency = t.toUpperCase()
    else wallets.push(t)
  }
  return { wallets, year, currency }
}

async function runOne(o: PromptOptions, wallets: string[], year: number, currency: string) {
  const r = await fetch(`${o.base}/report`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ wallets, year, currency }),
  })
  const body = (await r.json()) as { id?: string; error?: string }
  if (!r.ok || !body.id) {
    console.log(Y(`  ${body.error ?? `HTTP ${r.status}`}`))
    return
  }
  const id = body.id
  let last = ''
  for (;;) {
    const s = (await (await fetch(`${o.base}/report/${id}`)).json()) as any
    if (s.status === 'done') break
    if (s.status === 'failed') {
      console.log(Y(`\n  failed: ${s.error}`))
      return
    }
    const p = s.progress ? `${s.progress.stage.replace(/ \d+\/\d+$/, '')} ${s.progress.done}/${s.progress.total}` : 'queued'
    if (p !== last) process.stdout.write(`\r  ${DIM(p)}            `)
    last = p
    await new Promise((ok) => setTimeout(ok, 700))
  }
  process.stdout.write('\r' + ' '.repeat(60) + '\r')
  const rep = (await (await fetch(`${o.base}/report/${id}/report.json`)).json()) as any
  print(rep)

  const dir = join(o.root, 'out', `${wallets[0]!.slice(0, 8)}-${year}-${currency.toLowerCase()}`)
  mkdirSync(dir, { recursive: true })
  for (const n of ['yieldcircle-ledger', 'koinly', 'positions'])
    writeFileSync(join(dir, `${n}.csv`), await (await fetch(`${o.base}/report/${id}/${n}.csv`)).text())
  console.log(`\n  CSVs:    ${dir}/`)
  console.log(`  Browser: ${o.base}/#${id}\n`)
}

function print(rep: any) {
  const s = rep.summary
  const cur = rep.currency
  console.log(`\n${B(`Tax record ${rep.year} · ${cur}`)}  ${DIM(rep.wallets.join(', '))}`)
  for (const t of rep.truncated ?? []) console.log(Y(`  ⚠ ${t.reason}`))

  const totals: Record<string, number> = {}
  for (const r of rep.rows) if (r.value !== null) totals[r.type] = (totals[r.type] ?? 0) + r.value
  const kinds = Object.keys(s.byType)
  console.log(`\n${B('Summary')}`)
  console.log(
    table(
      ['type', 'rows', `value ${cur}`],
      kinds.map((k) => [k, String(s.byType[k]), money(totals[k])]),
      new Set([1, 2]),
    )
      .split('\n')
      .map((l) => `  ${l}`)
      .join('\n'),
  )
  const unpriced = rep.rows.filter((r: any) => r.asset && r.amount && r.value === null).length
  console.log(
    `  ${DIM(`${s.rows} rows, ${s.transactions} transactions · priced: ${s.prices.coin} CoinGecko, ${s.prices.onchain} onchain, ${s.prices.derived} derived, ${unpriced} without price`)}`,
  )
  if (rep.chainReads !== false)
    console.log(`  ${DIM(`fees ${money(s.feesValue)} ${cur} · rent locked ${s.rentLocked} SOL · not covered ${s.notCovered}`)}`)

  if (rep.positions.length) {
    console.log(`\n${B('Positions')}  ${DIM('supply: in = deposited, out = withdrawn · borrow: in = borrowed, out = repaid')}`)
    console.log(
      table(
        ['venue', 'market', 'side', 'asset', 'in', `in ${cur}`, 'out', `out ${cur}`, 'interest', 'status'],
        rep.positions.map((p: any) => [
          p.venue, p.market.slice(0, 32), p.side, p.symbol, amt(p.in.amount), money(p.in.value), amt(p.out.amount), money(p.out.value),
          p.interest === null ? '–' : amt(p.interest), p.status,
        ]),
        new Set([4, 5, 6, 7, 8]),
      )
        .split('\n')
        .map((l) => `  ${l}`)
        .join('\n'),
    )
  }

  console.log(`\n${B('Ledger')}`)
  const rows = rep.rows.slice(0, 200)
  console.log(
    table(
      ['time (UTC)', 'type', 'venue', 'amount', 'asset', 'price', `value ${cur}`, 'source', 'flags', 'tx'],
      rows.map((r: any) => [
        r.time.slice(0, 16).replace('T', ' '), r.type, r.venue.slice(0, 16), amt(r.amount), r.symbol || r.asset.slice(0, 6),
        r.price === null ? '–' : amt(String(r.price)), money(r.value), r.priceSource ?? '', r.flags.join(' '), `${r.tx.slice(0, 8)}…`,
      ]),
      new Set([3, 5, 6]),
    )
      .split('\n')
      .map((l) => `  ${l}`)
      .join('\n'),
  )
  if (rep.rows.length > rows.length) console.log(DIM(`  … ${rep.rows.length - rows.length} more rows in the CSV`))
}

export async function promptLoop(o: PromptOptions) {
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  console.log(`\nPaste an address (Solana or EVM; several separated by spaces). Optional: a year and a currency,`)
  console.log(`e.g. ${DIM(`<address> 2026 EUR`)}. Defaults: ${o.year} ${o.currency}. Ctrl+C to quit.`)
  for (;;) {
    const line = (await rl.question('\n> ').catch(() => null))?.trim()
    if (line === null || line === undefined) break
    if (!line) continue
    const { wallets, year, currency } = parseInput(line, o)
    if (!wallets.length) {
      console.log(Y('  no address in that line'))
      continue
    }
    try {
      await runOne(o, wallets, year, currency)
    } catch (e) {
      console.log(Y(`  ${e instanceof Error ? e.message : e}`))
    }
  }
  rl.close()
  process.exit(0)
}
