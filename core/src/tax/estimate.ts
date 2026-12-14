/**
 * A tax estimate for the lending side of a report: what the year's lending income adds to the
 * holder's income tax, for Germany or the United States. It is an estimate, not a return:
 * the report has no cost basis, no other income and no other deductions, so the caller states
 * the income the rest of the return already has, and gains on disposals are listed, not
 * computed. The rules and their sources: docs/tax-rules.md.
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
  type FilingStatus,
} from './rates.js'
import { ruleId, rulesFor, type RuleKey, type TaxRule } from './rules.js'

export type Jurisdiction = 'de' | 'us'

export interface TaxProfile {
  jurisdiction: Jurisdiction
  /**
   * DE: zu versteuerndes Einkommen from everything else (EUR).
   * US: taxable income from everything else, after deductions (USD).
   */
  otherIncome: number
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

export interface TaxEstimate {
  jurisdiction: Jurisdiction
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
  }
  /** income after any allowance or threshold: what the tax below is charged on */
  taxableIncome: number
  lines: TaxLine[]
  /** the extra tax the lending income causes */
  tax: number
  /** tax / income */
  effectiveRate: number | null
  /** the rate on the next unit of income */
  marginalRate: number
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

const SOURCES: Record<Jurisdiction, { title: string; url: string }[]> = {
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

/** What the report's events mean for tax, independent of the rate tables. */
export function taxItems(report: Report, j: Jurisdiction): TaxItem[] {
  const items: TaxItem[] = []
  const de = j === 'de'
  const R = (...keys: RuleKey[]) => keys.map((k) => ruleId(j, k))
  for (const p of report.positions) {
    const own = rowsOf(p, report.rows)
    const base = { venue: p.venue, market: p.market, symbol: p.symbol, date: lastOut(own), ref: positionRef(p) }
    const isSupply = p.side !== 'borrow'
    if (p.interest !== null && Number(p.interest) !== 0) {
      const v = interestValue(p)
      const bad = implausible(p, own, report.year)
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
          kind: 'income',
          counted: v !== null && v > 0,
          amount: p.interest,
          value: v,
          treatment: de
            ? 'Lending income, § 22 Nr. 3 EStG, valued when received (withdrawal)'
            : 'Interest: ordinary income, valued when received (withdrawal)',
          rules: v === null ? R('unpriced', 'lending_income') : R('lending_income', 'received_on_withdrawal', 'threshold', 'principal', ...(p.side === 'share' ? (['receipt_token'] as RuleKey[]) : [])),
        })
      } else {
        items.push({
          ...base,
          kind: 'interest_paid',
          counted: false,
          amount: p.interest,
          value: v,
          treatment: de
            ? 'Interest paid on a loan: deductible only as Werbungskosten of the income it financed; not deducted here'
            : 'Interest paid: investment interest (Form 4952) only if you itemize; not deducted here',
          rules: R('interest_paid', 'principal'),
        })
      }
    } else if (p.status === 'closed' && p.out.amount !== '0' && p.interest === null && isSupply && !own.some((r) => r.type === 'liquidation')) {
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
  for (const r of report.rows) {
    const base = { date: r.time, venue: r.venue, market: r.market, symbol: r.symbol || r.asset.slice(0, 6), amount: r.amount, value: r.value, ref: null }
    if (r.type === 'claim')
      items.push({
        ...base,
        kind: 'income',
        counted: r.value !== null && r.value > 0,
        treatment: de ? 'Reward claimed: § 22 Nr. 3 EStG at its value when received' : 'Reward claimed: ordinary income at its value when received',
        rules: r.value === null ? R('unpriced', 'reward') : R('reward', 'threshold'),
      })
    else if (r.type === 'liquidation')
      items.push({
        ...base,
        kind: 'disposal',
        counted: false,
        treatment: de
          ? 'Collateral sold in a liquidation: a private disposal (§ 23 EStG); taxable gain only if acquired within a year; needs the cost basis'
          : 'Collateral sold in a liquidation: a disposal; capital gain or loss against your cost basis (Form 8949)',
        rules: R('liquidation'),
      })
    else if (r.type === 'swap_out')
      items.push({
        ...base,
        kind: 'disposal',
        counted: false,
        treatment: de ? 'Token swapped away: a private disposal (§ 23 EStG); needs the cost basis' : 'Token swapped away: a disposal; needs the cost basis',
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
export function positionRulings(report: Report, j: Jurisdiction, items: TaxItem[] = taxItems(report, j)): PositionRuling[] {
  const cur = report.currency.toUpperCase()
  const R = (...keys: RuleKey[]) => keys.map((k) => ruleId(j, k))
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
    const liquidated = rowsOf(p, report.rows).some((r) => r.type === 'liquidation')
    let outcome: Outcome
    let summary: string
    let rules: string[]
    if (item) {
      rules = item.rules
      if (item.kind === 'income') {
        outcome = 'income'
        facts.push(
          `Interest earned: ${tok(p.out.amount, p.symbol)} − ${tok(p.in.amount, p.symbol)}${minus} = ${tok(item.amount, p.symbol)}`,
          item.value === null
            ? 'Value: no price for the withdrawals, so no value'
            : `Value: ${tok(item.amount, p.symbol)} at the average price of the withdrawals = ${cash(item.value, cur)}`,
        )
        summary = item.counted ? `${cash(item.value, cur)} of lending income, counted` : 'Lending income without a price: not counted'
      } else if (item.kind === 'interest_paid') {
        outcome = 'cost'
        facts.push(
          `Interest paid: ${tok(p.out.amount, p.symbol)} − ${tok(p.in.amount, p.symbol)}${minus} = ${tok(item.amount, p.symbol)}`,
          `Value: at the average price of the repayments = ${cash(item.value, cur)}`,
        )
        summary = `${cash(item.value, cur)} of interest paid: a cost, listed and not deducted`
      } else {
        outcome = 'review'
        summary = item.rules[0] === ruleId(j, 'implausible') ? 'The amounts do not add up: not counted, needs a check' : 'Interest not known: its deposits are not all on record'
      }
    } else if (liquidated) {
      outcome = 'review'
      rules = R('liquidation', 'principal')
      facts.push('Part of the position was seized in a liquidation: see the liquidation among the single events')
      summary = 'Liquidated: the collateral sold is a disposal, listed separately'
    } else if (p.status === 'open') {
      outcome = 'open'
      rules = R('open_position', 'principal')
      summary = 'Still open: nothing counted this year'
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
  const err = taxEstimateError(report, j)
  if (err) throw new Error(err)
  const year = report.year
  const items = taxItems(report, j)
  const positions = positionRulings(report, j, items)
  const sum = (k: ItemKind, pred: (i: TaxItem) => boolean = () => true) =>
    round2(items.filter((i) => i.kind === k && pred(i)).reduce((s, i) => s + (i.value ?? 0), 0))
  const income = sum('income', (i) => i.counted)
  const totals = {
    income,
    unpriced: items.filter((i) => i.kind === 'income' && i.value === null).length,
    interestPaid: sum('interest_paid'),
    disposals: sum('disposal'),
    review: sum('review'),
  }
  const other = Math.max(0, profile.otherIncome || 0)
  const caveats: string[] = [
    'An estimate of the tax on lending income only, not a tax return and not tax advice.',
    'Interest counts when a position is closed (all of it withdrawn) in the year; interest still in open positions is not counted.',
  ]
  // only a capped index split counts here; the index-only note has no kind or protocol
  if (report.truncated.some((t) => t.kind && t.protocol))
    caveats.push('Part of the history was capped by the index: interest of the positions concerned is not counted (see the items to review).')
  if (!report.chainReads)
    caveats.push('Index-only report: rewards paid outside the lending venues, network fees and swaps are not in it.')
  if (totals.unpriced) caveats.push(`${totals.unpriced} income item(s) have no price and are not counted.`)

  const cur = CURRENCY[j]
  const R = (...keys: RuleKey[]) => keys.map((k) => ruleId(j, k))
  const counted = items.filter((i) => i.kind === 'income' && i.counted).length
  const steps: TaxStep[] = [
    {
      text: counted
        ? `Lending income counted: ${cash(income, cur)}, from ${counted} ${counted === 1 ? 'item' : 'items'} (interest of positions closed in ${year}, and rewards claimed).`
        : `No lending income counted in ${year}: no position was closed with interest, and no reward was claimed.`,
      rules: R('lending_income', 'received_on_withdrawal'),
    },
  ]
  let lines: TaxLine[]
  let tax: number
  let taxableIncome = income
  let marginalRate: number

  if (j === 'de') {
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
  } else {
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
  }

  return {
    jurisdiction: j,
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
    caveats,
    sources: SOURCES[j],
    positions,
    steps,
    rules: rulesFor([...steps.flatMap((s) => s.rules), ...positions.flatMap((p) => p.rules), ...items.flatMap((i) => i.rules)]),
  }
}

/** Reads a profile from query parameters: jurisdiction, income, joint, church, other22, status. */
export function profileFromQuery(q: { get(key: string): string | null }): TaxProfile | string {
  const j = q.get('jurisdiction') ?? ''
  if (j !== 'de' && j !== 'us') return 'jurisdiction must be de or us'
  const num = (k: string) => {
    const s = q.get(k)
    if (s === null || s === '') return 0
    const n = Number(s)
    return Number.isFinite(n) && n >= 0 && n < 1e10 ? n : NaN
  }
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
