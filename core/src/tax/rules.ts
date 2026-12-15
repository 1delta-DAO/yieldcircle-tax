/**
 * The rule book: every tax rule the estimate applies, as data. A rule says what it is, where it
 * comes from, why it leads to the result (for the holder) and what a tax consultant should check
 * or needs to bring (for the consultant report). `estimate.ts` attaches rule ids to positions and
 * events; nothing in the estimate is decided without naming the rule that decided it.
 *
 * The law behind each entry: docs/tax-rules.md. A change there is a change here.
 */
import type { Entity, Jurisdiction } from './estimate.js'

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
  // companies and funds
  | 'accrual'
  | 'accrual_open'
  | 'entity_tax'
  | 'trade_tax'
  | 'interest_limit'
  | 'investors'
  | 'foreign_investors'
  | 'tax_exempt_investors'

/**
 * A rule book: one per jurisdiction and kind of taxpayer. A person's books keep the plain
 * jurisdiction as their name ('de', 'us'), so their rule ids are unchanged.
 */
export type Book = Jurisdiction | `${Jurisdiction}-corp` | `${Jurisdiction}-fund`

export const bookOf = (j: Jurisdiction, entity: Entity = 'individual'): Book =>
  entity === 'corporation' ? `${j}-corp` : entity === 'fund' ? `${j}-fund` : j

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

/** Texts the same for every company and fund book. */
const ENTITY_COMMON: Partial<Record<RuleKey, Text>> = {
  principal: {
    title: 'Moving its own tokens is not income',
    basis: 'General principle',
    certainty: 'law',
    why: 'Depositing, withdrawing what was deposited, borrowing and repaying what was borrowed do not make the holder richer or poorer: only the interest does.',
    consultant: 'Deposits, withdrawals of principal, borrowings and repayments of principal are not treated as taxable events (subject to the share-token question).',
  },
  no_yield: {
    title: 'Nothing earned',
    basis: 'No taxable event',
    certainty: 'law',
    why: 'Exactly the tokens deposited came out. No interest was paid, so there is no income from this position.',
    consultant: 'Tokens out equal tokens in: no income. Typical for collateral in a market that pays no supply interest.',
  },
  ...DATA,
}

const RULES: Record<Book, Partial<Record<RuleKey, Text>>> = {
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
  'de-corp': {
    ...ENTITY_COMMON,
    lending_income: {
      title: 'Lending interest is business income',
      basis: '§ 8 Abs. 1, 2 KStG; BMF, 6 March 2025',
      url: BMF,
      certainty: 'law',
      why: 'A German company has no private sphere: everything it earns is business income, lending interest included. It is part of the year\'s profit, valued in euros, and taxed with Körperschaftsteuer and Gewerbesteuer.',
      consultant: 'Betriebseinnahme of a Kapitalgesellschaft (§ 8 Abs. 2 KStG); § 22 Nr. 3 EStG and its Freigrenze do not apply. Interest is computed in tokens as withdrawn − deposited over the life of the position and booked pro rata temporis (see "Booked as it accrues").',
    },
    accrual: {
      title: 'Booked as it accrues',
      basis: '§§ 4 Abs. 1, 5 Abs. 1 EStG, § 8 Abs. 1 KStG; § 252 Abs. 1 Nr. 4, 5 HGB',
      certainty: 'method',
      why: 'A company keeps accounts on the accrual basis: interest belongs to the year it is earned in, not the year it is withdrawn. For a position carried in from an earlier year, the report spreads its interest evenly over the time it was open and counts the part that falls in this year.',
      consultant: 'Interest of a position carried in is apportioned straight-line by time (start of the position to its closing withdrawal); the earlier share should already be in the prior year\'s accounts as accrued interest, so reconcile with them. Variable rates make the true split differ. Value: average price of the position\'s withdrawals in the year.',
    },
    accrual_open: {
      title: 'Open at year end: accrued interest not computed',
      basis: '§ 252 Abs. 1 Nr. 5 HGB (Periodenabgrenzung)',
      certainty: 'data',
      why: 'The position was still open on 31 December. On the accrual basis the interest it had earned by then is this year\'s income, but the report has no balance at the year\'s end, so that interest is not in the figure.',
      consultant: 'Book the accrued interest from the protocol\'s balance on 31 December (balance less principal deposited), valued at the closing rate. Not in the estimate: the profit shown is too low by that amount.',
    },
    threshold: {
      title: 'No exemption limit',
      basis: '§ 8 Abs. 2 KStG',
      certainty: 'law',
      why: 'The € 256 limit for private lending income does not apply to a company: every euro of lending income is part of its profit.',
      consultant: '§ 22 Nr. 3 EStG is subsidiary and does not reach business income. No Gewerbesteuer Freibetrag for a Kapitalgesellschaft (§ 11 Abs. 1 Satz 3 GewStG covers natural persons and partnerships only).',
    },
    receipt_token: {
      title: 'Deposit for a share token: not treated as a swap',
      basis: 'No statute or BMF position',
      certainty: 'unsettled',
      why: 'Some pools hand out a share or receipt token for a deposit. Whether that exchange is a swap (Tausch) that realizes the hidden reserves in the tokens is debated. This report treats it as not a swap.',
      consultant: 'Open question: if it is a Tausch, the deposit realizes the difference between book value and market value (§ 6 Abs. 6 EStG) and the share token is booked at that value; its yield would then be realized on redemption (Realisationsprinzip) instead of accrued. The report takes the other reading.',
    },
    interest_paid: {
      title: 'Interest paid is a business expense: deducted',
      basis: '§ 4 Abs. 4 EStG, § 8 Abs. 1 KStG',
      certainty: 'law',
      why: 'Interest the company pays on its loans lowers its profit. The report deducts it from the lending income before working out the tax.',
      consultant: 'Betriebsausgabe. Interest paid = repaid − borrowed, in tokens, valued at the average price of the repayments, apportioned by time like income. For Gewerbesteuer a quarter of financing costs above € 200,000 is added back (§ 8 Nr. 1 GewStG); the report counts only the interest in these wallets toward that.',
    },
    interest_limit: {
      title: 'Interest barrier (Zinsschranke)',
      basis: '§ 4h EStG, § 8a KStG',
      certainty: 'unsettled',
      why: 'Net interest expense of more than € 3 million a year is deductible only up to 30 % of EBITDA. Below that, all of it is deductible, as assumed here.',
      consultant: 'Freigrenze € 3 million of net interest expense (§ 4h Abs. 2 Satz 1 Buchst. a EStG). Whether fees on token loans (Sachdarlehen) are Zinsaufwendungen within § 4h Abs. 3 EStG is not settled; it matters only for large borrowing.',
    },
    price_move: {
      title: 'A price change while deposited is not booked as a gain',
      basis: '§ 6 Abs. 1 Nr. 2 EStG; § 252 Abs. 1 Nr. 4 HGB',
      certainty: 'law',
      why: 'Deposited tokens stay at their cost in the books. A rise in value is not income until they are sold; a fall may be written down only if it is expected to last.',
      consultant: 'No realization on deposit or withdrawal (subject to the share-token question). Teilwertabschreibung only for a voraussichtlich dauernde Wertminderung (§ 6 Abs. 1 Nr. 2 Satz 2 EStG); under HGB the lower of cost or market for current assets. Book values are not in this report.',
    },
    reward: {
      title: 'Claimed rewards are business income',
      basis: '§ 8 Abs. 2 KStG; BMF, 6 March 2025',
      url: BMF,
      certainty: 'guidance',
      why: 'Reward tokens the company claims are income at their value in euros when received; that value is also their cost in the books.',
      consultant: 'Betriebseinnahme at the market price at the time of the claim; it is the Anschaffungskosten of the reward tokens.',
    },
    liquidation: {
      title: 'Liquidation: collateral sold',
      basis: '§ 8 Abs. 2 KStG; § 4 Abs. 1 EStG',
      certainty: 'law',
      why: 'In a liquidation collateral is sold to repay the loan. For a company every sale counts, however long it held the tokens: the gain or loss against book value is part of the profit.',
      consultant: 'Realization of the collateral: proceeds − book value, with no holding-period exemption for business assets. The report gives the proceeds only; book values are needed. The liquidation penalty is a business expense.',
    },
    swap: {
      title: 'Swap: the token given away was sold',
      basis: '§ 8 Abs. 2 KStG; § 6 Abs. 6 EStG',
      certainty: 'law',
      why: 'Swapping one token for another is a sale of the first. For a company the gain or loss against book value is part of the profit, however long it held the token.',
      consultant: 'Tausch: proceeds (market value of what was received) − book value. The report gives the proceeds only; book values are needed.',
    },
    entity_tax: {
      title: 'Körperschaftsteuer, Soli and Gewerbesteuer',
      basis: '§ 23 Abs. 1 KStG; SolZG 1995 §§ 3, 4; §§ 11, 16 GewStG',
      url: 'https://www.gesetze-im-internet.de/kstg_1977/__23.html',
      certainty: 'law',
      why: 'A company pays 15 % Körperschaftsteuer on its profit, 5.5 % Solidaritätszuschlag on that, and Gewerbesteuer of 3.5 % times its municipality\'s Hebesatz: about 30 % in all at a Hebesatz of 400 %.',
      consultant: 'Tax on (other profit + lending profit) less tax on the other profit alone. Loss carry-forward (§ 10d EStG, Mindestbesteuerung) and Gewerbesteuer adjustments other than the add-back of interest are not modelled. Körperschaftsteuer falls to 14 % in 2028 and by a point a year to 10 % in 2032.',
    },
    trade_tax: {
      title: 'Gewerbesteuer at the stated Hebesatz',
      basis: '§§ 7, 8 Nr. 1, 11, 16 GewStG',
      url: 'https://www.gesetze-im-internet.de/gewstg/__11.html',
      certainty: 'law',
      why: 'Gewerbesteuer depends on where the company is seated: 3.5 % of its trade income times that municipality\'s Hebesatz, which is at least 200 %.',
      consultant: 'Gewerbeertrag rounded down to full € 100; no Freibetrag for a Kapitalgesellschaft. The erweiterte Kürzung (§ 9 Nr. 1 Satz 2 GewStG) is for real estate and does not apply. Gewerbesteuer is not deductible (§ 4 Abs. 5b EStG).',
    },
  },
  'us-corp': {
    ...ENTITY_COMMON,
    lending_income: {
      title: 'Lending interest is ordinary income',
      basis: 'IRC §§ 61, 11; IRS Notice 2014-21',
      url: IRS_FAQ,
      certainty: 'unsettled',
      why: 'A corporation is taxed on all its income at one rate. No IRS guidance names DeFi lending; the report treats what the company earns as ordinary income at its dollar value.',
      consultant: 'Gross income (§ 61) at fair market value; whether it is interest is not settled for pool lending. Interest is computed in tokens as withdrawn − deposited over the life of the position and accrued (see "Accrued over the year").',
    },
    accrual: {
      title: 'Accrued over the year',
      basis: 'IRC §§ 446, 448, 451',
      certainty: 'method',
      why: 'A corporation of any size generally uses the accrual method: interest belongs to the year it is earned in, not the year it is withdrawn. For a position carried in from an earlier year, the report spreads its interest evenly over the time it was open and counts the part that falls in this year.',
      consultant: 'C corporations must use the accrual method unless the § 448(c) gross receipts test exempts them. Interest of a position carried in is apportioned straight-line by time; the earlier share should be in the prior year\'s return. § 451(b) may require following the applicable financial statement. Value: average price of the position\'s withdrawals.',
    },
    accrual_open: {
      title: 'Open at year end: accrued interest not computed',
      basis: 'IRC § 451 (all events test)',
      certainty: 'data',
      why: 'The position was still open on 31 December. On the accrual method the interest it had earned by then is this year\'s income, but the report has no balance at the year\'s end, so that interest is not in the figure.',
      consultant: 'Accrue the interest from the protocol\'s balance on 31 December (balance less principal deposited), at fair market value. Not in the estimate: the income shown is too low by that amount.',
    },
    threshold: {
      title: 'No exemption limit',
      basis: 'IRC § 11(b)',
      certainty: 'law',
      why: 'There is no minimum: every dollar of lending income is taxed at 21 %, on top of the company\'s other income.',
      consultant: 'Added in full to taxable income; C corporations have had a single rate since 2018.',
    },
    receipt_token: {
      title: 'Deposit for a share token: not treated as a disposal',
      basis: 'No IRS guidance',
      certainty: 'unsettled',
      why: 'Some pools hand out a share or receipt token for a deposit. Whether that exchange is a sale of the tokens is not settled. This report treats it as not a sale.',
      consultant: 'Open question: if the deposit is a disposal, gain or loss on the deposited tokens is realized (§ 1001) and the yield is realized on redemption instead of accrued. The report takes the other reading.',
    },
    interest_paid: {
      title: 'Interest paid is deductible: deducted',
      basis: 'IRC § 163(a)',
      certainty: 'law',
      why: 'Interest the company pays on its loans is a business expense; the report deducts it from the lending income before working out the tax.',
      consultant: 'Interest paid = repaid − borrowed, valued at the average price of the repayments, apportioned by time like income. Whether a token loan fee is interest is not settled; otherwise it may be deductible under § 162.',
    },
    interest_limit: {
      title: 'Business interest limit',
      basis: 'IRC § 163(j)',
      certainty: 'law',
      why: 'Net business interest expense above 30 % of adjusted taxable income is not deductible this year (it carries forward), unless the company is small enough to be exempt. The report deducts it in full.',
      consultant: 'Exempt if average gross receipts meet the § 448(c) test. Otherwise the limit applies to the net interest expense on all of the company\'s debt, which this report does not see.',
    },
    price_move: {
      title: 'A price change while deposited is not a gain or loss',
      basis: 'IRC § 1001 (realization)',
      certainty: 'law',
      why: 'Gains and losses are realized when tokens are sold or swapped, not while they are deposited.',
      consultant: 'No disposal on deposit or withdrawal (subject to the share-token question); basis and holding period carry over. A dealer marking to market under § 475 would differ.',
    },
    reward: {
      title: 'Claimed rewards are ordinary income',
      basis: 'IRC § 61; IRS Notice 2014-21',
      url: IRS_FAQ,
      certainty: 'guidance',
      why: 'Reward tokens the company claims are income at their dollar value when received.',
      consultant: 'Ordinary income at fair market value at the time of the claim, which becomes the basis of the claimed tokens.',
    },
    liquidation: {
      title: 'Liquidation: collateral sold',
      basis: 'IRC §§ 1001, 1211(a), 1212(a)',
      certainty: 'law',
      why: 'In a liquidation collateral is sold to repay the loan: a gain or loss against basis. A corporation\'s capital gains are taxed at 21 % like other income; its capital losses only offset capital gains.',
      consultant: 'Disposal. The report gives the proceeds only: needs basis. Corporate capital losses offset capital gains only, carried back 3 and forward 5 years.',
    },
    swap: {
      title: 'Swap: the token given away was sold',
      basis: 'IRC §§ 1001, 1211(a)',
      certainty: 'law',
      why: 'Swapping one token for another is a sale of the first: a gain or loss against basis, taxed at 21 %.',
      consultant: 'Disposal. The report gives the proceeds only: needs basis. Corporate capital losses offset capital gains only.',
    },
    entity_tax: {
      title: 'Federal corporate income tax, 21 %',
      basis: 'IRC § 11(b)',
      url: 'https://www.law.cornell.edu/uscode/text/26/11',
      certainty: 'law',
      why: 'A C corporation pays a flat 21 % on its taxable income.',
      consultant: '21 % of (other taxable income + lending profit) less 21 % of the other income alone; a loss year owes nothing. NOL carry-forward (80 % limit, § 172), the corporate AMT (§ 55, over $ 1 billion of book income) and state taxes are not included.',
    },
  },
  'de-fund': {
    ...ENTITY_COMMON,
    lending_income: {
      title: 'Lending interest is fund income, not taxed at the fund',
      basis: '§§ 1, 6 InvStG',
      url: 'https://www.gesetze-im-internet.de/invstg_2018/__6.html',
      certainty: 'unsettled',
      why: 'The fund earns the interest. An investment fund pays Körperschaftsteuer only on certain German-source income; interest from lending tokens on decentralized protocols is not among it, so the fund pays none on it.',
      consultant: 'Investmentfonds (§ 1 InvStG): Körperschaftsteuer only on inländische Beteiligungseinnahmen, inländische Immobilienerträge and sonstige inländische Einkünfte (§ 6 Abs. 2 InvStG). Confirm that no counterparty or venue makes the interest German-source (§ 49 EStG). A fund of crypto assets is generally not a Spezial-Investmentfonds: they are not in the asset catalogue of § 26 Nr. 4 InvStG.',
    },
    accrual: {
      title: 'Booked as it accrues',
      basis: 'KARBV; accrual basis',
      certainty: 'method',
      why: 'The fund\'s accounts follow the accrual basis: interest belongs to the period it is earned in. For a position carried in from an earlier year, the report spreads its interest evenly over the time it was open and counts the part that falls in this year.',
      consultant: 'Straight-line apportionment by time. This shapes the fund\'s result and net asset value, not the fund\'s tax, which is nil on this income.',
    },
    accrual_open: {
      title: 'Open at year end: accrued interest not computed',
      basis: 'KARBV; accrual basis',
      certainty: 'data',
      why: 'The position was still open on 31 December. Its interest earned by then belongs to this year\'s result, but the report has no balance at the year\'s end, so it is not in the figure.',
      consultant: 'Take the accrued interest from the protocol\'s balance on 31 December, as in the net asset value. It changes the result, not the fund\'s tax.',
    },
    threshold: {
      title: 'No exemption limit',
      basis: '§ 6 InvStG',
      certainty: 'law',
      why: 'The € 256 limit for private lending income plays no part: the fund is taxed only on German-source income, and its investors under the rules for fund investors.',
      consultant: '§ 22 Nr. 3 EStG does not apply at fund level.',
    },
    receipt_token: {
      title: 'Deposit for a share token: not treated as a swap',
      basis: 'No statute or BMF position',
      certainty: 'unsettled',
      why: 'Some pools hand out a share or receipt token for a deposit. Whether that exchange is a swap is debated. This report treats it as not a swap.',
      consultant: 'At fund level the question moves the result between periods, not the tax; investors are taxed on distributions, Vorabpauschale and unit sales either way.',
    },
    interest_paid: {
      title: 'Interest paid lowers the fund\'s result',
      basis: '§ 6 Abs. 7 InvStG; KARBV',
      certainty: 'law',
      why: 'Interest the fund pays reduces its result. It saves no tax at fund level, because the lending income is not taxed there.',
      consultant: 'Werbungskosten matter at fund level only against German-source income (§ 6 Abs. 7 InvStG). Check that the borrowing is within the leverage limits for the fund type under the KAGB.',
    },
    price_move: {
      title: 'A price change while deposited is in the net asset value',
      basis: '§§ 6, 16 InvStG',
      certainty: 'law',
      why: 'The fund is not taxed on gains on its tokens. A change in their value moves the net asset value, and so what investors gain when they sell their units.',
      consultant: 'No fund-level tax on foreign-source gains. Unrealized changes reach investors through the unit price (Veräußerungsgewinn, § 19 InvStG) and cap the Vorabpauschale (§ 18 InvStG).',
    },
    reward: {
      title: 'Claimed rewards are fund income',
      basis: '§ 6 InvStG',
      certainty: 'law',
      why: 'Reward tokens the fund claims are part of its result at their value when received; not taxed at fund level.',
      consultant: 'Valued at the market price at the time of the claim. Same source question as the lending interest.',
    },
    liquidation: {
      title: 'Liquidation: collateral sold by the fund',
      basis: '§ 6 Abs. 2 InvStG',
      certainty: 'law',
      why: 'In a liquidation the fund\'s collateral is sold. The fund pays no tax on the gain or loss; investors meet it through the unit price.',
      consultant: 'Not taxed at fund level (no German-source gain). Proceeds listed; the loss on liquidation reduces the net asset value.',
    },
    swap: {
      title: 'Swap: the token given away was sold',
      basis: '§ 6 Abs. 2 InvStG',
      certainty: 'law',
      why: 'Swapping one token for another is a sale by the fund. The fund pays no tax on the gain or loss; investors meet it through the unit price.',
      consultant: 'Not taxed at fund level. Proceeds listed.',
    },
    entity_tax: {
      title: 'No Körperschaftsteuer at the fund on this income',
      basis: '§ 6 Abs. 2 InvStG',
      url: 'https://www.gesetze-im-internet.de/invstg_2018/__6.html',
      certainty: 'law',
      why: 'An investment fund is a taxpayer of its own, but only for German dividends, German real estate income and other German-source income. Lending tokens on decentralized protocols earns none of these.',
      consultant: 'Assumes an Investmentfonds under §§ 1, 2 InvStG (an AIF or UCITS), not a partnership: a GmbH & Co. KG fund is transparent for income tax, its partners are taxed, and if it is gewerblich geprägt it owes Gewerbesteuer itself.',
    },
    trade_tax: {
      title: 'Gewerbesteuer exemption: only without active management',
      basis: '§ 15 Abs. 2, 3 InvStG',
      url: 'https://www.gesetze-im-internet.de/invstg_2018/__15.html',
      certainty: 'unsettled',
      why: 'A fund owes no Gewerbesteuer if its purpose is limited to investing and it does not actively manage its assets as a business. Whether active lending, borrowing and looping count as active management is not settled.',
      consultant: 'The exemption is lost if income from aktive unternehmerische Bewirtschaftung reaches 5 % of all income (§ 15 Abs. 3 InvStG). Frequent rebalancing and looping across protocols is the risk; document the strategy.',
    },
    investors: {
      title: 'Investors are taxed, not the fund',
      basis: '§§ 16, 18, 19, 20 InvStG',
      url: 'https://www.gesetze-im-internet.de/invstg_2018/__16.html',
      certainty: 'law',
      why: 'Investors pay tax on what the fund distributes, on a Vorabpauschale for what it keeps, and on the gain when they sell their units. A fund of crypto assets gets no partial exemption (Teilfreistellung).',
      consultant: 'Investmenterträge: Ausschüttungen, Vorabpauschale (Basiszins × 70 % × value at the start of the year, capped at the year\'s increase in value), Veräußerungsgewinne. Teilfreistellung 0 %: not an Aktien-, Misch- or Immobilienfonds (§ 2 Abs. 6–9, § 20 InvStG). Private investors: Abgeltungsteuer 25 % plus Soli.',
    },
  },
  'us-fund': {
    ...ENTITY_COMMON,
    lending_income: {
      title: 'Lending income passes to the partners',
      basis: 'IRC §§ 701, 702; IRS Notice 2014-21',
      url: IRS_FAQ,
      certainty: 'unsettled',
      why: 'A fund organized as a partnership pays no federal income tax: its income is allocated to its partners, who are taxed on their share whether or not it is distributed. No IRS guidance names DeFi lending; the report treats what the fund earns as ordinary income.',
      consultant: 'Separately stated on Schedule K and K-1: interest income (box 5) if it is interest, otherwise other portfolio income (box 11, code A); the character is not settled for pool lending. Interest is computed in tokens as withdrawn − deposited and accrued over the year.',
    },
    accrual: {
      title: 'Accrued over the year',
      basis: 'IRC §§ 446, 448(a)(2), 451',
      certainty: 'method',
      why: 'Funds generally keep accrual books: interest belongs to the year it is earned in. For a position carried in from an earlier year, the report spreads its interest evenly over the time it was open and counts the part that falls in this year.',
      consultant: 'A partnership with a C corporation partner must use the accrual method unless the § 448(c) test exempts it. Interest of a position carried in is apportioned straight-line by time; the earlier share should be in the prior year\'s K-1s.',
    },
    accrual_open: {
      title: 'Open at year end: accrued interest not computed',
      basis: 'IRC § 451 (all events test)',
      certainty: 'data',
      why: 'The position was still open on 31 December. On the accrual method the interest it had earned by then is this year\'s income, but the report has no balance at the year\'s end, so that interest is not in the figure.',
      consultant: 'Accrue the interest from the protocol\'s balance on 31 December (balance less principal deposited), at fair market value. Not in the allocations shown.',
    },
    threshold: {
      title: 'No exemption limit',
      basis: 'IRC § 702',
      certainty: 'law',
      why: 'Every dollar is allocated to the partners and taxed at their own rates.',
      consultant: 'Individual partners may also owe net investment income tax (§ 1411) on their share; corporate partners pay 21 %.',
    },
    receipt_token: {
      title: 'Deposit for a share token: not treated as a disposal',
      basis: 'No IRS guidance',
      certainty: 'unsettled',
      why: 'Some pools hand out a share or receipt token for a deposit. Whether that exchange is a sale of the tokens is not settled. This report treats it as not a sale.',
      consultant: 'Open question: if the deposit is a disposal, gain or loss is realized and allocated (K-1 boxes 8, 9a), and the yield is realized on redemption as capital gain instead of accrued as ordinary income.',
    },
    interest_paid: {
      title: 'Interest paid passes to the partners',
      basis: 'IRC § 163(d); K-1 box 13, code H',
      certainty: 'law',
      why: 'Interest the fund pays is allocated to its partners. For a fund that invests rather than trades, it is investment interest, which individual partners deduct only against investment income and only if they itemize.',
      consultant: 'Investment interest expense (box 13, code H) for an investor fund; a trader fund deducts it as a trade expense, subject to § 163(j) at the partnership level. Trader status turns on the frequency and continuity of activity.',
    },
    price_move: {
      title: 'A price change while deposited is not a gain or loss',
      basis: 'IRC § 1001 (realization)',
      certainty: 'law',
      why: 'Gains and losses are realized when tokens are sold or swapped, not while they are deposited. Unrealized changes are in the capital accounts, not in taxable income.',
      consultant: 'No disposal on deposit or withdrawal (subject to the share-token question). A trader fund electing mark-to-market under § 475(f) would differ.',
    },
    reward: {
      title: 'Claimed rewards pass to the partners as income',
      basis: 'IRC §§ 61, 702; IRS Notice 2014-21',
      url: IRS_FAQ,
      certainty: 'guidance',
      why: 'Reward tokens the fund claims are ordinary income at their dollar value when received, allocated to the partners.',
      consultant: 'Other income on the K-1 at fair market value at the time of the claim, which becomes the fund\'s basis in the tokens.',
    },
    liquidation: {
      title: 'Liquidation: collateral sold',
      basis: 'IRC §§ 702, 1001; K-1 boxes 8, 9a',
      certainty: 'law',
      why: 'In a liquidation the fund\'s collateral is sold: a capital gain or loss, short- or long-term by holding period, allocated to the partners.',
      consultant: 'Disposal. The report gives the proceeds only: needs basis and acquisition dates to split short- and long-term.',
    },
    swap: {
      title: 'Swap: the token given away was sold',
      basis: 'IRC §§ 702, 1001; K-1 boxes 8, 9a',
      certainty: 'law',
      why: 'Swapping one token for another is a sale of the first: a capital gain or loss allocated to the partners.',
      consultant: 'Disposal. The report gives the proceeds only: needs basis and acquisition dates.',
    },
    entity_tax: {
      title: 'No federal income tax at the fund',
      basis: 'IRC § 701',
      url: 'https://www.law.cornell.edu/uscode/text/26/701',
      certainty: 'law',
      why: 'A partnership is not taxed itself; everything it earns and pays passes through to its partners.',
      consultant: 'Assumes the fund is a partnership for tax (an LP, or an LLC that has not elected to be taxed as a corporation) and not a publicly traded partnership. A fund that is a corporation for tax, such as many offshore feeders, is taxed as one: choose "Company". State composite or entity-level taxes are not included.',
    },
    investors: {
      title: 'Partners are taxed on their share',
      basis: 'IRC §§ 702, 704; Schedule K-1',
      certainty: 'law',
      why: 'Each partner reports their share of the fund\'s income and expenses on their own return, at their own rates, whether or not anything is distributed.',
      consultant: 'Allocated under the partnership agreement (§ 704(b)). The amounts shown are the fund\'s totals, before allocation.',
    },
    foreign_investors: {
      title: 'Foreign partners: lending may be a US business',
      basis: 'IRC §§ 864(b)(2), 875, 1446',
      certainty: 'unsettled',
      why: 'Foreign partners pay US tax on income from a US trade or business. Trading for one\'s own account is protected by a safe harbor; lending is not clearly within it, so active lending could make the income effectively connected and require withholding.',
      consultant: 'The § 864(b)(2) safe harbor covers trading in stocks, securities and commodities, not a lending business; whether it reaches digital assets is not settled. If the fund is engaged in a US trade or business, § 1446 withholding applies to foreign partners\' share. Funds often place lending in a blocker corporation.',
    },
    tax_exempt_investors: {
      title: 'Tax-exempt partners: borrowing creates UBTI',
      basis: 'IRC §§ 512, 514',
      url: 'https://www.law.cornell.edu/uscode/text/26/514',
      certainty: 'law',
      why: 'Income from assets bought with borrowed money is taxable for tax-exempt investors (unrelated business taxable income). The fund borrowed this year, so part of its income may be UBTI for them.',
      consultant: 'Debt-financed income (§ 514) in proportion to acquisition indebtedness on the positions it financed. Tax-exempt partners often invest through a blocker. Also check whether the lending itself is an unrelated trade or business.',
    },
  },
}

export const ruleId = (b: Book, key: RuleKey) => `${b}.${key}`

export function ruleOf(b: Book, key: RuleKey): TaxRule {
  const t = RULES[b][key]
  if (!t) throw new Error(`no rule ${key} in the ${b} rule book`)
  return { id: ruleId(b, key), key, ...t }
}

/** The rules behind a set of ids, each once, in the order first named. */
export function rulesFor(ids: Iterable<string>): TaxRule[] {
  const out = new Map<string, TaxRule>()
  for (const id of ids) {
    const [b, key] = id.split('.') as [Book, RuleKey]
    if (!out.has(id) && RULES[b]?.[key]) out.set(id, ruleOf(b, key))
  }
  return [...out.values()]
}

export const allRules = (b: Book): TaxRule[] => (Object.keys(RULES[b]) as RuleKey[]).map((k) => ruleOf(b, k))
