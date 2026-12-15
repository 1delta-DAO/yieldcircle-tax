/**
 * A tax estimate for the lending side of a report: what the year's lending income adds to the
 * holder's tax, for Germany or the United States, and for a person, a company or a fund. It is an
 * estimate, not a return: the report has no cost basis, no other income and no other deductions,
 * so the caller states the income the rest of the return already has, and gains on disposals are
 * listed, not computed. The rules and their sources: docs/tax-rules.md.
 *
 * A person is taxed when interest is withdrawn (cash basis), with interest paid not deducted. A
 * company and a fund keep accrual books: interest carried in from an earlier year is apportioned
 * by time, and interest accrued in positions still open at the year's end is flagged. A company
 * deducts interest paid and pays corporate tax; a fund (an investment fund in Germany, a
 * partnership in the US) pays none on this income and passes it to its investors.
 */
import type { Report } from '../report.js'
import type { PositionSummary, Row } from '../types.js'
import {
  DE_22_3_FREIGRENZE,
  DE_TARIFF,
  US_NIIT,
  deIncomeTax,
  deIncomeTaxJoint,
  deSoli,
  usIncomeTax,
  usMarginalRate,
  supportedTaxYears,
  DE_HEBESATZ_DEFAULT,
  DE_HEBESATZ_MIN,
  deCorpTax,
  usCorpTax,
  US_CORP_RATE,
  type FilingStatus,
} from './rates.js'
import { bookOf, ruleId, rulesFor, type Book, type RuleKey, type TaxRule } from './rules.js'

export type Jurisdiction = 'de' | 'us'

/**
 * Who is taxed:
 * individual   a person (the default): DE income tax, US federal individual income tax
 * corporation  DE Kapitalgesellschaft (GmbH, AG); US C corporation
 * fund         DE Investmentfonds under the InvStG; US fund taxed as a partnership
 */
export type Entity = 'individual' | 'corporation' | 'fund'
export const ENTITIES: Entity[] = ['individual', 'corporation', 'fund']

export interface TaxProfile {
  jurisdiction: Jurisdiction
  /** who is taxed; individual when not given */
  entity?: Entity
  /**
   * individual, DE: zu versteuerndes Einkommen from everything else (EUR).
   * individual, US: taxable income from everything else, after deductions (USD).
   * corporation: taxable profit from everything else; negative for a loss.
   * fund: not used.
   */
  otherIncome: number
  /** DE corporation: the municipality's Gewerbesteuer Hebesatz in %, at least 200 */
  hebesatz?: number
  /** DE: joint assessment (Zusammenveranlagung, splitting) */
  joint?: boolean
  /** DE: church tax rate, 0, 0.08 (Bavaria, Baden-Württemberg) or 0.09 */
  churchRate?: number
  /** DE: other § 22 Nr. 3 income in the year (staking, other lending, referral rewards…), counted against the €256 Freigrenze */
  other22?: number
  /** US */
  filingStatus?: FilingStatus
}

export type ItemKind = 'income' | 'interest_paid' | 'disposal' | 'review'

export interface TaxItem {
  kind: ItemKind
  /** counted in the taxable income of this estimate */
  counted: boolean
  date: string | null
  venue: string
  market: string
  symbol: string
  /** token amount, decimal string */
  amount: string
  value: number | null
  treatment: string
  /** ids of the rules that decide this item (rules.ts), the deciding one first */
  rules: string[]
  /** the position it belongs to (`positionRef`), or null for a single event */
  ref: string | null
  /**
   * Accrual books only, for a position carried in from an earlier year: the interest over its
   * whole life, and the share of it that falls in this year (amount and value above are that share).
   */
  lifetime?: { amount: string; value: number | null; share: number; since: string }
}

/** What a position comes to for tax. */
export type Outcome = 'income' | 'cost' | 'none' | 'open' | 'review'

/** One position, with the rules applied to it and the numbers they were applied to. */
export interface PositionRuling {
  ref: string
  wallet: string
  chain: string
  venue: string
  market: string
  side: string
  symbol: string
  status: string
  outcome: Outcome
  /** counted in the taxable income of the estimate */
  counted: boolean
  /** the interest in tokens, when it is known */
  amount: string | null
  value: number | null
  /** when the interest was received or paid: the last outflow */
  date: string | null
  /** the outcome in one sentence */
  summary: string
  /** the numbers, in order: what went in, what came out, what that leaves */
  facts: string[]
  rules: string[]
}

/** One step of the calculation, in words, with the rules it rests on. */
export interface TaxStep {
  text: string
  rules: string[]
}

export interface TaxLine {
  label: string
  amount: number
}

/** What a fund passes to its investors: its totals by the character they keep. */
export interface InvestorLine {
  label: string
  amount: number | null
  note: string
}

export interface TaxEstimate {
  jurisdiction: Jurisdiction
  entity: Entity
  year: number
  currency: string
  profile: TaxProfile
  items: TaxItem[]
  totals: {
    /** lending income counted in this estimate */
    income: number
    /** income items without a price: not counted */
    unpriced: number
    interestPaid: number
    disposals: number
    review: number
    /** interest paid deducted from the income (a company) */
    deducted: number
    /** positions open at the year's end whose accrued interest is not in the figures (accrual books) */
    accruedOpen: number
  }
  /** income after any allowance, threshold or deduction: what the tax below is charged on */
  taxableIncome: number
  lines: TaxLine[]
  /** the extra tax the lending income causes */
  tax: number
  /** tax / income */
  effectiveRate: number | null
  /** the rate on the next unit of income */
  marginalRate: number
  /** the year's lending result, before and after this tax: income − interest paid, then − tax */
  result: { net: number; afterTax: number }
  /** a fund: what passes to its investors, by character; empty otherwise */
  investors: InvestorLine[]
  caveats: string[]
  sources: { title: string; url: string }[]
  /** every position of the report, with its outcome and the rules behind it */
  positions: PositionRuling[]
  /** how the tax follows from the income, step by step */
  steps: TaxStep[]
  /** the rule book entries named by the items, positions and steps */
  rules: TaxRule[]
}

const round2 = (n: number) => Math.round(n * 100) / 100

const SOURCES: Record<Book, { title: string; url: string }[]> = {
  de: [
    { title: 'BMF-Schreiben vom 6. März 2025: Einzelfragen zur ertragsteuerrechtlichen Behandlung bestimmter Kryptowerte', url: 'https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2025-03-06-einzelfragen-kryptowerte-bmf-schreiben.html' },
    { title: '§ 22 Nr. 3 EStG (sonstige Leistungen, Freigrenze 256 €)', url: 'https://www.gesetze-im-internet.de/estg/__22.html' },
    { title: '§ 23 EStG (private Veräußerungsgeschäfte)', url: 'https://www.gesetze-im-internet.de/estg/__23.html' },
    { title: '§ 32a EStG (Einkommensteuertarif)', url: 'https://www.gesetze-im-internet.de/estg/__32a.html' },
    { title: 'Solidaritätszuschlaggesetz 1995, §§ 3, 4', url: 'https://www.gesetze-im-internet.de/solzg_1995/' },
  ],
  us: [
    { title: 'IRS Notice 2014-21 and digital asset FAQs', url: 'https://www.irs.gov/individuals/international-taxpayers/frequently-asked-questions-on-virtual-currency-transactions' },
    { title: 'Rev. Proc. 2024-40 (2025 brackets)', url: 'https://www.irs.gov/pub/irs-drop/rp-24-40.pdf' },
    { title: 'Rev. Proc. 2025-32 (2026 brackets)', url: 'https://www.irs.gov/pub/irs-drop/rp-25-32.pdf' },
    { title: 'IRC § 1411 (net investment income tax)', url: 'https://www.law.cornell.edu/uscode/text/26/1411' },
  ],
  'de-corp': [
    { title: '§ 8, § 23 KStG (Einkommen, Steuersatz)', url: 'https://www.gesetze-im-internet.de/kstg_1977/' },
    { title: 'Gewerbesteuergesetz, §§ 7, 8, 11, 16', url: 'https://www.gesetze-im-internet.de/gewstg/' },
    { title: '§ 4h EStG (Zinsschranke)', url: 'https://www.gesetze-im-internet.de/estg/__4h.html' },
    { title: 'Solidaritätszuschlaggesetz 1995, §§ 3, 4', url: 'https://www.gesetze-im-internet.de/solzg_1995/' },
  ],
  'us-corp': [
    { title: 'IRC § 11 (corporate tax rate)', url: 'https://www.law.cornell.edu/uscode/text/26/11' },
    { title: 'IRC § 163(j) (business interest limit)', url: 'https://www.law.cornell.edu/uscode/text/26/163' },
    { title: 'IRC § 451 (timing of inclusion, accrual method)', url: 'https://www.law.cornell.edu/uscode/text/26/451' },
  ],
  'de-fund': [
    { title: 'Investmentsteuergesetz (InvStG 2018): §§ 6, 15, 16, 18–20', url: 'https://www.gesetze-im-internet.de/invstg_2018/' },
  ],
  'us-fund': [
    { title: 'IRC §§ 701–704 (partnerships)', url: 'https://www.law.cornell.edu/uscode/text/26/701' },
    { title: 'IRC § 864(b)(2) (trading safe harbor)', url: 'https://www.law.cornell.edu/uscode/text/26/864' },
    { title: 'IRC § 514 (debt-financed income)', url: 'https://www.law.cornell.edu/uscode/text/26/514' },
    { title: 'Instructions for Schedule K-1 (Form 1065)', url: 'https://www.irs.gov/forms-pubs/about-schedule-k-1-form-1065' },
  ],
}

const CURRENCY: Record<Jurisdiction, string> = { de: 'EUR', us: 'USD' }

export function taxYears(j: Jurisdiction): number[] {
  return supportedTaxYears(j)
}

/** Why an estimate can't be made for this report and profile, or null. */
export function taxEstimateError(report: Pick<Report, 'year' | 'currency'>, j: string): string | null {
  if (j !== 'de' && j !== 'us') return 'jurisdiction must be de or us'
  if (!taxYears(j).includes(report.year)) return `no ${j.toUpperCase()} rates for ${report.year} (have ${taxYears(j).join(', ')})`
  if (report.currency.toUpperCase() !== CURRENCY[j]) return `a ${j.toUpperCase()} estimate needs a report in ${CURRENCY[j]}; this one is in ${report.currency}`
  return null
}

/** The currency a report needs for an estimate in `j`. */
export const taxCurrency = (j: Jurisdiction): string => CURRENCY[j]

/** The estimate for a report and the query of a tax request (as profileFromQuery reads it), or why there is none. */
export function taxFromQuery(report: Report, q: { get(key: string): string | null }): TaxEstimate | string {
  const profile = profileFromQuery(q)
  if (typeof profile === 'string') return profile
  return taxEstimateError(report, profile.jurisdiction) ?? estimateTax(report, profile)
}

/** Identifies a position across items and rulings. */
export const positionRef = (p: Pick<PositionSummary, 'wallet' | 'chain' | 'marketUid' | 'position' | 'side' | 'asset' | 'round'>) =>
  [p.wallet, p.chain, p.marketUid, p.position, p.side, p.asset, p.round ?? 1].join('|')

export const rowsOf = (p: PositionSummary, rows: Row[]) =>
  rows.filter(
    (r) => r.wallet === p.wallet && r.position === p.position && r.asset === p.asset && (!p.from || r.time >= p.from) && (!p.to || r.time <= p.to),
  )

/** The date of a position's last outflow in the year: when the interest was received. */
function lastOut(own: Row[]): string | null {
  let t: string | null = null
  for (const r of own) if ((r.type === 'withdraw' || r.type === 'repay') && (!t || r.time > t)) t = r.time
  return t
}

const pctText = (x: number) => `${Math.round(x * 1000) / 10} %`

const INCOME_TREATMENT: Record<Book, string> = {
  de: 'Lending income, § 22 Nr. 3 EStG, valued when received (withdrawal)',
  us: 'Interest: ordinary income, valued when received (withdrawal)',
  'de-corp': 'Lending income: business income of the company (§ 8 Abs. 2 KStG), booked as it accrues',
  'us-corp': 'Interest: ordinary income of the corporation, accrued',
  'de-fund': 'Lending income of the fund, booked as it accrues; not taxed at fund level (§ 6 InvStG)',
  'us-fund': 'Interest: ordinary income, accrued and allocated to the partners',
}
const PAID_TREATMENT: Record<Book, string> = {
  de: 'Interest paid on a loan: deductible only as Werbungskosten of the income it financed; not deducted here',
  us: 'Interest paid: investment interest (Form 4952) only if you itemize; not deducted here',
  'de-corp': 'Interest paid on a loan: a business expense, deducted (Zinsschranke over € 3 million; Gewerbesteuer add-back over € 200,000)',
  'us-corp': 'Interest paid: deductible business interest, deducted (subject to § 163(j))',
  'de-fund': 'Interest paid: lowers the fund\'s result; no tax effect at fund level',
  'us-fund': 'Interest paid: allocated to the partners (investment interest, K-1 box 13 code H, for an investor fund)',
}
const CLAIM_TREATMENT: Record<Book, string> = {
  de: 'Reward claimed: § 22 Nr. 3 EStG at its value when received',
  us: 'Reward claimed: ordinary income at its value when received',
  'de-corp': 'Reward claimed: business income at its value when received',
  'us-corp': 'Reward claimed: ordinary income at its value when received',
  'de-fund': 'Reward claimed: fund income at its value when received; not taxed at fund level',
  'us-fund': 'Reward claimed: ordinary income at its value when received, allocated to the partners',
}
const DISPOSAL_TREATMENT: Record<Book, { liquidation: string; swap: string }> = {
  de: {
    liquidation: 'Collateral sold in a liquidation: a private disposal (§ 23 EStG); taxable gain only if acquired within a year; needs the cost basis',
    swap: 'Token swapped away: a private disposal (§ 23 EStG); needs the cost basis',
  },
  us: {
    liquidation: 'Collateral sold in a liquidation: a disposal; capital gain or loss against your cost basis (Form 8949)',
    swap: 'Token swapped away: a disposal; needs the cost basis',
  },
  'de-corp': {
    liquidation: 'Collateral sold in a liquidation: gain or loss against book value is part of the profit, whatever the holding period; needs book values',
    swap: 'Token swapped away: gain or loss against book value is part of the profit; needs book values',
  },
  'us-corp': {
    liquidation: 'Collateral sold in a liquidation: capital gain or loss against basis, taxed at 21 %; losses offset capital gains only',
    swap: 'Token swapped away: capital gain or loss against basis; needs the basis',
  },
  'de-fund': {
    liquidation: 'Collateral sold in a liquidation: not taxed at fund level; reaches investors through the unit price',
    swap: 'Token swapped away: not taxed at fund level; reaches investors through the unit price',
  },
  'us-fund': {
    liquidation: 'Collateral sold in a liquidation: capital gain or loss allocated to the partners (K-1 boxes 8, 9a); needs the basis',
    swap: 'Token swapped away: capital gain or loss allocated to the partners; needs the basis',
  },
}

/** Above this yearly rate, interest is taken for a data error (an event booked with a wrong amount). */
const MAX_PLAUSIBLE_APR = 1

/** Why a position's interest looks like bad data rather than interest, or null. */
function implausible(p: PositionSummary, own: Row[], year: number): string | null {
  const inType = p.side === 'borrow' ? 'borrow' : 'deposit'
  if (own.some((r) => r.flags.includes('amount_missing'))) return 'the index has no amount for one of its events, and the transaction could not settle it'
  // a position carried into the year: its opening balance is principal too, and its round began before
  const principal = Number(p.in.amount) + Number(p.opening?.amount ?? 0)
  const interest = Math.abs(Number(p.interest))
  if (!(principal > 0)) return 'no principal'
  // from the first inflow (or 1 January, when none is in the rows) to the last event
  const t = (types: string[]) => own.filter((r) => types.includes(r.type)).map((r) => Date.parse(r.time)).filter(Number.isFinite)
  const ins = t([inType])
  const all = t([inType, 'withdraw', 'repay'])
  const start = p.opening ? Date.parse(p.opening.since) : ins.length ? Math.min(...ins) : Date.UTC(year, 0, 1)
  const days = all.length ? Math.max(1, (Math.max(...all) - start) / 86400000) : 365
  const apr = (interest / principal) * (365 / days)
  return apr > MAX_PLAUSIBLE_APR ? `${Math.round(apr * 100)} % a year on ${principal} ${p.symbol}` : null
}

/** Values a position's interest at the average price of its outflows in the year. */
function interestValue(p: PositionSummary): number | null {
  const out = Number(p.out.amount)
  if (p.interest === null || p.out.value === null || !(out > 0)) return null
  return round2((Number(p.interest) * p.out.value) / out)
}

/**
 * Accrual books: the share of a carried-in position's interest that falls in the year, straight-line
 * by time from the start of the position to its last outflow. 1 for a position that began in the year.
 */
export function yearShare(p: PositionSummary, own: Row[], year: number): number {
  if (!p.opening) return 1
  const start = Date.parse(p.opening.since)
  const end = Date.parse(lastOut(own) ?? '')
  const y0 = Date.UTC(year, 0, 1)
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= y0 || end <= start) return 1
  return Math.min(1, Math.max(0, (end - y0) / (end - start)))
}

const decimal = (n: number) => {
  const s = n.toFixed(8).replace(/\.?0+$/, '')
  return s === '-0' ? '0' : s
}

/** What the report's events mean for tax, independent of the rate tables. */
export function taxItems(report: Report, j: Jurisdiction, entity: Entity = 'individual'): TaxItem[] {
  const items: TaxItem[] = []
  const book = bookOf(j, entity)
  const accrual = entity !== 'individual'
  const R = (...keys: RuleKey[]) => keys.map((k) => ruleId(book, k))
  for (const p of report.positions) {
    const own = rowsOf(p, report.rows)
    const base = { venue: p.venue, market: p.market, symbol: p.symbol, date: lastOut(own), ref: positionRef(p) }
    const isSupply = p.side !== 'borrow'
    if (p.interest !== null && Number(p.interest) !== 0) {
      const full = interestValue(p)
      const bad = implausible(p, own, report.year)
      // accrual books: only the year's share of a carried-in position's interest
      const share = accrual && !bad ? yearShare(p, own, report.year) : 1
      const v = share === 1 || full === null ? full : round2(full * share)
      const amount = share === 1 ? p.interest : decimal(Number(p.interest) * share)
      const lifetime = share < 1 ? { lifetime: { amount: p.interest, value: full, share, since: p.opening!.since } } : {}
      if (bad) {
        items.push({
          ...base,
          kind: 'review',
          counted: false,
          amount: p.interest,
          value: v,
          // carried in from before the year: the likelier cause is deposits older than the history the index holds
          treatment: p.opening
            ? `${isSupply ? 'Interest earned' : 'Interest paid'} looks wrong (${bad}): the position goes back to ${p.opening.since.slice(0, 10)} or earlier, and deposits from before the history the index holds are likely missing. Not counted`
            : `${isSupply ? 'Interest earned' : 'Interest paid'} looks wrong (${bad}): an event is likely booked with a wrong amount; check it in the ledger. Not counted`,
          rules: p.opening ? R('history_incomplete', 'implausible') : R('implausible'),
        })
      } else if (isSupply) {
        items.push({
          ...base,
          ...lifetime,
          kind: 'income',
          counted: v !== null && v > 0,
          amount,
          value: v,
          treatment: INCOME_TREATMENT[book] + (share < 1 ? `; ${pctText(share)} of its interest falls in ${report.year}` : ''),
          rules:
            v === null
              ? R('unpriced', 'lending_income')
              : R('lending_income', accrual ? 'accrual' : 'received_on_withdrawal', 'threshold', 'principal', ...(p.side === 'share' ? (['receipt_token'] as RuleKey[]) : [])),
        })
      } else {
        const corp = entity === 'corporation'
        items.push({
          ...base,
          ...lifetime,
          kind: 'interest_paid',
          counted: corp && v !== null && v > 0,
          amount,
          value: v,
          treatment: PAID_TREATMENT[book] + (share < 1 ? `; ${pctText(share)} of it falls in ${report.year}` : ''),
          rules: R('interest_paid', ...(corp ? (['interest_limit'] as RuleKey[]) : []), ...(accrual ? (['accrual'] as RuleKey[]) : []), 'principal'),
        })
      }
    } else if (p.status === 'closed' && p.out.amount !== '0' && p.interest === null && isSupply && !own.some((r) => r.type === 'liquidation' || r.type === 'liquidation_repay')) {
      // closed in the year, but its start (or part of its history) is outside what the report holds
      items.push({
        ...base,
        kind: 'review',
        counted: false,
        amount: p.out.amount,
        value: p.out.value,
        treatment: 'Closed in the year, but its deposits are not all in this report (earlier year or capped history): the interest in this withdrawal is not known',
        rules: R('history_incomplete'),
      })
    }
  }
  // a liquidation is two rows of one transaction: the collateral seized, and the debt it cleared
  const txKey = (r: Row) => `${r.wallet}|${r.chain}|${r.tx}`
  const liq = new Map<string, { seized: Row[]; cleared: Row[] }>()
  for (const r of report.rows) {
    if (r.type !== 'liquidation' && r.type !== 'liquidation_repay') continue
    const l = liq.get(txKey(r)) ?? { seized: [], cleared: [] }
    liq.set(txKey(r), l)
    ;(r.type === 'liquidation' ? l.seized : l.cleared).push(r)
  }
  const cur = report.currency.toUpperCase()
  for (const r of report.rows) {
    const base = { date: r.time, venue: r.venue, market: r.market, symbol: r.symbol || r.asset.slice(0, 6), amount: r.amount, value: r.value, ref: null }
    if (r.type === 'claim')
      items.push({
        ...base,
        kind: 'income',
        counted: r.value !== null && r.value > 0,
        treatment: CLAIM_TREATMENT[book],
        rules: r.value === null ? R('unpriced', 'reward') : R('reward', 'threshold'),
      })
    else if (r.type === 'liquidation') {
      // what the collateral was sold for is the debt it cleared, not its market value: the
      // difference is the liquidator's bonus, a loss that sits in the lower proceeds
      const { seized, cleared } = liq.get(txKey(r))!
      const sum = (rows: Row[]) => (rows.length && rows.every((x) => x.value !== null) ? rows.reduce((s, x) => s + x.value!, 0) : null)
      const debt = sum(cleared)
      const market = sum(seized)
      // several collaterals seized in one transaction share the debt by their value
      const share = seized.length === 1 ? 1 : market && r.value !== null ? r.value / market : null
      const proceeds = debt !== null && share !== null ? round2(debt * share) : null
      let note = ''
      if (proceeds !== null) {
        note = `. Sold for the debt it cleared: ${cleared.map((x) => tok(x.amount, x.symbol)).join(' + ')}${seized.length > 1 ? ` (this collateral's share: ${cash(proceeds, cur)})` : ''}`
        if (r.value !== null) {
          const lost = round2(r.value - proceeds)
          note += `. The collateral was worth about ${cash(round2(r.value), cur)} at the time`
          if (lost > 0) note += `, so about ${cash(lost, cur)} (${pctText(lost / r.value)}) went to the liquidator`
        }
      }
      items.push({
        ...base,
        kind: 'disposal',
        counted: false,
        value: proceeds ?? r.value,
        treatment: DISPOSAL_TREATMENT[book].liquidation + note,
        rules: R('liquidation'),
      })
    }
    else if (r.type === 'swap_out')
      items.push({
        ...base,
        kind: 'disposal',
        counted: false,
        treatment: DISPOSAL_TREATMENT[book].swap,
        rules: R('swap'),
      })
  }
  return items.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''))
}

const tok = (amount: string, symbol: string) => `${trimNum(amount)} ${symbol}`
const trimNum = (s: string) => {
  const n = Number(s)
  return Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: Math.abs(n) < 1 ? 8 : 6 }) : s
}
const cash = (v: number | null, cur: string) => (v === null ? 'no price' : `${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${cur}`)

/**
 * Every position of the report with the rules applied to it: the ones that give an item (income,
 * interest paid, review) and the ones that give none (open, nothing earned), so that "why is this
 * not taxed" has an answer too.
 */
export function positionRulings(
  report: Report,
  j: Jurisdiction,
  items?: TaxItem[],
  entity: Entity = 'individual',
): PositionRuling[] {
  items ??= taxItems(report, j, entity)
  const cur = report.currency.toUpperCase()
  const book = bookOf(j, entity)
  const R = (...keys: RuleKey[]) => keys.map((k) => ruleId(book, k))
  // the year's share of a carried-in position's interest, under accrual books
  const accrued = (item: TaxItem, word: string) =>
    item.lifetime
      ? [
          `Accrual: the position ran from ${item.lifetime.since.slice(0, 10)} to ${item.date?.slice(0, 10)}; ${pctText(item.lifetime.share)} of that time is in ${report.year}, so ${tok(item.amount, item.symbol)} of the ${tok(item.lifetime.amount, item.symbol)} ${word} belongs to ${report.year}, the rest to earlier years' accounts`,
        ]
      : []
  const byRef = new Map(items.filter((i) => i.ref).map((i) => [i.ref!, i]))
  return report.positions.map((p) => {
    const ref = positionRef(p)
    const item = byRef.get(ref)
    const supply = p.side !== 'borrow'
    const [inWord, outWord] = supply ? ['Deposited', 'Withdrawn'] : ['Borrowed', 'Repaid']
    const facts = [
      ...(p.opening
        ? [`Held on 1 January ${report.year}: ${tok(p.opening.amount, p.symbol)}, ${supply ? 'deposited' : 'borrowed'} from ${p.opening.since.slice(0, 10)}`]
        : []),
      `${inWord} in ${report.year}: ${tok(p.in.amount, p.symbol)} (${cash(p.in.value, cur)} at the time)`,
      `${outWord} in ${report.year}: ${tok(p.out.amount, p.symbol)} (${cash(p.out.value, cur)} at the time)`,
    ]
    const minus = p.opening ? ` − ${tok(p.opening.amount, p.symbol)} held on 1 January` : ''
    if (p.round) facts.unshift(`Emptied and filled again in ${report.year}: this is round ${p.round} of ${p.rounds}, ${p.from?.slice(0, 10)} to ${p.to?.slice(0, 10)}`)
    const liquidated = rowsOf(p, report.rows).some((r) => r.type === 'liquidation' || r.type === 'liquidation_repay')
    let outcome: Outcome
    let summary: string
    let rules: string[]
    if (item) {
      rules = item.rules
      if (item.kind === 'income') {
        outcome = 'income'
        facts.push(
          `Interest earned: ${tok(p.out.amount, p.symbol)} − ${tok(p.in.amount, p.symbol)}${minus} = ${tok(item.lifetime?.amount ?? item.amount, p.symbol)}`,
          ...accrued(item, 'earned'),
          item.value === null
            ? 'Value: no price for the withdrawals, so no value'
            : `Value: ${tok(item.amount, p.symbol)} at the average price of the withdrawals = ${cash(item.value, cur)}`,
        )
        summary = item.counted
          ? `${cash(item.value, cur)} of lending income, counted${entity === 'fund' ? ' in the fund\'s result' : ''}`
          : 'Lending income without a price: not counted'
      } else if (item.kind === 'interest_paid') {
        outcome = 'cost'
        facts.push(
          `Interest paid: ${tok(p.out.amount, p.symbol)} − ${tok(p.in.amount, p.symbol)}${minus} = ${tok(item.lifetime?.amount ?? item.amount, p.symbol)}`,
          ...accrued(item, 'paid'),
          `Value: at the average price of the repayments = ${cash(item.value, cur)}`,
        )
        summary =
          entity === 'corporation'
            ? `${cash(item.value, cur)} of interest paid: a business expense, deducted`
            : entity === 'fund'
              ? `${cash(item.value, cur)} of interest paid: lowers the fund's result${j === 'us' ? ', allocated to the partners' : ''}`
              : `${cash(item.value, cur)} of interest paid: a cost, listed and not deducted`
      } else {
        outcome = 'review'
        summary = item.rules[0] === ruleId(j, 'implausible') ? 'The amounts do not add up: not counted, needs a check' : 'Interest not known: its deposits are not all on record'
      }
    } else if (liquidated) {
      outcome = 'review'
      rules = R('liquidation', 'principal')
      facts.push(
        supply
          ? 'Part of the position was seized in a liquidation: see the liquidation among the single events'
          : 'Part of the loan was repaid by a liquidation, out of the collateral seized: see the liquidation among the single events',
      )
      summary = supply ? 'Liquidated: the collateral sold is a disposal, listed separately' : 'Liquidated: part of the loan was repaid from the collateral; its interest is not split out'
    } else if (p.status === 'open') {
      outcome = 'open'
      if (entity === 'individual') {
        rules = R('open_position', 'principal')
        summary = 'Still open: nothing counted this year'
      } else {
        rules = R('accrual_open', 'principal')
        summary = `Still open: interest accrued by 31 December belongs to ${report.year}, not computed here`
      }
    } else if (p.status !== 'closed') {
      outcome = 'review'
      rules = R('status_unknown')
      summary = 'Not known whether it is closed: nothing counted'
    } else if (p.interest !== null && Number(p.interest) === 0) {
      outcome = 'none'
      rules = R('no_yield', 'principal', 'price_move')
      facts.push(`Tokens out equal tokens in: interest ${tok('0', p.symbol)}`)
      if (p.in.value !== null && p.out.value !== null && Math.abs(p.out.value - p.in.value) >= 0.01)
        facts.push(`The value moved by ${cash(round2(p.out.value - p.in.value), cur)} while deposited: a price change, not income`)
      summary = 'Nothing earned: no tax effect'
    } else {
      outcome = 'review'
      rules = R('history_incomplete')
      summary = 'Interest not known: its history is not all in this report'
    }
    return {
      ref,
      wallet: p.wallet,
      chain: p.chain,
      venue: p.venue,
      market: p.round ? `${p.market} (round ${p.round} of ${p.rounds})` : p.market,
      side: p.side,
      symbol: p.symbol,
      status: p.status,
      outcome,
      counted: !!item?.counted,
      amount: item && item.kind !== 'review' ? item.amount : null,
      value: item && item.kind !== 'review' ? item.value : null,
      date: item?.date ?? null,
      summary,
      facts,
      rules,
    }
  })
}

export function estimateTax(report: Report, profile: TaxProfile): TaxEstimate {
  const j = profile.jurisdiction
  const entity: Entity = profile.entity ?? 'individual'
  const err = taxEstimateError(report, j)
  if (err) throw new Error(err)
  const year = report.year
  const book = bookOf(j, entity)
  const accrual = entity !== 'individual'
  const items = taxItems(report, j, entity)
  const positions = positionRulings(report, j, items, entity)
  const sum = (k: ItemKind, pred: (i: TaxItem) => boolean = () => true) =>
    round2(items.filter((i) => i.kind === k && pred(i)).reduce((s, i) => s + (i.value ?? 0), 0))
  const income = sum('income', (i) => i.counted)
  const totals = {
    income,
    unpriced: items.filter((i) => i.kind === 'income' && i.value === null).length,
    interestPaid: sum('interest_paid'),
    disposals: sum('disposal'),
    review: sum('review'),
    deducted: sum('interest_paid', (i) => i.counted),
    accruedOpen: accrual ? positions.filter((p) => p.outcome === 'open').length : 0,
  }
  const caveats: string[] = [
    entity === 'individual'
      ? 'An estimate of the tax on lending income only, not a tax return and not tax advice.'
      : entity === 'corporation'
        ? 'An estimate of the corporate tax on the lending result only, not a tax return and not tax advice.'
        : 'An estimate of the fund-level tax on the lending result and of what passes to the investors; not a tax return and not tax advice.',
    accrual
      ? 'Accrual books: interest of positions closed in the year is counted, apportioned straight-line by time where the position was carried in from an earlier year.'
      : 'Interest counts when a position is closed (all of it withdrawn) in the year; interest still in open positions is not counted.',
  ]
  if (totals.accruedOpen)
    caveats.push(
      `${totals.accruedOpen} position${totals.accruedOpen === 1 ? ' is' : 's are'} still open: interest accrued by 31 December is not in the figures, because the report has no year-end balance. Book it from the protocols' balances.`,
    )
  // only a capped index split counts here; the index-only note has no kind or protocol
  if (report.truncated.some((t) => t.kind && t.protocol))
    caveats.push('Part of the history was capped by the index: interest of the positions concerned is not counted (see the items to review).')
  if (!report.chainReads)
    caveats.push('Index-only report: rewards paid outside the lending venues, network fees and swaps are not in it.')
  if (totals.unpriced) caveats.push(`${totals.unpriced} income item(s) have no price and are not counted.`)

  const cur = CURRENCY[j]
  const R = (...keys: RuleKey[]) => keys.map((k) => ruleId(book, k))
  const counted = items.filter((i) => i.kind === 'income' && i.counted).length
  const steps: TaxStep[] = [
    {
      text: counted
        ? `Lending income counted: ${cash(income, cur)}, from ${counted} ${counted === 1 ? 'item' : 'items'} (interest of positions closed in ${year}${accrual ? ', apportioned by time where carried in from an earlier year' : ''}, and rewards claimed).`
        : `No lending income counted in ${year}: no position was closed with interest, and no reward was claimed.`,
      rules: R('lending_income', accrual ? 'accrual' : 'received_on_withdrawal'),
    },
  ]
  if (totals.accruedOpen)
    steps.push({
      text: `${totals.accruedOpen} position${totals.accruedOpen === 1 ? ' was' : 's were'} still open: the interest accrued in ${totals.accruedOpen === 1 ? 'it' : 'them'} by 31 December belongs to ${year} on the accrual basis, but is not in this figure.`,
      rules: R('accrual_open'),
    })
  let lines: TaxLine[]
  let tax: number
  let taxableIncome = income
  let marginalRate: number
  let investors: InvestorLine[] = []

  if (entity === 'individual' && j === 'de') {
    const other = Math.max(0, profile.otherIncome || 0)
    const joint = !!profile.joint
    const church = profile.churchRate ?? 0
    const other22 = Math.max(0, profile.other22 ?? 0)
    // the Freigrenze looks at all § 22 Nr. 3 income together; below it, none of it is taxed
    const all22 = income + other22
    taxableIncome = all22 < DE_22_3_FREIGRENZE ? 0 : income
    const est = (zvE: number) => (joint ? deIncomeTaxJoint(zvE, year) : deIncomeTax(zvE, year))
    const before = est(other)
    const after = est(other + taxableIncome)
    const incomeTax = after - before
    const soli = round2(deSoli(after, year, joint) - deSoli(before, year, joint))
    const kist = round2(church * incomeTax)
    lines = [
      { label: 'Einkommensteuer (§ 32a EStG)', amount: incomeTax },
      { label: 'Solidaritätszuschlag', amount: soli },
    ]
    if (church) lines.push({ label: `Kirchensteuer (${Math.round(church * 100)} %)`, amount: kist })
    tax = round2(incomeTax + soli + kist)
    const total = (zvE: number) => {
      const t = est(zvE)
      return t * (1 + church) + deSoli(t, year, joint)
    }
    const step = 100
    marginalRate = (total(other + taxableIncome + step) - total(other + taxableIncome)) / step
    steps.push(
      {
        text:
          all22 < DE_22_3_FREIGRENZE
            ? `With the other income of this kind you stated (${cash(other22, cur)}), the year's total is ${cash(round2(all22), cur)}: under € ${DE_22_3_FREIGRENZE}, so none of it is taxed.`
            : `With the other income of this kind you stated (${cash(other22, cur)}), the year's total is ${cash(round2(all22), cur)}: at or over € ${DE_22_3_FREIGRENZE}, so all ${cash(income, cur)} is taxed.`,
        rules: R('threshold'),
      },
      {
        text: `Tax: what ${cash(other + taxableIncome, cur)} of taxable income costs, less what your other ${cash(other, cur)} costs alone${joint ? ' (joint assessment)' : ''} = ${cash(round2(incomeTax + soli + kist), cur)}, Solidaritätszuschlag${church ? ' and church tax' : ''} included.`,
        rules: [],
      },
    )
    if (all22 < DE_22_3_FREIGRENZE)
      caveats.push(
        `Below the € ${DE_22_3_FREIGRENZE} Freigrenze of § 22 Nr. 3 EStG (all such income in the year together): tax-free. At € ${DE_22_3_FREIGRENZE} or more, all of it is taxed.`,
      )
    caveats.push(
      'Lending does not extend the one-year holding period of the lent tokens (BMF, 6 March 2025); disposals after a year stay tax-free under § 23 EStG.',
      'Whether depositing into a pool for a receipt token is itself a swap (Tausch) is not settled; this estimate treats deposits and withdrawals as not taxable.',
      `Tariff ${year}: Grundfreibetrag € ${DE_TARIFF[year]!.g.toLocaleString('de-DE')}. Church tax is not deducted as a Sonderausgabe here.`,
    )
  } else if (entity === 'individual') {
    const other = Math.max(0, profile.otherIncome || 0)
    const status = profile.filingStatus ?? 'single'
    const before = usIncomeTax(other, year, status)
    const after = usIncomeTax(other + income, year, status)
    const federal = round2(after - before)
    // NIIT: MAGI is approximated as taxable income plus the standard deduction
    const std = year === 2025 ? (status === 'mfj' ? 31500 : 15750) : status === 'mfj' ? 32200 : 16100
    const magi = other + std + income
    const over = Math.max(0, magi - US_NIIT[status])
    const niit = round2(US_NIIT.rate * Math.min(income, over))
    lines = [
      { label: 'Federal income tax (ordinary rates)', amount: federal },
      { label: 'Net investment income tax (3.8 %)', amount: niit },
    ]
    tax = round2(federal + niit)
    steps.push(
      { text: `All of it is taxable: there is no exemption limit. It is added to your other taxable income of ${cash(other, cur)}.`, rules: R('threshold') },
      {
        text: `Tax: federal tax on ${cash(other + income, cur)}, less the tax on ${cash(other, cur)} alone = ${cash(federal, cur)}${niit ? `, plus ${cash(niit, cur)} net investment income tax` : ''}.`,
        rules: [],
      },
    )
    marginalRate = usMarginalRate(other + income, year, status) + (over > 0 ? US_NIIT.rate : 0)
    caveats.push(
      'No IRS guidance names DeFi lending; interest is treated as ordinary income when withdrawn. Depositing for a receipt token is treated as not a disposal, which is not settled.',
      'State and local income tax are not included.',
      'Net investment income tax approximates MAGI as your taxable income plus the standard deduction.',
    )
  } else if (entity === 'corporation') {
    // a company's other profit can be a loss: the lending profit then fills it before any tax is due
    const other = Number.isFinite(profile.otherIncome) ? profile.otherIncome : 0
    const net = round2(income - totals.deducted)
    taxableIncome = net
    if (totals.deducted)
      steps.push({
        text: `Interest paid on loans, ${cash(totals.deducted, cur)}, is a business expense and is deducted: the lending profit is ${cash(net, cur)}.`,
        rules: R('interest_paid', 'interest_limit'),
      })
    steps.push({
      text:
        j === 'de'
          ? 'There is no exemption limit: everything a company earns is business income (§ 8 Abs. 2 KStG).'
          : 'There is no exemption limit: all of it is taxed at the corporate rate.',
      rules: R('threshold'),
    })
    const loss = other < 0 ? ` The other profit is a loss of ${cash(-other, cur)}: the lending profit fills it first.` : ''
    if (j === 'de') {
      const H = profile.hebesatz ?? DE_HEBESATZ_DEFAULT
      const b = deCorpTax(other, year, H, 0)
      const a = deCorpTax(other + net, year, H, totals.deducted)
      const kst = round2(a.kst - b.kst)
      const soli = round2(a.soli - b.soli)
      const gewst = round2(a.gewst - b.gewst)
      lines = [
        { label: 'Körperschaftsteuer (15 %, § 23 KStG)', amount: kst },
        { label: 'Solidaritätszuschlag (5.5 % of it)', amount: soli },
        { label: `Gewerbesteuer (3.5 % × Hebesatz ${H} %)`, amount: gewst },
      ]
      tax = round2(kst + soli + gewst)
      const total = (x: number) => {
        const t = deCorpTax(x, year, H, totals.deducted)
        return t.kst + t.soli + t.gewst
      }
      marginalRate = (total(other + net + 100) - total(other + net)) / 100
      steps.push({
        text: `Tax: Körperschaftsteuer, Solidaritätszuschlag and Gewerbesteuer (Hebesatz ${H} %) on a profit of ${cash(round2(other + net), cur)}, less the same on the other profit of ${cash(other, cur)} alone = ${cash(tax, cur)}.${loss}${tax < 0 ? ' A negative figure is tax saved: the interest paid lowers the tax on the other profit.' : ''}`,
        rules: R('entity_tax', 'trade_tax'),
      })
      caveats.push(
        'Gewerbesteuer: a quarter of interest paid above € 200,000 is added back; the report counts only the interest in these wallets toward that, and models no other additions or deductions.',
        'Loss carry-forward (§ 10d EStG) is not modelled: a loss carried in from earlier years would lower the tax.',
        'Whether depositing into a pool for a receipt token is a swap (Tausch) that realizes hidden reserves is not settled; this estimate treats it as not taxable.',
        'Disposals (liquidations, swaps) are taxable for a company whatever the holding period, against book value; they are listed with their proceeds, not computed.',
      )
    } else {
      const rate = US_CORP_RATE[year]!
      const fed = round2(usCorpTax(other + net, year) - usCorpTax(other, year))
      lines = [{ label: `Federal corporate income tax (${Math.round(rate * 100)} %, § 11)`, amount: fed }]
      tax = fed
      marginalRate = (usCorpTax(other + net + 100, year) - usCorpTax(other + net, year)) / 100
      steps.push({
        text: `Tax: ${Math.round(rate * 100)} % of ${cash(round2(other + net), cur)}, less ${Math.round(rate * 100)} % of the other ${cash(other, cur)} alone = ${cash(fed, cur)}.${loss}${tax < 0 ? ' A negative figure is tax saved: the interest paid lowers the tax on the other income.' : ''}`,
        rules: R('entity_tax'),
      })
      caveats.push(
        'No IRS guidance names DeFi lending; interest is treated as ordinary income, accrued. Depositing for a receipt token is treated as not a disposal, which is not settled.',
        'Interest paid is deducted in full: the § 163(j) limit, if the company is not exempt as a small business, is not applied.',
        'State and local income tax, NOL carry-forwards and the corporate AMT are not included.',
        'Disposals (liquidations, swaps) are capital gains or losses against basis; listed with their proceeds, not computed.',
      )
    }
  } else {
    // a fund: no tax at fund level on this income; it passes to the investors
    const net = round2(income - totals.interestPaid)
    taxableIncome = 0
    tax = 0
    marginalRate = 0
    const borrowed = items.some((i) => i.kind === 'interest_paid') || report.positions.some((p) => p.side === 'borrow')
    if (j === 'de') {
      lines = [
        { label: 'Körperschaftsteuer at fund level (§ 6 InvStG)', amount: 0 },
        { label: 'Gewerbesteuer (exempt, § 15 InvStG)', amount: 0 },
      ]
      steps.push(
        {
          text: `No tax at fund level: an investment fund pays Körperschaftsteuer only on German dividends, German real estate income and other German-source income, and lending on decentralized protocols earns none of these. The fund's lending result of ${cash(net, cur)} goes into its net asset value.`,
          rules: R('entity_tax', 'trade_tax'),
        },
        {
          text: 'The investors are taxed instead: on distributions, on the Vorabpauschale for what the fund keeps, and on the gain when they sell their units, with no partial exemption for a fund of crypto assets.',
          rules: R('investors'),
        },
      )
      investors = [
        { label: 'Lending income and rewards', amount: income, note: 'Part of the fund\'s result and net asset value; not taxed at fund level' },
        { label: 'Interest paid on loans', amount: totals.interestPaid, note: 'Lowers the result; no tax effect at fund level' },
        { label: 'Lending result', amount: net, note: 'Reaches investors through distributions, the Vorabpauschale (§ 18 InvStG) and the unit price (§ 19 InvStG); Teilfreistellung 0 %' },
      ]
      caveats.push(
        'Assumes an Investmentfonds under the InvStG (an AIF or UCITS). A fund set up as a partnership (GmbH & Co. KG) is transparent: its partners are taxed, and if it is gewerblich geprägt it owes Gewerbesteuer itself.',
        'Assumes the Gewerbesteuer exemption of § 15 InvStG holds: whether active lending, borrowing and looping are aktive unternehmerische Bewirtschaftung is not settled.',
        'Assumes none of the income is German-source (§ 6 Abs. 2 InvStG); German-source income would be taxed at 15 % at fund level.',
      )
    } else {
      lines = [{ label: 'Federal income tax at the fund (partnership, § 701)', amount: 0 }]
      steps.push(
        {
          text: `No federal income tax at the fund: a partnership passes its income and expenses to its partners. ${cash(income, cur)} of lending income${totals.interestPaid ? ` and ${cash(totals.interestPaid, cur)} of interest paid are` : ' is'} allocated to them.`,
          rules: R('entity_tax'),
        },
        {
          text: `Each partner is taxed on their share at their own rates. Foreign partners${borrowed ? ' and tax-exempt partners' : ''} need a closer look.`,
          rules: R('investors', 'foreign_investors', ...(borrowed ? (['tax_exempt_investors'] as RuleKey[]) : [])),
        },
      )
      investors = [
        { label: 'Lending income and rewards', amount: income, note: 'K-1 box 5 (interest) or box 11 code A (other portfolio income): the character is not settled' },
        { label: 'Interest paid on loans', amount: totals.interestPaid, note: 'K-1 box 13 code H (investment interest) for an investor fund; a trade expense for a trader fund' },
        { label: 'Disposal proceeds', amount: totals.disposals, note: 'Capital gain or loss, K-1 boxes 8 and 9a: needs the basis' },
      ]
      caveats.push(
        'Assumes the fund is a partnership for tax. A fund taxed as a corporation (many offshore feeders) pays corporate tax: estimate it as a company.',
        'No IRS guidance names DeFi lending; interest is treated as ordinary income, accrued. Depositing for a receipt token is treated as not a disposal, which is not settled.',
        'State taxes (composite returns, withholding, entity-level elections) are not included.',
      )
    }
  }

  const net = round2(income - totals.interestPaid)
  return {
    jurisdiction: j,
    entity,
    year,
    currency: CURRENCY[j],
    profile,
    items,
    totals,
    taxableIncome: round2(taxableIncome),
    lines,
    tax,
    effectiveRate: income > 0 ? Math.round((tax / income) * 10000) / 10000 : null,
    marginalRate: Math.round(marginalRate * 10000) / 10000,
    result: { net, afterTax: round2(net - tax) },
    investors,
    caveats,
    sources: entity === 'individual' ? SOURCES[j] : [...SOURCES[book as Exclude<Book, Jurisdiction>], ...SOURCES[j].slice(0, 1)],
    positions,
    steps,
    rules: rulesFor([...steps.flatMap((s) => s.rules), ...positions.flatMap((p) => p.rules), ...items.flatMap((i) => i.rules)]),
  }
}

/**
 * Reads a profile from query parameters: jurisdiction, entity (individual, corporation, fund),
 * income; for a person also joint, church, other22 (de) or status (us); for a German company hebesatz.
 */
export function profileFromQuery(q: { get(key: string): string | null }): TaxProfile | string {
  const j = q.get('jurisdiction') ?? ''
  if (j !== 'de' && j !== 'us') return 'jurisdiction must be de or us'
  const entity = (q.get('entity') || 'individual') as Entity
  if (!ENTITIES.includes(entity)) return 'entity must be individual, corporation or fund'
  const num = (k: string, signed = false) => {
    const s = q.get(k)
    if (s === null || s === '') return 0
    const n = Number(s)
    return Number.isFinite(n) && (signed || n >= 0) && Math.abs(n) < 1e10 ? n : NaN
  }
  if (entity === 'corporation') {
    const otherIncome = num('income', true)
    if (Number.isNaN(otherIncome)) return 'income must be a number'
    if (j === 'us') return { jurisdiction: 'us', entity, otherIncome }
    const h = q.get('hebesatz') ? Number(q.get('hebesatz')) : DE_HEBESATZ_DEFAULT
    if (!Number.isFinite(h) || h < DE_HEBESATZ_MIN || h > 1000) return `hebesatz must be a percentage from ${DE_HEBESATZ_MIN} to 1000`
    return { jurisdiction: 'de', entity, otherIncome, hebesatz: h }
  }
  if (entity === 'fund') return { jurisdiction: j, entity, otherIncome: 0 }
  const otherIncome = num('income')
  const other22 = num('other22')
  if (Number.isNaN(otherIncome) || Number.isNaN(other22)) return 'income and other22 must be non-negative numbers'
  if (j === 'de') {
    const church = num('church')
    if (![0, 8, 9].includes(church)) return 'church must be 0, 8 or 9'
    const joint = q.get('joint') === '1' || q.get('joint') === 'true'
    return { jurisdiction: 'de', otherIncome, joint, churchRate: church / 100, other22 }
  }
  const status = q.get('status') ?? 'single'
  if (status !== 'single' && status !== 'mfj') return 'status must be single or mfj'
  return { jurisdiction: 'us', otherIncome, filingStatus: status }
}
