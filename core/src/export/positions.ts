import type { Report } from '../report.js'
import { fmtNum } from '../util.js'
import { toCsv } from './csv.js'

export const POSITION_COLUMNS = [
  'wallet', 'chain', 'venue', 'market', 'position', 'side', 'asset', 'symbol',
  'in_amount', 'in_value', 'out_amount', 'out_value', 'currency', 'status', 'interest', 'events', 'opening_amount', 'opening_since',
]

/**
 * `positions.csv`. For supply, in = deposited and out = withdrawn (interest earned = out − in);
 * for borrow, in = borrowed and out = repaid (interest paid = out − in). Liquidations count as out.
 * in and out are the year's; a position carried into the year has its 1 January balance as
 * opening_amount, and interest = out − in − opening.
 */
export function positionsCsv(report: Report): string {
  return toCsv(
    POSITION_COLUMNS,
    report.positions.map((p) => [
      p.wallet, p.chain, p.venue, p.market, p.position, p.side, p.asset, p.symbol,
      p.in.amount, fmtNum(p.in.value), p.out.amount, fmtNum(p.out.value), report.currency,
      p.status, p.interest ?? (p.status === 'open' ? 'open' : ''), p.events, p.opening?.amount ?? '', p.opening?.since ?? '',
    ]),
  )
}
