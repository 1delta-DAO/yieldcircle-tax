import type { CoverageResult, Fetchers, TxClass } from './types.js'
import { instructionNames } from './tx/solana.js'
import { iso, mapLimit } from './util.js'

/**
 * The coverage gate (docs/coverage.md, plan § M2): every position account the wallet owns
 * now, every signature on it in the year, and the ones the index does not have, classified
 * by their instruction names.
 */

interface VenueRules {
  economic: RegExp
  setup: RegExp
}

/** Per venue: which instruction names move money, and which only open or close accounts. */
export const VENUE_RULES: Record<string, VenueRules> = {
  kamino: {
    economic:
      /^(Deposit|Withdraw|Borrow|Repay|Liquidate|Redeem|Flash|RolloverFixedTermBorrow|DepositAndWithdraw|RepayAndWithdraw)/,
    setup: /^(InitObligation|InitUserMetadata|InitObligationFarmsForReserve|InitReferrer|CloseObligation|Refresh|RequestElevationGroup|SetObligationOrder|UpdateObligation)/,
  },
  project0: {
    economic: /^(LendingAccount(Deposit|Withdraw|Borrow|Repay|Liquidate|SettleEmissions|WithdrawEmissions)|LendingPoolAccrue|TransferToNewAccount)/,
    setup: /^(MarginfiAccountInitialize|MarginfiAccountClose|LendingAccountClose|LendingAccountStartFlashloan|LendingAccountEndFlashloan|LendingAccountPulseHealth|SetAccountFlag|UnsetAccountFlag|MarginfiAccountUpdateEmissionsDestinationAccount|SyncIndexerFlags)/,
  },
  'jupiter-lend': {
    economic: /^(Operate|Liquidate|Deposit|Withdraw|Borrow|Payback|Repay|Rebalance)/,
    setup: /^(InitPosition|ClosePosition|InitBranch|InitTick|InitTickIdLiquidation|InitTickHasDebtArray)/,
  },
}

/**
 * Names that appear in nearly every transaction and say nothing about the position:
 * SPL Token, ATA, compute budget, aggregators. Ignored when classifying.
 */
const BENIGN =
  /^(Transfer|TransferChecked|CloseAccount|InitializeAccount\d?|InitializeImmutableOwner|GetAccountDataSize|SyncNative|Approve|Revoke|MintTo|MintToChecked|Burn|BurnChecked|Create|CreateIdempotent|Route|SharedAccountsRoute|ExactOutRoute|SharedAccountsExactOutRoute|RouteV2|Swap|SwapV2|Memo|SetComputeUnitLimit|SetComputeUnitPrice)$/

export function classify(venue: string, names: string[]): TxClass {
  const rules = VENUE_RULES[venue]
  const relevant = names.filter((n) => !BENIGN.test(n))
  if (rules && relevant.some((n) => rules.economic.test(n))) return 'economic'
  if (rules && relevant.length > 0 && relevant.every((n) => rules.setup.test(n) || otherVenueSetup(n))) return 'setup'
  if (relevant.length === 0 && names.length > 0) return 'setup'
  return 'unknown'
}

const otherVenueSetup = (n: string) => Object.values(VENUE_RULES).some((r) => r.setup.test(n))

export interface CoverageInput {
  wallet: string
  year: number
  /** every transaction hash the index has for the wallet in the year */
  indexTx: Set<string>
}

export interface CoverageOutput extends CoverageResult {
  /** setup transactions the index has no rows for: they still cost fees and rent */
  setupTx: { sig: string; blockTs: string }[]
}

export async function coverageGate(
  { wallet, year, indexTx }: CoverageInput,
  f: Pick<Fetchers, 'positionAccounts' | 'signatures' | 'tx'>,
): Promise<CoverageOutput> {
  const from = Date.UTC(year, 0, 1) / 1000
  const to = Date.UTC(year + 1, 0, 1) / 1000
  const accounts = await f.positionAccounts(wallet)
  const out: CoverageOutput = { wallet, accounts: [], missing: [], setupTx: [] }
  const missingSeen = new Set<string>()

  for (const { venue, account } of accounts) {
    const sigs = (await f.signatures(account, from)).filter((s) => s.ok && s.blockTime >= from && s.blockTime < to)
    const missing = sigs.filter((s) => !indexTx.has(s.sig))
    out.accounts.push({ venue, account, chainTx: sigs.length, indexHas: sigs.length - missing.length })
    const details = await mapLimit(missing, 4, async (s) => ({ s, raw: await f.tx('solana', s.sig) }))
    for (const { s, raw } of details) {
      if (missingSeen.has(s.sig)) continue
      missingSeen.add(s.sig)
      const instructions = raw ? instructionNames(raw) : []
      const cls = raw ? classify(venue, instructions) : 'unknown'
      if (cls === 'setup') out.setupTx.push({ sig: s.sig, blockTs: iso(s.blockTime) })
      out.missing.push({ venue, account, sig: s.sig, blockTs: iso(s.blockTime), instructions, class: cls })
    }
  }
  return out
}
