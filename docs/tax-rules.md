# Tax rules behind the estimate

`GET /report/:id/tax` and the "Tax estimate" card turn a report into an estimate of the
tax its lending income causes, for Germany or the United States, and for a person, a company
or a fund (`entity=individual|corporation|fund`; see [Companies and funds](#companies-and-funds)). This page sets out
what the estimate assumes and where each rule and rate comes from. Code:
[core/src/tax/](../core/src/tax/).

**What it is not.** It is not a tax return and not tax advice. The report knows the lending
events of the wallets given and nothing else: no cost basis, no other income, no other
deductions. So the caller states the income the rest of the return already has, and the
estimate is the difference the lending income makes on top of it. Gains on disposals are
listed with their proceeds, never computed.

## Rules mapped to positions

Every rule the estimate applies is an entry in the rule book,
[core/src/tax/rules.ts](../core/src/tax/rules.ts): its title, its legal basis, how firm it is
(statute, official guidance, not settled, method of this report, or data), why it leads to the
result in plain words, and what a tax consultant should check. Germany and the United States
have the same set of entries.

The estimate names the rules it used. `positions` lists every position of the report, taxed
or not, with its outcome (income, interest paid, no tax effect, open, to review), the numbers
that outcome rests on and the ids of the rules applied. `steps` says in words how the tax
follows from the income. `rules` holds the entries named.

`GET /report/:id/tax-report.html` (same query as `/tax`) is the same estimate as a printable
page for a tax consultant. It leads with the tax owed, then the calculation, the points the
consultant has to settle (unsettled rules, cost basis, use of borrowed funds, records to
check) and each position with its events, transaction hashes and rules.

A new rule: add its key and both texts to `rules.ts`, and name it where `estimate.ts` decides
the case. A rule without a legal basis written here does not go in.

## What counts as income

| Event | Treatment | Counted |
|---|---|---|
| Supply position closed in the year (all withdrawn), opened in the year | interest = withdrawn − deposited, in tokens, valued at the average price of the withdrawals; received on the last withdrawal | yes |
| Reward claimed (`claim` row) | income at its value when received | yes |
| Borrow position closed in the year | interest paid = repaid − borrowed | listed, not deducted |
| Liquidation, swap away | a disposal: proceeds listed, gain needs the cost basis | listed |
| Supply position carried in from an earlier year, closed in the year | the index's history before the year gives its balance on 1 January; interest = withdrawn − deposited − that balance, over the position's whole life | yes |
| Supply position whose deposits are older than the history the index holds, or with capped history | interest unknown: the deposits are not all on record | listed for review |
| Interest larger than the principal (deposit or loan) | a data error, not a rate: an event booked with a wrong amount | listed for review |
| Open positions | accrued interest not yet received | not in the estimate |
| Deposit, withdrawal of principal, borrow, repayment of principal | not taxable | – |

Interest is counted when it is withdrawn, because that is when it reaches the wallet. For pool
lending (receipt or share tokens) neither country has a rule that says otherwise; the
assumption is stated with every estimate.

## Germany

**Lending income is "sonstige Einkünfte" under § 22 Nr. 3 EStG.** The BMF letter of
6 March 2025 (replacing the one of 10 May 2022) treats rewards from lending crypto as income
from other services (Leistungen), valued in euros when received.

- **Freigrenze € 256 a year** (§ 22 Nr. 3 Satz 2 EStG): all § 22 Nr. 3 income of the year
  together, staking and other lending included. Below € 256 none of it is taxed; at € 256 or
  more, all of it is. It is a cliff, not an allowance. Other such income the person has goes
  in `other22`.
- **Taxed at the personal income tax rate** (§ 32a EStG), with Solidaritätszuschlag and, for
  church members, church tax.
- **Lending does not extend the holding period.** The ten-year period that once applied to
  lent coins is gone since the 2022 letter; the 2025 letter keeps it so. Tokens sold more than
  a year after they were bought stay tax-free under § 23 EStG.
- **Deposits for receipt tokens.** Whether swapping a token for a pool's receipt token is
  itself a disposal (Tausch) is debated; the estimate treats deposits and withdrawals as not
  taxable and says so.
- **Liquidations and swaps** are private disposals (§ 23 EStG): taxable if the token was held
  a year or less, with a € 1,000 Freigrenze for all such gains (since 2024). Needs the cost
  basis, so only listed.
- **Interest paid on loans** can be Werbungskosten only of the income it financed; not
  deducted.
- **Draft: end of the holding period.** A proposal to tax crypto acquired after 31 Dec 2026 at
  a flat 25 % (Abgeltungsteuer) regardless of holding period has not been passed as of
  December 2026. It does not affect lending income, which is taxed at the personal rate
  either way.

### Rates

§ 32a Abs. 1 EStG, Grundtarif, x = zu versteuerndes Einkommen in full euros, result rounded
down to full euros:

| Zone | 2025 | 2026 |
|---|---|---|
| 1: tax-free | x ≤ 12,096 | x ≤ 12,348 |
| 2: (a·y + 1,400)·y, y = (x − Grundfreibetrag)/10,000 | to 17,443, a = 932.30 | to 17,799, a = 914.51 |
| 3: (b·z + 2,397)·z + c, z = (x − end of zone 2)/10,000 | to 68,480, b = 176.64, c = 1,015.13 | to 69,878, b = 173.10, c = 1,034.87 |
| 4: 0.42·x − d | to 277,825, d = 10,911.92 | to 277,825, d = 11,135.63 |
| 5: 0.45·x − e | above, e = 19,246.67 | above, e = 19,470.38 |

Joint assessment (§ 32a Abs. 5): twice the tax on half the joint income. The tests check
that the zones join up at their boundaries and that x = 50,000 gives € 10,691 for 2025.

**Solidaritätszuschlag** (SolZG 1995 §§ 3, 4): 5.5 % of the income tax, nothing while the
income tax is at or below the Freigrenze (2025: € 19,950; 2026: € 20,350; doubled for joint
assessment), and in the phase-in zone no more than 11.9 % of the income tax above it.

**Church tax**: 8 % (Bavaria, Baden-Württemberg) or 9 % of the income tax. Its deduction as a
Sonderausgabe is ignored, which overstates the tax slightly.

The estimate: tax(other + income) − tax(other), for income tax, Soli and church tax each. The
marginal rate is the extra total tax on the next € 100.

## United States

**No IRS guidance names DeFi lending.** Notice 2014-21 and the digital asset FAQs establish
that crypto is property and that crypto received as income is income at its fair market
value when received. Interest earned by lending is treated as ordinary income (Schedule 1,
or Schedule B where it is interest), when withdrawn.

- **Receipt tokens.** Whether depositing a token for a pool's receipt token is a disposal is
  unsettled; the estimate treats it as not a disposal and says so.
- **Borrowing** is not taxable; repaying principal is not deductible. Interest paid may be
  investment interest (Form 4952), deductible only when itemizing; not deducted.
- **Liquidations and swaps** are disposals: capital gain or loss against the cost basis
  (Form 8949, Schedule D). Listed with proceeds only.
- **State and local tax** are not included.

### Rates

Ordinary income brackets, taxable income (upper bounds of the 10 / 12 / 22 / 24 / 32 / 35 %
brackets; 37 % above):

| | Single | Married filing jointly |
|---|---|---|
| 2025 (Rev. Proc. 2024-40) | 11,925 / 48,475 / 103,350 / 197,300 / 250,525 / 626,350 | 23,850 / 96,950 / 206,700 / 394,600 / 501,050 / 751,600 |
| 2026 (Rev. Proc. 2025-32) | 12,400 / 50,400 / 105,700 / 201,775 / 256,225 / 640,600 | 24,800 / 100,800 / 211,400 / 403,550 / 512,450 / 768,700 |

**Net investment income tax** (IRC § 1411): 3.8 % of the lesser of net investment income and
MAGI above $ 200,000 (single) or $ 250,000 (joint); not indexed. The estimate approximates
MAGI as the stated taxable income plus the standard deduction (2025: $ 15,750 / $ 31,500 after
the 2025 budget act; 2026: $ 16,100 / $ 32,200).

The estimate: federal tax(other + income) − tax(other), plus NIIT on the income above the
threshold.

## Companies and funds

`entity=corporation` and `entity=fund` look at the same positions from the books of a company or
a fund. Each has its own rule book (`de-corp`, `us-corp`, `de-fund`, `us-fund` in `rules.ts`).
What changes against a person:

| | Person | Company | Fund |
|---|---|---|---|
| When interest counts | when withdrawn (cash basis) | as it accrues | as it accrues |
| Position carried in from an earlier year | all of its interest, on withdrawal | the year's share, straight-line by time | the year's share, straight-line by time |
| Position open at the year's end | not counted | accrued interest belongs to the year: **flagged, not computed** (no year-end balance) | same as company |
| Interest paid | listed, not deducted | deducted | lowers the result; passed to investors |
| Exemption limit | DE € 256 Freigrenze | none | none |
| Disposals | DE: taxable within a year | taxable whatever the holding period | DE: not taxed at the fund; US: passed to partners |
| Tax | income tax on top of other income | corporate tax on top of other profit (which may be a loss) | none at fund level |

**Accrual apportionment.** For a position with an opening balance (carried in), the share of its
lifetime interest that falls in the year is (last outflow − 1 January) / (last outflow − start).
It is a method, not a rule: variable rates make the true split differ, and the earlier share
should already be in the prior year's accounts.

### Germany: Kapitalgesellschaft (GmbH, AG)

- All income is business income (§ 8 Abs. 2 KStG); § 22 Nr. 3 EStG and its Freigrenze do not apply.
- **Körperschaftsteuer 15 %** (§ 23 Abs. 1 KStG; 14 % from 2028, falling to 10 % in 2032) plus
  **Soli 5.5 %** of it, with no Freigrenze for a corporation.
- **Gewerbesteuer** 3.5 % (§ 11 Abs. 2 GewStG) × Hebesatz (`hebesatz`, at least 200 %, default
  400 %) on the Gewerbeertrag rounded down to € 100; no Freibetrag for a corporation. A quarter of
  interest paid above € 200,000 is added back (§ 8 Nr. 1 GewStG), counting only these wallets.
  Not deductible (§ 4 Abs. 5b EStG).
- Interest paid is a Betriebsausgabe, deducted; Zinsschranke (§ 4h EStG, § 8a KStG) above
  € 3 million net, not applied.
- Loss carry-forward (§ 10d EStG) is not modelled; `income` may be negative for a loss year.

### Germany: Investmentfonds (InvStG)

- Körperschaftsteuer only on German dividends, German real estate income and other German-source
  income (§ 6 Abs. 2 InvStG). DeFi lending income is assumed to be none of these: tax 0.
- Gewerbesteuer exempt (§ 15 Abs. 2 InvStG) unless the fund actively manages its assets as a
  business; whether active lending and looping count is not settled (5 % limit, § 15 Abs. 3).
- Investors are taxed on distributions, the Vorabpauschale and unit gains (§§ 16, 18, 19 InvStG),
  Teilfreistellung 0 % for a crypto fund. A fund set up as a partnership (GmbH & Co. KG) is not
  this case.

### United States: C corporation

- **21 %** flat (IRC § 11(b)) on (other income + lending profit) − 21 % of other income; a loss
  year owes nothing.
- Accrual method (§§ 446, 448, 451). Interest paid deducted (§ 163(a)); the § 163(j) limit is not
  applied. Capital losses offset capital gains only (§ 1211(a)). No state tax, NOLs or corporate AMT.

### United States: fund taxed as a partnership

- No federal tax at the fund (§ 701); income and interest paid are allocated to the partners
  (K-1: box 5 or 11A for the income, 13H for investment interest, 8/9a for disposals).
- Flags for the adviser: foreign partners (lending is not clearly within the § 864(b)(2) trading
  safe harbor; ECI and § 1446 withholding) and, where the fund borrowed, tax-exempt partners
  (debt-financed UBTI, § 514).
- A fund taxed as a corporation (many offshore feeders) is estimated as a company.

## Sources

- BMF, [Einzelfragen zur ertragsteuerrechtlichen Behandlung bestimmter Kryptowerte, 6 March 2025](https://www.bundesfinanzministerium.de/Content/DE/Downloads/BMF_Schreiben/Steuerarten/Einkommensteuer/2025-03-06-einzelfragen-kryptowerte-bmf-schreiben.html)
- [§ 22 EStG](https://www.gesetze-im-internet.de/estg/__22.html), [§ 23 EStG](https://www.gesetze-im-internet.de/estg/__23.html), [§ 32a EStG](https://www.gesetze-im-internet.de/estg/__32a.html), [SolZG 1995](https://www.gesetze-im-internet.de/solzg_1995/)
- BMF, [Amtliches Einkommensteuer-Handbuch, § 32a (2025)](https://esth.bundesfinanzministerium.de/)
- IRS, [Frequently asked questions on digital asset transactions](https://www.irs.gov/individuals/international-taxpayers/frequently-asked-questions-on-virtual-currency-transactions)
- IRS, [Rev. Proc. 2024-40](https://www.irs.gov/pub/irs-drop/rp-24-40.pdf), [Rev. Proc. 2025-32](https://www.irs.gov/pub/irs-drop/rp-25-32.pdf)
- [26 U.S. Code § 1411](https://www.law.cornell.edu/uscode/text/26/1411)
- [§ 23 KStG](https://www.gesetze-im-internet.de/kstg_1977/__23.html), [GewStG](https://www.gesetze-im-internet.de/gewstg/), [§ 4h EStG](https://www.gesetze-im-internet.de/estg/__4h.html), [InvStG 2018](https://www.gesetze-im-internet.de/invstg_2018/)
- [26 U.S. Code § 11](https://www.law.cornell.edu/uscode/text/26/11), [§ 163](https://www.law.cornell.edu/uscode/text/26/163), [§ 701](https://www.law.cornell.edu/uscode/text/26/701), [§ 864](https://www.law.cornell.edu/uscode/text/26/864), [§ 514](https://www.law.cornell.edu/uscode/text/26/514)

## Keeping it current

Rates live in [core/src/tax/rates.ts](../core/src/tax/rates.ts), one entry per year. A new
year: add its German tariff and Soli Freigrenze and its US brackets (and standard deduction in
`estimate.ts`), add a published value to `core/test/tax.test.ts`, and update the tables above.
Corporate rates are in `DE_CORP` and `US_CORP_RATE`. A year without rates is refused, not guessed.
