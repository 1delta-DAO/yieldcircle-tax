/**
 * Statutory rate tables, by year. Sources and checks: docs/tax-rules.md.
 * Germany: § 32a EStG (Grundtarif), SolZG 1995 §§ 3, 4. US: Rev. Proc. 2024-40 (2025),
 * Rev. Proc. 2025-32 (2026), IRC § 1411 (NIIT).
 */

// ---------- Germany ----------

interface DeTariff {
  /** Grundfreibetrag */
  g: number
  /** end of zone 2 (the y-zone) */
  z2: number
  /** end of zone 3 (the z-zone) */
  z3: number
  a: number // zone 2: (a·y + 1400)·y
  b: number // zone 3: (b·z + 2397)·z + c
  c: number
  d: number // zone 4: 0.42·x − d
  e: number // zone 5: 0.45·x − e
  /** Soli Freigrenze (single; doubled when splitting) */
  soliFree: number
}

export const DE_TARIFF: Record<number, DeTariff> = {
  2025: { g: 12096, z2: 17443, z3: 68480, a: 932.3, b: 176.64, c: 1015.13, d: 10911.92, e: 19246.67, soliFree: 19950 },
  2026: { g: 12348, z2: 17799, z3: 69878, a: 914.51, b: 173.1, c: 1034.87, d: 11135.63, e: 19470.38, soliFree: 20350 },
}

/** § 32a Abs. 1 EStG Grundtarif: income tax on a taxable income (zvE), full euros. */
export function deIncomeTax(zvE: number, year: number): number {
  const t = DE_TARIFF[year]
  if (!t) throw new Error(`no German tariff for ${year}`)
  const x = Math.floor(Math.max(0, zvE))
  let tax: number
  if (x <= t.g) tax = 0
  else if (x <= t.z2) {
    const y = (x - t.g) / 10000
    tax = (t.a * y + 1400) * y
  } else if (x <= t.z3) {
    const z = (x - t.z2) / 10000
    tax = (t.b * z + 2397) * z + t.c
  } else if (x <= 277825) tax = 0.42 * x - t.d
  else tax = 0.45 * x - t.e
  return Math.floor(tax)
}

/** Splitting (§ 32a Abs. 5): twice the tax on half the joint income. */
export function deIncomeTaxJoint(zvE: number, year: number): number {
  return 2 * deIncomeTax(Math.floor(zvE / 2), year)
}

/** Solidaritätszuschlag: 5.5 %, nothing up to the Freigrenze, at most 11.9 % of the excess above it. */
export function deSoli(incomeTax: number, year: number, joint: boolean): number {
  const t = DE_TARIFF[year]!
  const free = joint ? 2 * t.soliFree : t.soliFree
  if (incomeTax <= free) return 0
  return Math.floor(Math.round(Math.min(0.055 * incomeTax, 0.119 * (incomeTax - free)) * 1e6) / 1e4) / 100
}

/** § 22 Nr. 3 EStG: other income below this per year is tax-free (a Freigrenze: at or above it, all of it is taxed). */
export const DE_22_3_FREIGRENZE = 256

// ---------- United States ----------

export type FilingStatus = 'single' | 'mfj'

/** Upper bounds of the 10/12/22/24/32/35 % brackets; above the last is 37 %. */
const US_BRACKETS: Record<number, Record<FilingStatus, number[]>> = {
  2025: {
    single: [11925, 48475, 103350, 197300, 250525, 626350],
    mfj: [23850, 96950, 206700, 394600, 501050, 751600],
  },
  2026: {
    single: [12400, 50400, 105700, 201775, 256225, 640600],
    mfj: [24800, 100800, 211400, 403550, 512450, 768700],
  },
}
const US_RATES = [0.1, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37]

/** Federal ordinary income tax on taxable income. */
export function usIncomeTax(taxable: number, year: number, status: FilingStatus): number {
  const b = US_BRACKETS[year]?.[status]
  if (!b) throw new Error(`no US brackets for ${year}`)
  let tax = 0
  let lo = 0
  const x = Math.max(0, taxable)
  for (let i = 0; i < US_RATES.length; i++) {
    const hi = b[i] ?? Infinity
    if (x > lo) tax += (Math.min(x, hi) - lo) * US_RATES[i]!
    lo = hi
  }
  return Math.round(tax * 100) / 100
}

export function usMarginalRate(taxable: number, year: number, status: FilingStatus): number {
  const b = US_BRACKETS[year]![status]
  const i = b.findIndex((hi) => taxable <= hi)
  return US_RATES[i < 0 ? US_RATES.length - 1 : i]!
}

/** Net investment income tax thresholds (MAGI), not indexed. */
export const US_NIIT = { rate: 0.038, single: 200000, mfj: 250000 }

export const supportedTaxYears = (j: 'de' | 'us') => Object.keys(j === 'de' ? DE_TARIFF : US_BRACKETS).map(Number)

// ---------- Companies (corporate income tax) ----------

/**
 * Germany, Kapitalgesellschaft: Körperschaftsteuer 15 % (§ 23 Abs. 1 KStG; it falls to 14 % in
 * 2028 and by one point a year to 10 % in 2032), Soli 5.5 % of it with no Freigrenze (that is for
 * natural persons only), Gewerbesteuer at 3.5 % (§ 11 Abs. 2 GewStG) times the municipality's
 * Hebesatz, with no Freibetrag for a corporation.
 */
export const DE_CORP: Record<number, { kst: number }> = {
  2025: { kst: 0.15 },
  2026: { kst: 0.15 },
}
export const DE_GEWST_MESSZAHL = 0.035
/** § 16 Abs. 4 GewStG: no municipality may set less */
export const DE_HEBESATZ_MIN = 200
/** used when none is given: about the national average */
export const DE_HEBESATZ_DEFAULT = 400
/** § 8 Nr. 1 GewStG: a quarter of financing costs above this is added back to the Gewerbeertrag */
export const DE_GEWST_FINANCING_FREE = 200000

export interface DeCorpTax {
  kst: number
  soli: number
  gewst: number
}

/**
 * Corporate taxes on a year's profit. `financing`: interest paid in it, of which 25 % above
 * € 200,000 is added back for Gewerbesteuer. A loss (profit ≤ 0) owes nothing; loss carry-forward
 * is not modelled.
 */
export function deCorpTax(profit: number, year: number, hebesatz: number, financing = 0): DeCorpTax {
  const t = DE_CORP[year]
  if (!t) throw new Error(`no German corporate rates for ${year}`)
  const x = Math.floor(Math.max(0, profit))
  const kst = Math.floor(t.kst * x * 100) / 100
  const soli = Math.floor(0.055 * kst * 100) / 100
  const addBack = 0.25 * Math.max(0, financing - DE_GEWST_FINANCING_FREE)
  const ertrag = Math.floor(Math.max(0, profit + addBack) / 100) * 100
  const gewst = Math.round(ertrag * DE_GEWST_MESSZAHL * (hebesatz / 100) * 100) / 100
  return { kst, soli, gewst }
}

/** United States, C corporation: a flat 21 % (IRC § 11(b)). */
export const US_CORP_RATE: Record<number, number> = { 2025: 0.21, 2026: 0.21 }

export function usCorpTax(profit: number, year: number): number {
  const r = US_CORP_RATE[year]
  if (r === undefined) throw new Error(`no US corporate rate for ${year}`)
  return Math.round(r * Math.max(0, profit) * 100) / 100
}
