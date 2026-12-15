/**
 * Where a report's time goes: runs one report with nothing cached and prints, per stage, the wall
 * time, and per fetcher the calls, the errors, the total and the slowest call.
 *
 *   pnpm bench <wallet> [--year 2026] [--currency EUR] [--chain | --no-chain] [--concurrency 6]
 */
import { join } from 'node:path'
import { buildReport, type Fetchers } from '@yieldcircle-tax/core'
import { chainReadsFrom, makeFetchers } from '@yieldcircle-tax/service'
import { loadEnv } from './env.js'

const args = process.argv.slice(2)
const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const wallet = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1]?.startsWith('--') !== true) ?? args[0]
if (!wallet) throw new Error('usage: pnpm bench <wallet> [--year 2026] [--currency EUR] [--chain|--no-chain] [--concurrency 6]')
const env = loadEnv(join(import.meta.dirname, '../..'))
const chainReads = args.includes('--chain') ? true : args.includes('--no-chain') ? false : chainReadsFrom(env)

const stats = new Map<string, { n: number; err: number; ms: number; max: number }>()
const raw = makeFetchers(env) // no cache: a cold report
const f = Object.fromEntries(
  Object.entries(raw).map(([name, fn]) => [
    name,
    async (...a: unknown[]) => {
      const s = stats.get(name) ?? { n: 0, err: 0, ms: 0, max: 0 }
      stats.set(name, s)
      const t = performance.now()
      try {
        return await (fn as (...a: unknown[]) => Promise<unknown>)(...a)
      } catch (e) {
        s.err++
        throw e
      } finally {
        const d = performance.now() - t
        s.n++
        s.ms += d
        s.max = Math.max(s.max, d)
      }
    },
  ]),
) as unknown as Fetchers

const t0 = performance.now()
const stages: { name: string; start: number; end: number; total: number }[] = []
const report = await buildReport([wallet], Number(flag('--year') ?? 2026), (flag('--currency') ?? 'EUR').toLowerCase(), f, {
  chainReads,
  concurrency: Number(flag('--concurrency')) || undefined,
  onProgress: (stage, done, total) => {
    const name = stage.split(' ')[0]!
    const now = performance.now() - t0
    const last = stages.at(-1)
    if (last?.name === name) Object.assign(last, { end: now, total })
    else stages.push({ name, start: now, end: now, total })
  },
})
const wall = performance.now() - t0

const sec = (ms: number) => `${(ms / 1000).toFixed(1)} s`
console.log(`\n${wallet}  chain reads ${chainReads ? 'on' : 'off'}  rows ${report.rows.length}  positions ${report.positions.length}  total ${sec(wall)}\n`)
console.log('stage          wall      items')
for (const [i, s] of stages.entries()) console.log(`${s.name.padEnd(14)} ${sec((stages[i + 1]?.start ?? wall) - s.start).padEnd(9)} ${s.total}`)
console.log('\nfetcher           calls  errors  total     mean      slowest')
for (const [name, s] of [...stats].sort((a, b) => b[1].ms - a[1].ms))
  console.log(`${name.padEnd(17)} ${String(s.n).padEnd(6)} ${String(s.err).padEnd(7)} ${sec(s.ms).padEnd(9)} ${`${Math.round(s.ms / s.n)} ms`.padEnd(9)} ${sec(s.max)}`)
if (report.truncated.length) console.log('\nnotes:\n' + report.truncated.map((t) => `  ${t.reason}`).join('\n'))
