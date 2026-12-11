/**
 * Golden files (plan § M5): each fixtures/<case>/ is a report recorded from mainnet with
 * `pnpm record`. Replayed offline, it must give byte-identical CSVs; a changed golden file is a
 * deliberate change, checked in with the code that changed it.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { koinlyCsv } from '../src/export/koinly.js'
import { ledgerCsv } from '../src/export/ledger.js'
import { positionsCsv } from '../src/export/positions.js'
import { buildReport } from '../src/report.js'
import { replaying } from '../src/replay.js'

const FIXTURES = join(__dirname, '../../fixtures')
const cases = existsSync(FIXTURES)
  ? readdirSync(FIXTURES).filter((d) => existsSync(join(FIXTURES, d, 'calls.json')))
  : []

describe.skipIf(cases.length === 0)('golden reports', () => {
  for (const name of cases)
    it(name, async () => {
      const dir = join(FIXTURES, name)
      const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
      const log = JSON.parse(readFileSync(join(dir, 'calls.json'), 'utf8'))
      const report = await buildReport(meta.wallets, meta.year, meta.currency, replaying(log), { now: new Date(meta.now) })
      for (const [file, fn] of [['yieldcircle-ledger.csv', ledgerCsv], ['koinly.csv', koinlyCsv], ['positions.csv', positionsCsv]] as const)
        expect(fn(report), file).toBe(readFileSync(join(dir, 'golden', file), 'utf8'))
    })
})
