/**
 * The rule book: every tax rule the estimate applies, as data. A rule says what it is, where it
 * comes from, why it leads to the result (for the holder) and what a tax consultant should check
 * or needs to bring (for the consultant report). `estimate.ts` attaches rule ids to positions and
 * events; nothing in the estimate is decided without naming the rule that decided it.
 *
 * The law behind each entry: docs/tax-rules.md. A change there is a change here.
 */
import type { Jurisdiction } from './estimate.js'

/**
 * How firm a rule is:
 * law        the statute says so
 * guidance   the tax authority says so (BMF letter, IRS notice), not a court
 * unsettled  no rule or guidance decides it; the estimate picks a reading and says which
 * method      how this report computes something (a convention, not a legal rule)
 * data       not a tax rule: the records are incomplete or look wrong
 */
export type Certainty = 'law' | 'guidance' | 'unsettled' | 'method' | 'data'

export const CERTAINTY_LABEL: Record<Certainty, string> = {
  law: 'statute',
  guidance: 'official guidance',
  unsettled: 'not settled',
  method: 'method of this report',
  data: 'data',
}

export type RuleKey =
  | 'lending_income'
  | 'received_on_withdrawal'
  | 'threshold'
  | 'principal'
  | 'receipt_token'
  | 'interest_paid'
  | 'no_yield'
  | 'price_move'
  | 'open_position'
  | 'reward'
  | 'liquidation'
  | 'swap'
  | 'history_incomplete'
  | 'status_unknown'
  | 'implausible'
  | 'unpriced'

export interface TaxRule {
  /** `<jurisdiction>.<key>` */
  id: string
  key: RuleKey
  title: string
  /** the citation, short: '§ 22 Nr. 3 EStG' */
  basis: string
  url?: string
  certainty: Certainty
  /** for the holder: why this leads to the result */
  why: string
  /** for the tax consultant: what to check, and what the report cannot know */
  consultant: string
}

type Text = Omit<TaxRule, 'id' | 'key'>

const BMF = 'https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2025-03-06-einzelfragen-kryptowerte-bmf-schreiben.html'
const ESTG22 = 'https://www.gesetze-im-internet.de/estg/__22.html'
const ESTG23 = 'https://www.gesetze-im-internet.de/estg/__23.html'
const IRS_FAQ = 'https://www.irs.gov/individuals/international-taxpayers/frequently-asked-questions-on-virtual-currency-transactions'

/** Rules that are about the records, not the law: the same in every jurisdiction. */
const DATA: Record<'history_incomplete' | 'status_unknown' | 'implausible' | 'unpriced', Text> = {
  history_incomplete: {
    title: 'History incomplete',
    basis: 'Records',
    certainty: 'data',
    why: 'The position was closed in the year, but not all of its deposits are on record: it was opened before the history the index holds, or the index capped it. Without them the interest in the withdrawal cannot be told from the principal.',
    consultant: 'Interest not computed. Positions carried in from an earlier year are given their opening balance where the index holds their history; this one\'s history starts before that. Needs the earlier deposits from the holder\'s own records to split the withdrawal into principal and interest.',
  },
  status_unknown: {
    title: 'Open or closed: not known',
    basis: 'Records',
    certainty: 'data',
    why: 'The report cannot tell whether this position is closed: either it could not read what the wallet holds now, or the index does not list the position while fewer tokens came out than went in (a deposit too recent to be listed, or a loss). Interest is only computed for closed positions.',
    consultant: 'Nothing counted. Confirm with the holder whether the position was fully withdrawn in the year; if it was and less came out than went in, the difference is a loss, not income.',
  },
  implausible: {
    title: 'Amounts do not add up',
    basis: 'Records',
    certainty: 'data',
    why: 'The interest this position would show is not believable as interest (an amount the chain could not settle, or more than 100 % a year). An event is likely recorded with a wrong amount, so nothing is counted.',
    consultant: 'Not counted. Check the position\'s events against the block explorer (transaction hashes are listed) before relying on any figure for it.',
  },
  unpriced: {
    title: 'No price at the time',
    basis: 'Records',
    certainty: 'data',
    why: 'No market price was found for this token at the time of the event, so it has no value in the report currency and is not counted.',
    consultant: 'Not counted. Needs a value at the time of receipt from another source.',
  },
}

const RULES: Record<Jurisdiction, Record<RuleKey, Text>> = {
  de: {
    lending_income: {
      title: 'Lending interest is other income',
      basis: '§ 22 Nr. 3 EStG; BMF, 6 March 2025',
      url: BMF,
      certainty: 'guidance',
      why: 'What you earn by lending tokens is "sonstige Einkünfte": income from a service, in euros at its value when you received it. It is taxed at your personal income tax rate, not at the flat 25 % for bank interest.',
      consultant: 'Treated as Einkünfte aus sonstigen Leistungen (§ 22 Nr. 3 EStG), not as Kapitalvermögen (§ 20 EStG). Interest is computed in tokens as withdrawn − deposited over the life of the position.',
    },
    received_on_withdrawal: {
      title: 'Counted when withdrawn',
      basis: '§ 11 EStG (Zufluss); no specific guidance for pool lending',
      certainty: 'method',
      why: 'Interest in a lending pool builds up inside the position. The report counts it when it reaches your wallet, on the withdrawal that closes the position, valued at the average price of that position\'s withdrawals in the year.',
      consultant: 'Zufluss is assumed at withdrawal, on the last withdrawal of a position closed in the year. If accrual inside the pool is seen as Zufluss, the income shifts between years. Value: average price of the position\'s withdrawals, hourly market data.',
    },
    threshold: {
      title: '€ 256 exemption limit (Freigrenze)',
      basis: '§ 22 Nr. 3 Satz 2 EStG',
      url: ESTG22,
      certainty: 'law',
      why: 'Income of this kind is tax-free if all of it in the year stays under € 256. It is a limit, not an allowance: at € 256 or more, the whole amount is taxed, not only the part above.',
      consultant: 'The Freigrenze covers all § 22 Nr. 3 income of the year together (staking, other lending, referral rewards, other wallets). The report knows only these wallets; the figure entered for other such income is the holder\'s.',
    },
    principal: {
      title: 'Moving your own tokens is not income',
      basis: 'General principle',
      certainty: 'law',
      why: 'Depositing, withdrawing what you deposited, borrowing and repaying what you borrowed do not make you richer or poorer: only the interest does.',
      consultant: 'Deposits, withdrawals of principal, borrowings and repayments of principal are not treated as taxable events.',
    },
    receipt_token: {
      title: 'Deposit for a share token: not treated as a swap',
      basis: 'No statute or BMF position',
      certainty: 'unsettled',
      why: 'Some pools hand you a share or receipt token for your deposit. Whether that exchange is itself a sale of your tokens (a "Tausch") is debated. This report treats it as not a sale.',
      consultant: 'Open question: if the deposit into a share-token pool is a Tausch, deposit and withdrawal are private disposals under § 23 EStG (relevant for tokens held a year or less), and the interest would be part of the gain instead. The report takes the other reading.',
    },
    interest_paid: {
      title: 'Interest you paid is a cost, not deducted here',
      basis: '§ 9 EStG (Werbungskosten)',
      certainty: 'law',
      why: 'Interest on a loan lowers your tax only if the loan paid for something that earns taxable income. The report cannot see what the borrowed tokens were used for, so it lists the interest and deducts nothing.',
      consultant: 'Interest paid = repaid − borrowed, in tokens, valued at the average price of the repayments. Deductible only as Werbungskosten of the income the loan financed: establish the use of the borrowed funds.',
    },
    no_yield: {
      title: 'Nothing earned',
      basis: 'No taxable event',
      certainty: 'law',
      why: 'You took out exactly the tokens you put in. No interest was paid, so there is no income from this position.',
      consultant: 'Tokens out equal tokens in: no income. Typical for collateral in a market that pays no supply interest.',
    },
    price_move: {
      title: 'A price change while deposited is not a gain or loss',
      basis: '§ 23 EStG; BMF, 6 March 2025',
      url: ESTG23,
      certainty: 'guidance',
      why: 'The value of your tokens may have gone up or down while they were deposited. That only matters for tax when you sell or swap them. Lending them does not restart or extend the one-year holding period.',
      consultant: 'No disposal on deposit or withdrawal. Lending does not extend the holding period (BMF 2025, as 2022); a later sale is judged under § 23 EStG from the original acquisition date, which the report does not have.',
    },
    open_position: {
      title: 'Still open: interest not yet counted',
      basis: '§ 11 EStG (Zufluss)',
      certainty: 'method',
      why: 'The position was still open at the end of the report. Interest that has built up inside it has not reached your wallet, so it is not counted this year.',
      consultant: 'Accrued, unwithdrawn interest is not counted (see "Counted when withdrawn"). It will be counted in the year the position is closed; partial withdrawals from an open position are treated as principal.',
    },
    reward: {
      title: 'Claimed rewards are other income',
      basis: '§ 22 Nr. 3 EStG; BMF, 6 March 2025',
      url: BMF,
      certainty: 'guidance',
      why: 'Reward tokens you claim are income at their value in euros when you received them, and count toward the same € 256 limit as lending interest.',
      consultant: 'Valued at the market price at the time of the claim. The claimed tokens start their own holding period at that value.',
    },
    liquidation: {
      title: 'Liquidation: your collateral was sold',
      basis: '§ 23 EStG',
      url: ESTG23,
      certainty: 'law',
      why: 'In a liquidation your collateral is sold to repay your loan. That is a sale of the tokens: taxable if you had held them for a year or less, on the gain over what you paid for them.',
      consultant: 'Private Veräußerungsgeschäft. The report gives the proceeds (value of the collateral seized) only: needs acquisition date and cost. € 1,000 Freigrenze for all § 23 gains of the year (since 2024).',
    },
    swap: {
      title: 'Swap: the token given away was sold',
      basis: '§ 23 EStG',
      url: ESTG23,
      certainty: 'law',
      why: 'Swapping one token for another counts as selling the first: taxable if you had held it for a year or less, on the gain over what you paid for it.',
      consultant: 'Private Veräußerungsgeschäft (Tausch). The report gives the proceeds only: needs acquisition date and cost. € 1,000 Freigrenze for all § 23 gains of the year (since 2024).',
    },
    ...DATA,
  },
  us: {
    lending_income: {
      title: 'Lending interest is ordinary income',
      basis: 'IRS Notice 2014-21; digital asset FAQs',
      url: IRS_FAQ,
      certainty: 'unsettled',
      why: 'Crypto you receive as income is income at its dollar value when received. No IRS guidance names DeFi lending; the report treats what you earn as ordinary income, taxed at your regular rates.',
      consultant: 'No guidance specific to DeFi lending. Treated as ordinary income at fair market value when received (Schedule 1, or Schedule B where characterized as interest). Interest is computed in tokens as withdrawn − deposited over the life of the position.',
    },
    received_on_withdrawal: {
      title: 'Counted when withdrawn',
      basis: 'Cash method; no specific guidance for pool lending',
      certainty: 'method',
      why: 'Interest in a lending pool builds up inside the position. The report counts it when it reaches your wallet, on the withdrawal that closes the position, valued at the average price of that position\'s withdrawals in the year.',
      consultant: 'Receipt is assumed at withdrawal, on the last withdrawal of a position closed in the year. If accrual inside the pool is constructive receipt, the income shifts between years. Value: average price of the position\'s withdrawals, hourly market data.',
    },
    threshold: {
      title: 'No exemption limit',
      basis: 'IRC § 61',
      certainty: 'law',
      why: 'There is no minimum: every dollar of this income is taxable, on top of your other income.',
      consultant: 'Added in full to taxable income. Net investment income tax (IRC § 1411) is estimated from the stated taxable income plus the standard deduction as a proxy for MAGI.',
    },
    principal: {
      title: 'Moving your own tokens is not income',
      basis: 'General principle',
      certainty: 'law',
      why: 'Depositing, withdrawing what you deposited, borrowing and repaying what you borrowed do not make you richer or poorer: only the interest does.',
      consultant: 'Deposits, withdrawals of principal, borrowings and repayments of principal are not treated as taxable events.',
    },
    receipt_token: {
      title: 'Deposit for a share token: not treated as a disposal',
      basis: 'No IRS guidance',
      certainty: 'unsettled',
      why: 'Some pools hand you a share or receipt token for your deposit. Whether that exchange is itself a sale of your tokens is not settled. This report treats it as not a sale.',
      consultant: 'Open question: if the deposit into a share-token pool is a disposal, deposit and withdrawal are reportable on Form 8949, and the yield would be capital gain instead of ordinary income. The report takes the other reading.',
    },
    interest_paid: {
      title: 'Interest you paid is a cost, not deducted here',
      basis: 'IRC § 163(d); Form 4952',
      certainty: 'law',
      why: 'Interest on a loan may be deductible as investment interest, but only if you itemize and only against investment income. The report lists it and deducts nothing.',
      consultant: 'Interest paid = repaid − borrowed, in tokens, valued at the average price of the repayments. Possibly investment interest expense (Form 4952) depending on the use of the borrowed funds; itemizers only.',
    },
    no_yield: {
      title: 'Nothing earned',
      basis: 'No taxable event',
      certainty: 'law',
      why: 'You took out exactly the tokens you put in. No interest was paid, so there is no income from this position.',
      consultant: 'Tokens out equal tokens in: no income. Typical for collateral in a market that pays no supply interest.',
    },
    price_move: {
      title: 'A price change while deposited is not a gain or loss',
      basis: 'IRS Notice 2014-21 (property; realization on disposal)',
      url: IRS_FAQ,
      certainty: 'guidance',
      why: 'The value of your tokens may have gone up or down while they were deposited. That only matters for tax when you sell or swap them.',
      consultant: 'No disposal on deposit or withdrawal (subject to the share-token question). Basis and holding period carry over; the report does not have them.',
    },
    open_position: {
      title: 'Still open: interest not yet counted',
      basis: 'Cash method',
      certainty: 'method',
      why: 'The position was still open at the end of the report. Interest that has built up inside it has not reached your wallet, so it is not counted this year.',
      consultant: 'Accrued, unwithdrawn interest is not counted (see "Counted when withdrawn"). It will be counted in the year the position is closed; partial withdrawals from an open position are treated as principal.',
    },
    reward: {
      title: 'Claimed rewards are ordinary income',
      basis: 'IRS Notice 2014-21; digital asset FAQs',
      url: IRS_FAQ,
      certainty: 'guidance',
      why: 'Reward tokens you claim are income at their dollar value when you received them.',
      consultant: 'Ordinary income at fair market value at the time of the claim, which becomes the basis of the claimed tokens.',
    },
    liquidation: {
      title: 'Liquidation: your collateral was sold',
      basis: 'IRC § 1001; Form 8949',
      certainty: 'law',
      why: 'In a liquidation your collateral is sold to repay your loan. That is a sale of the tokens: a capital gain or loss against what you paid for them.',
      consultant: 'Disposal. The report gives the proceeds (value of the collateral seized) only: needs basis and acquisition date for Form 8949 / Schedule D.',
    },
    swap: {
      title: 'Swap: the token given away was sold',
      basis: 'IRC § 1001; Form 8949',
      certainty: 'law',
      why: 'Swapping one token for another counts as selling the first: a capital gain or loss against what you paid for it.',
      consultant: 'Disposal. The report gives the proceeds only: needs basis and acquisition date for Form 8949 / Schedule D.',
    },
    ...DATA,
  },
}

export const ruleId = (j: Jurisdiction, key: RuleKey) => `${j}.${key}`

export function ruleOf(j: Jurisdiction, key: RuleKey): TaxRule {
  return { id: ruleId(j, key), key, ...RULES[j][key] }
}

/** The rules behind a set of ids, each once, in the order first named. */
export function rulesFor(ids: Iterable<string>): TaxRule[] {
  const out = new Map<string, TaxRule>()
  for (const id of ids) {
    const [j, key] = id.split('.') as [Jurisdiction, RuleKey]
    if (!out.has(id) && RULES[j]?.[key]) out.set(id, ruleOf(j, key))
  }
  return [...out.values()]
}

export const allRules = (j: Jurisdiction): TaxRule[] => (Object.keys(RULES[j]) as RuleKey[]).map((k) => ruleOf(j, k))
