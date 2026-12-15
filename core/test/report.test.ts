import { summarizePositions } from '../src/report.js'
import { describe, expect, it } from 'vitest'
import { koinlyCsv } from '../src/export/koinly.js'
import { ledgerCsv } from '../src/export/ledger.js'
import { positionsCsv } from '../src/export/positions.js'
import { csvField } from '../src/export/csv.js'
import { buildReport } from '../src/report.js'
import type { Fetchers, IndexEvent } from '../src/types.js'
import { WSOL } from '../src/util.js'
import { W, ev } from './helpers.js'

const H = 3600
const ts = (iso: string) => Date.parse(iso) / 1000
const key = (pubkey: string, signer = false) => ({ pubkey, signer, writable: true })

/** A wallet that loops: open (borrow USDC → swap → deposit SOL), then close it, plus one setup tx. */
function fakeWorld(): Fetchers {
  const t1 = '2026-03-01T12:00:00.000Z'
  const t2 = '2026-06-01T12:00:00.000Z'
  const events: IndexEvent[] = [
    ev({ txHash: 'open', blockTs: t1, logIndex: 1, kind: 'borrow', side: 'borrow', asset: 'USDC', amountRaw: '150000000', amountUsd: 150, marketUid: 'm:usdc' }),
    ev({ txHash: 'open', blockTs: t1, logIndex: 2, kind: 'deposit', asset: WSOL, symbol: 'SOL', decimals: 9, amountRaw: '1000000000', amountUsd: 150, marketUid: 'm:sol' }),
    ev({ txHash: 'close', blockTs: t2, logIndex: 1, kind: 'withdraw', asset: WSOL, symbol: 'SOL', decimals: 9, amountRaw: '1010000000', amountUsd: 202, marketUid: 'm:sol' }),
    ev({ txHash: 'close', blockTs: t2, logIndex: 2, kind: 'repay', side: 'borrow', asset: 'USDC', amountRaw: '151000000', amountUsd: 151, marketUid: 'm:usdc' }),
    ev({ txHash: 'close', blockTs: t2, logIndex: 3, kind: 'redeemed', asset: 'USDC', amountRaw: '1', amountUsd: 0, marketUid: 'm:usdc' }),
  ]
  const tx = (hash: string, blockTime: number, extra: { pre?: number; post?: number; tokens?: [string, string, string][] } = {}) => ({
    blockTime,
    transaction: { signatures: [hash], message: { accountKeys: [key(W, true), key('usdcAta')], instructions: [] } },
    meta: {
      err: null,
      fee: 10000,
      preBalances: [extra.pre ?? 1e9, 2039280],
      postBalances: [extra.post ?? 1e9 - 10000, 2039280],
      preTokenBalances: extra.tokens ? [{ accountIndex: 1, mint: 'USDC', owner: W, uiTokenAmount: { amount: extra.tokens[0]![1], decimals: 6 } }] : [],
      postTokenBalances: extra.tokens ? [{ accountIndex: 1, mint: 'USDC', owner: W, uiTokenAmount: { amount: extra.tokens[0]![2], decimals: 6 } }] : [],
      logMessages: [],
    },
  })
  const raws: Record<string, unknown> = {
    open: tx('open', ts(t1)),
    // the close leaves 49 USDC of change in the wallet after repaying (redeemed 1 unit is index noise)
    close: tx('close', ts(t2), { tokens: [['USDC', '0', '49000001']] }),
    setup: {
      ...tx('setup', ts('2026-02-01T00:00:00Z'), { post: 1e9 - 10000 - 3_000_000 }),
      transaction: {
        signatures: ['setup'],
        message: { accountKeys: [key(W, true), key('usdcAta'), key('obligation')], instructions: [] },
      },
      meta: {
        err: null,
        fee: 10000,
        preBalances: [1e9, 2039280, 0],
        postBalances: [1e9 - 10000 - 3_000_000, 2039280, 3_000_000],
        preTokenBalances: [],
        postTokenBalances: [],
        innerInstructions: [{ index: 0, instructions: [{ program: 'system', parsed: { type: 'createAccount', info: { source: W, newAccount: 'obligation', lamports: 3_000_000 } } }] }],
        logMessages: ['Program log: Instruction: InitObligation'],
      },
    },
    econ: { meta: { logMessages: ['Program log: Instruction: RepayObligationLiquidity'] } },
  }
  const series = (p: number, from: number) => Array.from({ length: 24 * 90 }, (_, i) => [from + i * H, p] as [number, number])
  return {
    events: async (_w, _f, q) => events.filter((e) => !q.since || e.blockTs > q.since).slice(0, q.limit),
    openPositions: async () => [],
    tx: async (_c, h) => raws[h] ?? null,
    positionAccounts: async () => [{ venue: 'kamino', account: 'obligation' }],
    signatures: async () => [
      { sig: 'open', blockTime: ts(t1), ok: true },
      { sig: 'setup', blockTime: ts('2026-02-01T00:00:00Z'), ok: true },
      { sig: 'econ', blockTime: ts('2026-02-02T00:00:00Z'), ok: true },
    ],
    coinId: async (_c, a) => ({ USDC: 'usd-coin' })[a] ?? null,
    coinSeries: async (id, cur, from) =>
      series(({ 'usd-coin:usd': 1, solana: 150 } as Record<string, number>)[`${id}:${cur}`] ?? ({ solana: 150 } as Record<string, number>)[id] ?? 1, from),
    topPool: async () => null,
    poolSeries: async () => [],
    tokenMeta: async () => null,
  }
}

describe('buildReport', async () => {
  const report = await buildReport([W], 2026, 'usd', fakeWorld(), { now: new Date('2026-12-11T00:00:00Z') })
  const types = report.rows.map((r) => `${r.tx}:${r.type}`)

  it('gives one row per economic effect, in order', () => {
    expect(types).toEqual([
      'setup:rent_paid',
      'econ:not_covered',
      'open:borrow',
      'open:deposit',
      'open:swap_out',
      'open:swap_in',
      'close:withdraw',
      'close:repay',
      'close:redeemed',
      'close:swap_out',
      'close:swap_in',
    ])
  })

  it('folds the fee into the first row and keeps the setup tx’s rent', () => {
    const setup = report.rows.find((r) => r.tx === 'setup')!
    expect(setup).toMatchObject({ amount: '0.003', feeAmount: '0.00001', feeSymbol: 'SOL', flags: ['rent_unrefunded'] })
    const open = report.rows.filter((r) => r.tx === 'open')
    expect(open[0]!.feeAmount).toBe('0.00001')
    expect(open.slice(1).every((r) => r.feeAmount === null)).toBe(true)
  })

  it('prices from CoinGecko and keeps the index value beside it', () => {
    const dep = report.rows.find((r) => r.tx === 'open' && r.type === 'deposit')!
    expect(dep).toMatchObject({ amount: '1', price: 150, value: 150, priceSource: 'coin', granularity: 'hourly', indexValueUsd: 150, flags: [] })
    expect(dep.priceTime).toBe('2026-03-01T12:00:00.000Z')
  })

  it('reconstructs the loop’s swaps', () => {
    const legs = report.rows.filter((r) => r.type.startsWith('swap')).map((r) => [r.tx, r.type, r.symbol, r.amount])
    expect(legs).toEqual([
      ['open', 'swap_out', 'USDC', '150'],
      ['open', 'swap_in', 'SOL', '1'],
      ['close', 'swap_out', 'SOL', '1.01'],
      ['close', 'swap_in', 'USDC', '200'],
    ])
  })

  it('keeps an unknown kind as its own row, flagged', () => {
    expect(report.rows.find((r) => r.type === 'redeemed')!.flags).toEqual(['unmapped'])
  })

  it('lists the economic transaction the index lacks as not covered', () => {
    expect(report.rows.find((r) => r.type === 'not_covered')).toMatchObject({ tx: 'econ', flags: ['not_covered'], venue: 'Kamino' })
    expect(report.summary.notCovered).toBe(1)
  })

  it('summarises positions: interest only for closed ones', () => {
    const sol = report.positions.find((p) => p.marketUid === 'm:sol')!
    expect(sol).toMatchObject({ in: { amount: '1' }, out: { amount: '1.01' }, status: 'closed', interest: '0.01' })
    const usdc = report.positions.find((p) => p.marketUid === 'm:usdc' && p.side === 'borrow')!
    expect(usdc.interest).toBe('1')
  })

  it('summary counts fees and locked rent', () => {
    expect(report.summary.rentLocked).toBe('0.003')
    expect(report.summary.feesValue).toBeCloseTo(3 * 0.00001 * 150)
  })

  it('writes the ledger with every column and full decimals', () => {
    const csv = ledgerCsv(report)
    const [header, first] = csv.split('\r\n')
    expect(header!.split(',')).toHaveLength(23)
    expect(first).toContain(',0.003,')
    expect(csv).toContain('0.0015') // fee value 0.00001 SOL × 150, not rounded to cents
  })

  it('writes Koinly rows: swaps paired, fees folded, rent left to the ledger', () => {
    const lines = koinlyCsv(report).trim().split('\r\n')
    expect(lines[0]).toBe('Date,Sent Amount,Sent Currency,Received Amount,Received Currency,Fee Amount,Fee Currency,Net Worth Amount,Net Worth Currency,Label,Description,TxHash')
    const swap = lines.find((l) => l.includes(',swap,open'))!
    expect(swap).toBe('2026-03-01 12:00:00 UTC,150,USDC,1,SOL,,,150,USD,,swap,open')
    const borrow = lines.find((l) => l.includes(',loan,'))!
    expect(borrow.startsWith('2026-03-01 12:00:00 UTC,,,150,USDC,0.00001,SOL,')).toBe(true)
    // the setup tx gives no Koinly line but its fee does
    expect(lines.find((l) => l.endsWith(',setup'))).toContain(',cost,')
  })

  it('writes positions.csv', () => {
    expect(positionsCsv(report).split('\r\n')[0]).toContain('in_amount,in_value,out_amount')
  })
})

describe('csv', () => {
  it('quotes what needs quoting', () => {
    expect(csvField('a,b')).toBe('"a,b"')
    expect(csvField('say "hi"')).toBe('"say ""hi"""')
    expect(csvField(null)).toBe('')
  })
})

describe('buildReport, index-only (chain reads deferred)', async () => {
  const f = fakeWorld()
  let chainCalls = 0
  for (const m of ['tx', 'positionAccounts', 'signatures'] as const) {
    const orig = f[m] as (...a: unknown[]) => Promise<unknown>
    ;(f as any)[m] = (...a: unknown[]) => (chainCalls++, orig(...a))
  }
  const report = await buildReport([W], 2026, 'usd', f, { now: new Date('2026-12-11T00:00:00Z'), chainReads: false })

  it('reads nothing from the chain and keeps every index event, priced', () => {
    expect(chainCalls).toBe(0)
    expect(report.rows.map((r) => r.type)).toEqual(['borrow', 'deposit', 'withdraw', 'repay', 'redeemed'])
    expect(report.rows.every((r) => !r.flags.includes('tx_unread'))).toBe(true)
    expect(report.rows[1]).toMatchObject({ value: 150, priceSource: 'coin' })
  })
  it('says once what is missing', () => {
    expect(report.chainReads).toBe(false)
    expect(report.truncated[0]!.reason).toMatch(/^Index-only report/)
  })
})

describe('interest with incomplete history', () => {
  it('is left out for a position whose protocol hit the index cap', async () => {
    const f = fakeWorld()
    const base = f.events
    // every query comes back full: the split cannot finish, so KAMINO is truncated
    f.events = async (w, fam, q) => {
      const page = await base(w, fam, q)
      return Array.from({ length: 500 }, (_, i) => page[i % page.length]!)
    }
    const report = await buildReport([W], 2026, 'usd', f, { now: new Date('2026-12-11T00:00:00Z'), chainReads: false })
    expect(report.truncated.some((t) => t.protocol === 'KAMINO')).toBe(true)
    expect(report.positions.every((p) => p.interest === null)).toBe(true)
  })
})

describe('summarizePositions: rounds', () => {
  const at = (d: string) => `2026-12-${d}T12:00:00.000Z`
  // mainnet noULnLNz…, Dec 2026: a vault deposit withdrawn in full, then a new deposit the index did not list yet
  const evs = [
    ev({ kind: 'deposit', side: 'share', posId: '', amountRaw: '28027746232', blockTs: at('07'), txHash: 'a' }),
    ev({ kind: 'withdraw', side: 'share', posId: '', amountRaw: '28041829069', blockTs: at('10'), txHash: 'b' }),
    ev({ kind: 'deposit', side: 'share', posId: '', amountRaw: '28052074570', blockTs: at('11'), txHash: 'c' }),
  ].map((e) => ({ wallet: W, e }))

  it('closes a round when everything came out, and starts another on the next deposit', () => {
    const got = summarizePositions(evs, [], new Map([[W, []]]))
    expect(got.map((p) => [p.round, p.status, p.interest, p.in.amount, p.out.amount])).toEqual([
      [1, 'closed', '14.082837', '28027.746232', '28041.829069'],
      // not held by the index, yet nothing came out: not called closed, no negative "interest"
      [2, 'unknown', null, '28052.07457', '0'],
    ])
  })

  it('keeps one entry while the position is never emptied', () => {
    const one = summarizePositions(
      [ev({ amountRaw: '100' }), ev({ kind: 'withdraw', amountRaw: '40', txHash: 'b' }), ev({ amountRaw: '10', txHash: 'c' }), ev({ kind: 'withdraw', amountRaw: '75', txHash: 'd' })].map((e) => ({ wallet: W, e })),
      [],
      new Map([[W, []]]),
    )
    expect(one.map((p) => [p.round, p.status, p.interest])).toEqual([[undefined, 'closed', '0.000005']])
  })
})

describe('summarizePositions: a holding the index now lists under another market', () => {
  it('is open when the same account, side and asset is held', () => {
    const loan = ev({ kind: 'borrow', side: 'borrow', posId: 'loan1', marketUid: 'LOOPSCALE_USDC_PT:solana:USDC' })
    const held = { posId: 'loan1', side: 'borrow', marketUid: 'LOOPSCALE_USDC_ONyc:solana:USDC' }
    expect(summarizePositions([{ wallet: W, e: loan }], [], new Map([[W, [held]]]))[0]!.status).toBe('open')
    expect(summarizePositions([{ wallet: W, e: loan }], [], new Map([[W, [{ ...held, marketUid: 'LOOPSCALE_x:solana:USDT' }]]]))[0]!.status).toBe('unknown')
  })
})

describe('summarizePositions: positions carried into the year', () => {
  const t = (d: string) => `${d}T12:00:00.000Z`
  const share = { side: 'share', posId: '', decimals: 6, asset: 'PYUSD', symbol: 'PYUSD' }
  // mainnet EPWi5J…, Kamino Sentora PYUSD: 6,000 deposited in December 2025, the rest in 2026
  const prior = [ev({ ...share, kind: 'deposit', amountRaw: '6000000000', blockTs: t('2025-12-18'), txHash: 'p' })].map((e) => ({ wallet: W, e }))
  const year = [
    ev({ ...share, kind: 'deposit', amountRaw: '46036425407', blockTs: t('2026-01-02'), txHash: 'a' }),
    ev({ ...share, kind: 'deposit', amountRaw: '184615784', blockTs: t('2026-01-21'), txHash: 'b' }),
    ev({ ...share, kind: 'withdraw', amountRaw: '14892999743', blockTs: t('2026-02-04'), txHash: 'c' }),
    ev({ ...share, kind: 'withdraw', amountRaw: '37376700785', blockTs: t('2026-02-05'), txHash: 'd' }),
  ].map((e) => ({ wallet: W, e }))

  it('opens the year with the balance it held, and takes interest over the whole round', () => {
    const [p] = summarizePositions(year, [], new Map([[W, []]]), prior)
    expect(p).toMatchObject({
      in: { amount: '46221.041191' },
      out: { amount: '52269.700528' },
      opening: { amount: '6000', since: t('2025-12-18') },
      status: 'closed',
      interest: '48.659337',
      events: 4,
    })
  })

  it('judges a past year as it stood on 31 December, not today', () => {
    const dec = [
      ev({ ...share, kind: 'deposit', amountRaw: '6000000000', blockTs: t('2025-12-18'), txHash: 'p' }),
    ].map((e) => ({ wallet: W, e }))
    // closed in 2026, so the index no longer holds it: in 2025 it was still open
    const [moved] = summarizePositions(dec, [], new Map([[W, []]]), [], year)
    expect(moved).toMatchObject({ status: 'open', interest: null })
    // held today: open too
    const held = new Map([[W, [{ marketUid: dec[0]!.e.marketUid, posId: '', side: 'share' } as never]]])
    expect(summarizePositions(dec, [], held, [], [])[0]!.status).toBe('open')
    // neither held nor moved since, yet a balance is left: the records disagree
    expect(summarizePositions(dec, [], new Map([[W, []]]), [], [])[0]!.status).toBe('unknown')
    // while the year runs, today's state decides
    expect(summarizePositions(dec, [], new Map([[W, []]]), [], null)[0]!.status).toBe('unknown')
    // emptied within the year: closed, interest counted
    const both = [...dec, ...year.slice(2).map(({ e }) => ({ wallet: W, e: { ...e, blockTs: t('2025-12-30'), amountRaw: '3010000000' } }))]
    expect(summarizePositions(both, [], new Map([[W, []]]), [], [])[0]).toMatchObject({ status: 'closed', interest: '20' })
  })

  it('without the history before the year, the same round has no opening balance', () => {
    const [p] = summarizePositions(year, [], new Map([[W, []]]))
    expect(p!.opening).toBeUndefined()
    expect(p!.interest).toBe('6048.659337')
  })

  it('leaves out rounds that ended before the year, and positions with no event in it', () => {
    const before = [
      ev({ ...share, kind: 'deposit', amountRaw: '100', blockTs: t('2025-03-01'), txHash: 'x' }),
      ev({ ...share, kind: 'withdraw', amountRaw: '101', blockTs: t('2025-04-01'), txHash: 'y' }),
      ev({ ...share, marketUid: 'other', kind: 'deposit', amountRaw: '5', blockTs: t('2025-05-01'), txHash: 'z' }),
    ].map((e) => ({ wallet: W, e }))
    const got = summarizePositions(year, [], new Map([[W, []]]), [...before, ...prior])
    expect(got).toHaveLength(1)
    expect(got[0]!.round).toBeUndefined()
    expect(got[0]!.opening!.amount).toBe('6000')
  })

  it('counts nothing when an event before the year has no amount', () => {
    const hole = [ev({ ...share, kind: 'deposit', amountRaw: '0', blockTs: t('2025-12-18'), txHash: 'p' })].map((e) => ({ wallet: W, e }))
    expect(summarizePositions(year, [], new Map([[W, []]]), hole)[0]!.interest).toBeNull()
  })
})
