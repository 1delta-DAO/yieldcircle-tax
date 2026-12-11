import type { Report } from '../report.js'
import { fmtNum } from '../util.js'
import { toCsv } from './csv.js'

export const LEDGER_COLUMNS = [
  'time', 'wallet', 'chain', 'tx', 'venue', 'market', 'position', 'type', 'asset', 'symbol', 'amount',
  'price', 'value', 'currency', 'price_time', 'price_source', 'granularity',
  'fee_amount', 'fee_asset', 'fee_symbol', 'fee_value', 'index_value_usd', 'flags',
]

/** `yieldcircle-ledger.csv`: every row, every column (design.md § 5), full decimals. */
export function ledgerCsv(report: Report): string {
  return toCsv(
    LEDGER_COLUMNS,
    report.rows.map((r) => [
      r.time, r.wallet, r.chain, r.tx, r.venue, r.market, r.position, r.type, r.asset, r.symbol, r.amount,
      fmtNum(r.price), fmtNum(r.value), r.currency, r.priceTime, r.priceSource, r.granularity,
      r.feeAmount, r.feeAsset, r.feeSymbol, fmtNum(r.feeValue), fmtNum(r.indexValueUsd), r.flags.join(' '),
    ]),
  )
}
