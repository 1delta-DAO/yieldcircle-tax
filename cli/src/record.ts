#!/usr/bin/env tsx
/**
 * pnpm record <case> <wallet> [<wallet> …] --year 2026 --currency EUR
 *
 * Runs a live report and keeps every answer it got (index pages, transactions, signatures, price
 * series) in fixtures/<case>/calls.json, with the CSVs it produced as the golden files. The golden
 * test (core/test/golden.test.ts) replays it offline and must give byte-identical CSVs.
 *
 * Only record our own wallets, or wallets whose owners agreed: the fixture holds the addresses.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildReport, koinlyCsv, ledgerCsv, positionsCsv, recording, type CallLog } from '@yieldcircle-tax/core'
import { makeFetchers } from '@yieldcircle-tax/service'
import { diskCache, loadEnv } from './env.js'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

async function main() {
  const argv = process.argv.slice(2).filter((a) => a !== '--')
  const name = argv.shift()
  const wallets: string[] = []
  let year = 2026
  let currency = 'USD'
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--year') year = Number(argv[++i])
    else if (argv[i] === '--currency') currency = String(argv[++i]).toUpperCase()
    else wallets.push(argv[i]!)
  }
  if (!name || !/^[a-z0-9-]+$/.test(name) || !wallets.length)
    throw new Error('usage: pnpm record <case-name> <wallet> [...] --year 2026 --currency EUR')

  const env = loadEnv(root)
  const cache = diskCache(join(root, '.cache'))
  const log: CallLog = {}
  const now = new Date()
  const f = recording(makeFetchers(env, { kv: cache, blobs: cache }), log)
  const report = await buildReport(wallets, year, currency, f, {
    now,
    onProgress: (s, d, t) => process.stderr.write(`\r${s}: ${d}/${t}   `),
  })
  const dir = join(root, 'fixtures', name)
  mkdirSync(join(dir, 'golden'), { recursive: true })
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ wallets, year, currency, now: now.toISOString() }, null, 2) + '\n')
  writeFileSync(join(dir, 'calls.json'), JSON.stringify(log))
  writeFileSync(join(dir, 'golden', 'yieldcircle-ledger.csv'), ledgerCsv(report))
  writeFileSync(join(dir, 'golden', 'koinly.csv'), koinlyCsv(report))
  writeFileSync(join(dir, 'golden', 'positions.csv'), positionsCsv(report))
  console.error(`\nrecorded ${Object.keys(log).length} calls, ${report.rows.length} rows → fixtures/${name}`)
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
})
