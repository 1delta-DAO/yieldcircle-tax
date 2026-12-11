#!/usr/bin/env tsx
/**
 * pnpm report <wallet> [<wallet> …] --year 2026 --currency EUR [--out out/] [--no-coverage]
 *
 * Runs the whole report locally from live data and writes yieldcircle-ledger.csv, koinly.csv,
 * positions.csv and report.json (summary, coverage, truncation).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildReport, familyOf, koinlyCsv, ledgerCsv, positionsCsv } from '@yieldcircle-tax/core'
import { chainReadsFrom, makeFetchers } from '@yieldcircle-tax/service'
import { diskCache, loadEnv } from './env.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

function parseArgs(argv: string[]) {
  const wallets: string[] = []
  const o = { year: new Date().getUTCFullYear(), currency: 'USD', out: '', coverage: true, chain: undefined as boolean | undefined }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!
    if (a === '--year') o.year = Number(argv[++i])
    else if (a === '--currency') o.currency = String(argv[++i]).toUpperCase()
    else if (a === '--out') o.out = String(argv[++i])
    else if (a === '--no-coverage') o.coverage = false
    else if (a === '--chain') o.chain = true
    else if (a === '--no-chain') o.chain = false
    else if (a === '--') continue
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`)
    else wallets.push(a)
  }
  if (!wallets.length) throw new Error('usage: pnpm report <wallet> [...] --year 2026 --currency EUR [--out dir] [--no-coverage] [--chain|--no-chain]')
  for (const w of wallets) familyOf(w)
  if (!Number.isInteger(o.year) || o.year < 2020) throw new Error(`bad --year ${o.year}`)
  return { wallets, ...o }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const env = loadEnv(root)
  const cache = diskCache(join(root, '.cache'))
  const f = makeFetchers(env, { kv: cache, blobs: cache })
  if (!env.COINGECKO_API_KEY) console.error('note: no COINGECKO_API_KEY, using the public API (slow, rate-limited)')

  let lastStage = ''
  const report = await buildReport(args.wallets, args.year, args.currency, f, {
    coverage: args.coverage,
    chainReads: args.chain ?? chainReadsFrom(env),
    onProgress: (stage, done, total) => {
      if (stage !== lastStage || done === total || done % 25 === 0) process.stderr.write(`\r${stage}: ${done}/${total}   `)
      if (stage !== lastStage) lastStage = stage
      if (done === total) process.stderr.write('\n')
    },
  })

  const out = resolve(args.out || join(root, 'out', `${args.year}-${args.currency.toLowerCase()}`))
  mkdirSync(out, { recursive: true })
  writeFileSync(join(out, 'yieldcircle-ledger.csv'), ledgerCsv(report))
  writeFileSync(join(out, 'koinly.csv'), koinlyCsv(report))
  writeFileSync(join(out, 'positions.csv'), positionsCsv(report))
  const { rows: _rows, ...meta } = report
  writeFileSync(join(out, 'report.json'), JSON.stringify(meta, null, 2))

  const s = report.summary
  console.log(`\n${s.rows} rows from ${s.transactions} transactions → ${out}`)
  console.log(`by type: ${Object.entries(s.byType).map(([k, v]) => `${k} ${v}`).join(', ')}`)
  console.log(`fees: ${s.feesValue.toFixed(2)} ${report.currency}${s.feesUnpriced ? ` (+${s.feesUnpriced} unpriced)` : ''}; rent locked: ${s.rentLocked} SOL`)
  console.log(`prices: coin ${s.prices.coin}, onchain ${s.prices.onchain}, derived ${s.prices.derived}, none ${s.prices.none}`)
  if (Object.keys(s.flagged).length) console.log(`flags: ${Object.entries(s.flagged).map(([k, v]) => `${k} ${v}`).join(', ')}`)
  if (s.notCovered) console.log(`NOT COVERED: ${s.notCovered} transactions (see the not_covered rows)`)
  for (const t of report.truncated) console.log(`TRUNCATED: ${t.reason}`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
