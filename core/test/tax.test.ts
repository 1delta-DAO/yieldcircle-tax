import { describe, expect, it } from 'vitest'
import type { Report } from '../src/report.js'
import { consultantReport } from '../src/tax/consultant.js'
import { estimateTax, positionRulings, profileFromQuery, taxEstimateError, taxItems, yearShare, type TaxProfile } from '../src/tax/estimate.js'
import { allRules, type Book } from '../src/tax/rules.js'
import { deCorpTax, deIncomeTax, deIncomeTaxJoint, deSoli, usCorpTax, usIncomeTax } from '../src/tax/rates.js'
import type { PositionSummary, Row } from '../src/types.js'

describe('German tariff (§ 32a EStG)', () => {
  it('is zero up to the Grundfreibetrag', () => {
    expect(deIncomeTax(12096, 2025)).toBe(0)
    expect(deIncomeTax(12348, 2026)).toBe(0)
    expect(deIncomeTax(12349, 2026)).toBe(0)
  })
  it('joins up at the zone boundaries', () => {
    for (const year of [2025, 2026]) {
      for (const edge of year === 2025 ? [17443, 68480, 277825] : [17799, 69878, 277825]) {
        const step = deIncomeTax(edge + 1, year) - deIncomeTax(edge, year)
        expect(step).toBeGreaterThanOrEqual(0)
        expect(step).toBeLessThanOrEqual(1)
      }
    }
  })
  it('matches published values', () => {
    expect(deIncomeTax(50000, 2025)).toBe(10691)
    expect(deIncomeTax(100000, 2026)).toBe(Math.floor(0.42 * 100000 - 11135.63))
    expect(deIncomeTaxJoint(100000, 2026)).toBe(2 * deIncomeTax(50000, 2026))
  })
  it('charges Soli only above the Freigrenze, phased in', () => {
    expect(deSoli(20000, 2026, false)).toBe(0)
    expect(deSoli(20500, 2026, false)).toBeCloseTo(0.119 * 150, 2)
    expect(deSoli(60000, 2026, false)).toBeCloseTo(0.055 * 60000, 2)
    expect(deSoli(40000, 2026, true)).toBe(0)
  })
})

describe('US brackets', () => {
  it('computes 2026 single tax', () => {
    expect(usIncomeTax(100000, 2026, 'single')).toBe(1240 + 4560 + 0.22 * 49600)
    expect(usIncomeTax(0, 2026, 'mfj')).toBe(0)
  })
})

const pos = (o: Partial<PositionSummary>): PositionSummary => ({
  wallet: 'W',
  chain: 'solana',
  venue: 'Kamino',
  market: 'Main',
  marketUid: 'm',
  lenderKey: 'KAMINO',
  position: 'p1',
  side: 'supply',
  asset: 'USDC',
  symbol: 'USDC',
  in: { amount: '10000', value: 9000 },
  out: { amount: '10300', value: 9270 },
  status: 'closed',
  interest: '300',
  events: 2,
  ...o,
})

const row = (o: Partial<Row>): Row => ({
  time: '2026-06-01T00:00:00.000Z',
  wallet: 'W',
  chain: 'solana',
  tx: 't',
  venue: 'Kamino',
  market: 'Main',
  position: 'p1',
  type: 'withdraw',
  asset: 'USDC',
  symbol: 'USDC',
  amount: '10300',
  price: 0.9,
  value: 9270,
  currency: 'EUR',
  priceTime: null,
  priceSource: 'coin',
  granularity: null,
  feeAmount: null,
  feeAsset: null,
  feeSymbol: null,
  feeValue: null,
  indexValueUsd: null,
  flags: [],
  logIndex: 0,
  seq: 0,
  ...o,
})

const report = (o: Partial<Report> = {}): Report =>
  ({
    year: 2026,
    currency: 'EUR',
    wallets: ['W'],
    generatedAt: '',
    rows: [row({})],
    positions: [pos({})],
    coverage: [],
    truncated: [],
    chainReads: true,
    summary: {} as Report['summary'],
    ...o,
  }) as Report

describe('tax items', () => {
  it('values supply interest at the withdrawal price, dated at the withdrawal', () => {
    const [i] = taxItems(report(), 'de')
    expect(i).toMatchObject({ kind: 'income', counted: true, amount: '300', value: 270, date: '2026-06-01T00:00:00.000Z' })
  })
  it('lists borrow interest without counting it, and positions without known interest for review', () => {
    const items = taxItems(
      report({
        positions: [
          pos({ side: 'borrow', position: 'b', in: { amount: '1000', value: 900 }, out: { amount: '1010', value: 909 }, interest: '10' }),
          pos({ position: 'old', interest: null }),
        ],
      }),
      'us',
    )
    expect(items.map((i) => [i.kind, i.counted])).toEqual([
      ['interest_paid', false],
      ['review', false],
    ])
  })
  it('sends implausible interest to review: an amount the chain could not settle, or over 100 % a year', () => {
    const zero = report({
      positions: [pos({ side: 'borrow', in: { amount: '7500', value: 6900 }, out: { amount: '8642', value: 7990 }, interest: '1142' })],
      rows: [row({ type: 'borrow', amount: '7500', time: '2026-12-04T00:00:00.000Z' }), row({ type: 'borrow', amount: '0', flags: ['amount_missing'] }), row({ type: 'repay', amount: '8642', time: '2026-12-11T00:00:00.000Z' })],
    })
    expect(taxItems(zero, 'us')[0]).toMatchObject({ kind: 'review', counted: false })
    const fast = report({
      positions: [pos({ in: { amount: '1000', value: 900 }, out: { amount: '1100', value: 990 }, interest: '100' })],
      rows: [row({ type: 'deposit', amount: '1000', time: '2026-05-01T00:00:00.000Z' }), row({ amount: '1100', time: '2026-05-15T00:00:00.000Z' })],
    })
    expect(taxItems(fast, 'de')[0]!.treatment).toMatch(/261 % a year/)
    const slow = report({ positions: fast.positions, rows: [row({ type: 'deposit', amount: '1000', time: '2026-01-01T00:00:00.000Z' }), row({ amount: '1100', time: '2026-12-01T00:00:00.000Z' })] })
    expect(taxItems(slow, 'de')[0]).toMatchObject({ kind: 'income', counted: true })
  })
  it('counts claims as income and lists liquidations as disposals', () => {
    const items = taxItems(
      report({ positions: [], rows: [row({ type: 'claim', value: 50 }), row({ type: 'liquidation', value: 400, time: '2026-07-01T00:00:00.000Z' })] }),
      'de',
    )
    expect(items.map((i) => [i.kind, i.counted, i.value])).toEqual([
      ['income', true, 50],
      ['disposal', false, 400],
    ])
  })
})

describe('liquidations', () => {
  const seized = row({ type: 'liquidation', tx: 'liq', symbol: 'dSOL', asset: 'dSOL', amount: '100', value: 1035 })
  const cleared = row({ type: 'liquidation_repay', tx: 'liq', amount: '1100', value: 1000 })
  it('lists the collateral once, sold for the debt it cleared', () => {
    const items = taxItems(report({ positions: [], rows: [seized, cleared] }), 'de')
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ kind: 'disposal', counted: false, symbol: 'dSOL', amount: '100', value: 1000 })
    expect(items[0]!.treatment).toContain('1,100 USDC')
    expect(items[0]!.treatment).toContain('about 35.00 EUR (3.4 %) went to the liquidator')
    expect(estimateTax(report({ positions: [], rows: [seized, cleared] }), { jurisdiction: 'de', otherIncome: 0 }).totals.disposals).toBe(1000)
  })
  it('keeps the market value when the debt leg is missing or unpriced', () => {
    expect(taxItems(report({ positions: [], rows: [seized] }), 'de')[0]!.value).toBe(1035)
    expect(taxItems(report({ positions: [], rows: [seized, { ...cleared, value: null }] }), 'de')[0]!.value).toBe(1035)
  })
})

describe('estimateTax', () => {
  it('adds the marginal German tax on top of the other income', () => {
    const e = estimateTax(report(), { jurisdiction: 'de', otherIncome: 50000 })
    const it = deIncomeTax(50270, 2026) - deIncomeTax(50000, 2026)
    expect(e.totals.income).toBe(270)
    expect(e.lines[0]!.amount).toBe(it)
    expect(e.tax).toBe(it + e.lines[1]!.amount)
    expect(e.marginalRate).toBeGreaterThan(0.3)
    expect(e.effectiveRate).toBe(Math.round((e.tax / 270) * 10000) / 10000)
  })
  it('applies the € 256 Freigrenze as a cliff, together with other § 22 Nr. 3 income', () => {
    const small = report({ positions: [pos({ out: { amount: '10300', value: 10300 * 0.85 }, interest: '300' })] }) // 255 €
    expect(estimateTax(small, { jurisdiction: 'de', otherIncome: 50000 }).tax).toBe(0)
    const withOther = estimateTax(small, { jurisdiction: 'de', otherIncome: 50000, other22: 1 })
    expect(withOther.taxableIncome).toBe(255)
    expect(withOther.tax).toBeGreaterThan(0)
  })
  it('adds church tax on the income tax', () => {
    const e = estimateTax(report(), { jurisdiction: 'de', otherIncome: 50000, churchRate: 0.09 })
    expect(e.lines[2]!.amount).toBeCloseTo(0.09 * e.lines[0]!.amount, 2)
  })
  it('estimates US federal tax and NIIT', () => {
    const r = report({ currency: 'USD' })
    const low = estimateTax(r, { jurisdiction: 'us', otherIncome: 80000, filingStatus: 'single' })
    expect(low.lines[0]!.amount).toBeCloseTo(0.22 * 270, 2)
    expect(low.lines[1]!.amount).toBe(0)
    const high = estimateTax(r, { jurisdiction: 'us', otherIncome: 300000, filingStatus: 'single' })
    expect(high.lines[1]!.amount).toBeCloseTo(0.038 * 270, 2)
    expect(high.marginalRate).toBeCloseTo(0.35 + 0.038, 4)
  })
  it('refuses a report in the wrong currency or year', () => {
    expect(taxEstimateError({ year: 2026, currency: 'USD' }, 'de')).toMatch(/EUR/)
    expect(taxEstimateError({ year: 2024, currency: 'EUR' }, 'de')).toMatch(/2024/)
    expect(() => estimateTax(report(), { jurisdiction: 'us', otherIncome: 0 })).toThrow(/USD/)
  })
})

describe('profileFromQuery', () => {
  it('reads and checks the parameters', () => {
    expect(profileFromQuery(new URLSearchParams('jurisdiction=de&income=40000&joint=1&church=9'))).toEqual({
      jurisdiction: 'de',
      otherIncome: 40000,
      joint: true,
      churchRate: 0.09,
      other22: 0,
    })
    expect(profileFromQuery(new URLSearchParams('jurisdiction=us&status=mfj'))).toEqual({ jurisdiction: 'us', otherIncome: 0, filingStatus: 'mfj' })
    expect(profileFromQuery(new URLSearchParams('jurisdiction=fr'))).toMatch(/de or us/)
    expect(profileFromQuery(new URLSearchParams('jurisdiction=de&church=7'))).toMatch(/church/)
    expect(profileFromQuery(new URLSearchParams('jurisdiction=de&income=-5'))).toMatch(/non-negative/)
  })
})

describe('rules mapped to positions', () => {
  // the shape of mainnet wallet 4qXYpZy6…, 2026: a vault closed with interest, a loan repaid, collateral that earned nothing
  const r = () =>
    report({
      positions: [
        pos({ position: '', side: 'share', symbol: 'USDG', asset: 'USDG', in: { amount: '20000', value: 17780 }, out: { amount: '20023.5', value: 18051 }, interest: '23.5' }),
        pos({ side: 'borrow', in: { amount: '8626.5', value: 7964 }, out: { amount: '8642', value: 7994 }, interest: '15.5' }),
        pos({ asset: 'ZEC', symbol: 'ZEC', in: { amount: '27.8', value: 21509 }, out: { amount: '27.8', value: 18376 }, interest: '0' }),
        pos({ position: 'p2', status: 'open', interest: null }),
      ],
    })

  it('gives every position an outcome and the rules behind it', () => {
    const got = positionRulings(r(), 'de').map((p) => [p.outcome, p.counted, p.rules[0]])
    expect(got).toEqual([
      ['income', true, 'de.lending_income'],
      ['cost', false, 'de.interest_paid'],
      ['none', false, 'de.no_yield'],
      ['open', false, 'de.open_position'],
    ])
  })

  it('names the share-token question only where a share token is held', () => {
    const [vault, , collateral] = positionRulings(r(), 'de')
    expect(vault!.rules).toContain('de.receipt_token')
    expect(collateral!.rules).not.toContain('de.receipt_token')
    expect(collateral!.facts.join(' ')).toMatch(/moved by -3,133\.00 EUR .* a price change, not income/)
  })

  it('explains the exemption limit in the steps, and carries every rule it names', () => {
    const e = estimateTax(r(), { jurisdiction: 'de', otherIncome: 50000 })
    expect(e.tax).toBe(0)
    expect(e.steps[1]!.text).toMatch(/under € 256, so none of it is taxed/)
    const named = new Set([...e.steps.flatMap((s) => s.rules), ...e.positions.flatMap((p) => p.rules), ...e.items.flatMap((i) => i.rules)])
    expect(new Set(e.rules.map((x) => x.id))).toEqual(named)
    const over = estimateTax(r(), { jurisdiction: 'de', otherIncome: 50000, other22: 300 })
    expect(over.steps[1]!.text).toMatch(/at or over € 256/)
    expect(over.tax).toBeGreaterThan(0)
  })

  it('has every rule in both rule books, with a reason and a hint', () => {
    expect(allRules('de').map((x) => x.key)).toEqual(allRules('us').map((x) => x.key))
    for (const x of [...allRules('de'), ...allRules('us')]) expect(x.why.length > 20 && x.consultant.length > 20 && x.basis.length > 0).toBe(true)
  })

  it('leads the consultant report with what is owed, and escapes what it prints', () => {
    const rep = r()
    rep.positions[0]!.market = '<script>x</script>'
    const html = consultantReport(rep, estimateTax(rep, { jurisdiction: 'de', otherIncome: 50000, other22: 300 }))
    expect(html.indexOf('Estimated tax owed')).toBeLessThan(html.indexOf('How the figure comes about'))
    expect(html).not.toContain('<script>x</script>')
    expect(html).toContain('For the consultant')
  })
})

describe('positions carried into the year', () => {
  it('blames missing history, not a wrong amount, when a carried position does not add up', () => {
    // mainnet noULnLNz…, USDC Prime: 6.18 USDC on record from Dec 2025, 77,366 withdrawn on 2 Jan
    const r = report({
      positions: [pos({ side: 'share', in: { amount: '0', value: 0 }, out: { amount: '77366', value: 66000 }, interest: '77359.8', opening: { amount: '6.18', since: '2025-12-19T19:38:02.000Z' } })],
      rows: [row({ type: 'withdraw', amount: '77366', time: '2026-01-02T20:01:02.000Z' })],
    })
    const [i] = taxItems(r, 'de')
    expect(i).toMatchObject({ kind: 'review', counted: false, rules: ['de.history_incomplete', 'de.implausible'] })
    expect(i!.treatment).toMatch(/goes back to 2025-12-19/)
  })

  it('counts a carried position\'s interest, with its opening balance in the numbers', () => {
    const r = report({
      positions: [pos({ side: 'share', symbol: 'PYUSD', in: { amount: '46221.041191', value: 39420 }, out: { amount: '52269.700528', value: 44270 }, interest: '48.659337', opening: { amount: '6000', since: '2025-12-18T22:11:14.000Z' } })],
      rows: [row({ type: 'deposit', amount: '46221.041191', time: '2026-01-02T20:10:22.000Z' }), row({ amount: '52269.700528', time: '2026-02-05T17:00:01.000Z' })],
    })
    const [p] = positionRulings(r, 'de')
    expect(p).toMatchObject({ outcome: 'income', counted: true })
    expect(p!.facts[0]).toBe('Held on 1 January 2026: 6,000 PYUSD, deposited from 2025-12-18')
    expect(p!.facts.join(' ')).toMatch(/− 6,000 PYUSD held on 1 January = 48\.659337 PYUSD/)
  })
})

describe('corporate rates', () => {
  it('charges Körperschaftsteuer, Soli on it and Gewerbesteuer at the Hebesatz', () => {
    const t = deCorpTax(100000, 2026, 400)
    expect(t.kst).toBe(15000)
    expect(t.soli).toBe(825)
    expect(t.gewst).toBe(14000)
    // Gewerbeertrag rounded down to full € 100; a loss owes nothing
    expect(deCorpTax(1099, 2026, 400).gewst).toBe(Math.round(1000 * 0.035 * 4 * 100) / 100)
    expect(deCorpTax(-5000, 2026, 400)).toEqual({ kst: 0, soli: 0, gewst: 0 })
  })
  it('adds back a quarter of interest paid above € 200,000 for Gewerbesteuer only', () => {
    const t = deCorpTax(100000, 2026, 400, 600000)
    expect(t.kst).toBe(15000)
    expect(t.gewst).toBe(Math.round(200000 * 0.035 * 4 * 100) / 100)
  })
  it('charges a US C corporation a flat 21 %', () => {
    expect(usCorpTax(1000000, 2026)).toBe(210000)
    expect(usCorpTax(-1, 2026)).toBe(0)
  })
})

describe('companies and funds', () => {
  const corpDe: TaxProfile = { jurisdiction: 'de', entity: 'corporation', otherIncome: 100000, hebesatz: 400 }
  // a vault closed with interest, a loan repaid, a position still open
  const r = (o: Partial<Report> = {}) =>
    report({
      positions: [
        pos({}),
        pos({ side: 'borrow', position: 'b', in: { amount: '1000', value: 900 }, out: { amount: '1050', value: 945 }, interest: '50' }),
        pos({ position: 'p2', status: 'open', interest: null }),
      ],
      ...o,
    })

  it('taxes a German company on the lending profit, interest paid deducted, with no Freigrenze', () => {
    const e = estimateTax(r(), corpDe)
    expect(e.entity).toBe('corporation')
    expect(e.totals.income).toBe(270)
    expect(e.totals.deducted).toBe(45)
    expect(e.taxableIncome).toBe(225)
    const before = deCorpTax(100000, 2026, 400)
    const after = deCorpTax(100225, 2026, 400, 45)
    expect(e.tax).toBeCloseTo(after.kst + after.soli + after.gewst - (before.kst + before.soli + before.gewst), 2)
    expect(e.marginalRate).toBeCloseTo(0.15 * 1.055 + 0.035 * 4, 2)
    expect(e.result).toEqual({ net: 225, afterTax: Math.round((225 - e.tax) * 100) / 100 })
    // € 255 of income: under the private Freigrenze, but a company has none
    const small = report({ positions: [pos({ out: { amount: '10300', value: 10300 * 0.85 }, interest: '300' })] })
    expect(estimateTax(small, corpDe).tax).toBeGreaterThan(60)
  })

  it('flags open positions: under accrual books their interest to 31 December belongs to the year', () => {
    const e = estimateTax(r(), corpDe)
    const open = e.positions.find((p) => p.status === 'open')!
    expect(open.rules[0]).toBe('de-corp.accrual_open')
    expect(e.totals.accruedOpen).toBe(1)
    expect(e.steps.some((s) => s.rules.includes('de-corp.accrual_open'))).toBe(true)
    // a person: open positions are simply not yet received
    expect(estimateTax(r(), { jurisdiction: 'de', otherIncome: 50000 }).totals.accruedOpen).toBe(0)
  })

  it('apportions a carried-in position\'s interest by time under accrual books', () => {
    const carried = report({
      positions: [pos({ in: { amount: '0', value: 0 }, out: { amount: '10300', value: 9270 }, interest: '300', opening: { amount: '10000', since: '2025-07-01T00:00:00.000Z' } })],
      rows: [row({ time: '2026-07-01T00:00:00.000Z' })],
    })
    const share = yearShare(carried.positions[0]!, carried.rows, 2026)
    expect(share).toBeCloseTo(181 / 365, 4)
    const [corp] = taxItems(carried, 'de', 'corporation')
    expect(corp).toMatchObject({ kind: 'income', counted: true, value: Math.round(270 * share * 100) / 100 })
    expect(corp!.lifetime).toMatchObject({ amount: '300', value: 270 })
    const [ruling] = positionRulings(carried, 'de', undefined, 'corporation')
    expect(ruling!.facts.join(' ')).toMatch(/49\.6 % of that time is in 2026/)
    // a person counts it all on withdrawal
    expect(taxItems(carried, 'de')[0]).toMatchObject({ value: 270 })
  })

  it('lets a company\'s lending profit fill a loss before any tax is due', () => {
    const e = estimateTax(report({ currency: 'USD' }), { jurisdiction: 'us', entity: 'corporation', otherIncome: -1000 })
    expect(e.tax).toBe(0)
    expect(e.marginalRate).toBe(0)
    const profit = estimateTax(report({ currency: 'USD' }), { jurisdiction: 'us', entity: 'corporation', otherIncome: 50000 })
    expect(profit.tax).toBeCloseTo(0.21 * 270, 2)
    expect(profit.marginalRate).toBe(0.21)
  })

  it('charges a fund nothing and passes its result to the investors', () => {
    const us = estimateTax(r({ currency: 'USD' }), { jurisdiction: 'us', entity: 'fund', otherIncome: 0 })
    expect(us.tax).toBe(0)
    expect(us.investors.map((l) => [l.label, l.amount])).toEqual([
      ['Lending income and rewards', 270],
      ['Interest paid on loans', 45],
      ['Disposal proceeds', 0],
    ])
    // it borrowed: tax-exempt partners face UBTI; foreign partners are always flagged
    const named = us.steps.flatMap((s) => s.rules)
    expect(named).toContain('us-fund.foreign_investors')
    expect(named).toContain('us-fund.tax_exempt_investors')
    const de = estimateTax(r(), { jurisdiction: 'de', entity: 'fund', otherIncome: 0 })
    expect(de.tax).toBe(0)
    expect(de.result).toEqual({ net: 225, afterTax: 225 })
    expect(de.steps[2]!.rules).toEqual(['de-fund.entity_tax', 'de-fund.trade_tax'])
  })

  it('carries every rule it names, for every book', () => {
    for (const [j, entity] of [['de', 'corporation'], ['us', 'corporation'], ['de', 'fund'], ['us', 'fund']] as const) {
      const rep = r({
        currency: j === 'de' ? 'EUR' : 'USD',
        rows: [row({}), row({ type: 'claim', value: 5 }), row({ type: 'liquidation', value: 40 }), row({ type: 'swap_out', value: 10 })],
      })
      const e = estimateTax(rep, { jurisdiction: j, entity, otherIncome: 1000 })
      const named = new Set([...e.steps.flatMap((s) => s.rules), ...e.positions.flatMap((p) => p.rules), ...e.items.flatMap((i) => i.rules)])
      expect(new Set(e.rules.map((x) => x.id))).toEqual(named)
      const html = consultantReport(rep, e)
      expect(html).toContain('For the consultant')
      if (entity === 'fund') expect(html).toContain('What passes to the investors')
    }
  })

  it('has the shared rules in every book, and accrual rules in the company and fund books', () => {
    const shared = allRules('de').map((x) => x.key).filter((k) => k !== 'received_on_withdrawal' && k !== 'open_position')
    for (const b of ['de-corp', 'us-corp', 'de-fund', 'us-fund'] as Book[]) {
      const keys = allRules(b).map((x) => x.key)
      for (const k of [...shared, 'accrual', 'accrual_open', 'entity_tax'] as const) expect(keys, `${b}.${k}`).toContain(k)
      for (const x of allRules(b)) expect(x.why.length > 20 && x.consultant.length > 20 && x.basis.length > 0).toBe(true)
    }
  })

  it('reads the entity from the query', () => {
    expect(profileFromQuery(new URLSearchParams('jurisdiction=de&entity=corporation&income=-5000&hebesatz=490'))).toEqual({
      jurisdiction: 'de',
      entity: 'corporation',
      otherIncome: -5000,
      hebesatz: 490,
    })
    expect(profileFromQuery(new URLSearchParams('jurisdiction=de&entity=corporation'))).toMatchObject({ hebesatz: 400 })
    expect(profileFromQuery(new URLSearchParams('jurisdiction=de&entity=corporation&hebesatz=150'))).toMatch(/hebesatz/)
    expect(profileFromQuery(new URLSearchParams('jurisdiction=us&entity=fund'))).toEqual({ jurisdiction: 'us', entity: 'fund', otherIncome: 0 })
    expect(profileFromQuery(new URLSearchParams('jurisdiction=us&entity=trust'))).toMatch(/entity/)
    // a person still may not state a negative income
    expect(profileFromQuery(new URLSearchParams('jurisdiction=us&income=-1'))).toMatch(/non-negative/)
  })
})
