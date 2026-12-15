import type { Report } from '../report.js'
import type { Row } from '../types.js'
import { fmtNum, groupBy } from '../util.js'
import { toCsv } from './csv.js'

export const KOINLY_COLUMNS = [
  'Date', 'Sent Amount', 'Sent Currency', 'Received Amount', 'Received Currency', 'Fee Amount', 'Fee Currency',
  'Net Worth Amount', 'Net Worth Currency', 'Label', 'Description', 'TxHash',
]

/**
 * Koinly's universal format. Labels only where the row's nature is not a tax choice: a borrow is
 * a `loan`, a repayment `loan repayment`, a liquidation `liquidate`, a claim `reward`, a tip `cost`.
 * A liquidation with both its legs is a trade of the collateral for the debt asset, then a loan
 * repayment of that asset: the wallet never held it, so a bare repayment would not balance.
 * Deposits and withdrawals carry no label: whether they are disposals is the user's rule to apply.
 * Rent deposits and not-covered rows are in the ledger only (rent is refundable; a not-covered
 * row has no amount). The network fee folds into the transaction's first row.
 */
const DIRECTION: Record<string, { dir: 'sent' | 'received'; label: string }> = {
  deposit: { dir: 'sent', label: '' },
  withdraw: { dir: 'received', label: '' },
  borrow: { dir: 'received', label: 'loan' },
  repay: { dir: 'sent', label: 'loan repayment' },
  liquidation: { dir: 'sent', label: 'liquidate' },
  liquidation_repay: { dir: 'sent', label: 'loan repayment' },
  claim: { dir: 'received', label: 'reward' },
  swap_out: { dir: 'sent', label: '' },
  swap_in: { dir: 'received', label: '' },
  fee: { dir: 'sent', label: 'cost' },
}

type Line = (string | number | null)[]

const date = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`
const cur = (r: Row) => r.symbol || r.asset

export function koinlyCsv(report: Report): string {
  const lines: Line[] = []
  const byTx = groupBy(report.rows, (r) => `${r.wallet}|${r.chain}|${r.tx}`)
  for (const rows of byTx.values()) {
    const fee = rows.find((r) => r.feeAmount)
    let feeUsed = false
    const take = () => {
      if (!fee || feeUsed) return [null, null] as const
      feeUsed = true
      return [fee.feeAmount, fee.feeSymbol] as const
    }
    const desc = (r: Row) => [r.venue, r.market, r.type].filter(Boolean).join(' · ')
    const outs = rows.filter((r) => r.type === 'swap_out')
    const ins = rows.filter((r) => r.type === 'swap_in')
    const paired = outs.length === 1 && ins.length === 1
    for (const r of rows) {
      const d = DIRECTION[r.type]
      if (!d || !r.amount) continue
      if (paired && r.type === 'swap_in') continue
      // a standalone network-fee row: the fee is its amount
      const feeOnly = r.type === 'fee' && !r.flags.includes('jito_tip')
      if (paired && r.type === 'swap_out') {
        const i = ins[0]!
        const [fa, fc] = take()
        lines.push([date(r.time), r.amount, cur(r), i.amount, cur(i), fa, fc, fmtNum(r.value ?? i.value), r.currency, '', 'swap', r.tx])
        continue
      }
      // the collateral seized, sold for the debt it cleared
      const debt = rows.filter((x) => x.type === 'liquidation_repay')
      if (r.type === 'liquidation' && debt.length === 1 && rows.filter((x) => x.type === 'liquidation').length === 1) {
        const d = debt[0]!
        const [fa, fc] = take()
        lines.push([date(r.time), r.amount, cur(r), d.amount, cur(d), fa, fc, fmtNum(d.value ?? r.value), r.currency, '', desc(r), r.tx])
        continue
      }
      const [fa, fc] = feeOnly ? (feeUsed = true, [null, null]) : take()
      lines.push([
        date(r.time),
        d.dir === 'sent' ? r.amount : null,
        d.dir === 'sent' ? cur(r) : null,
        d.dir === 'received' ? r.amount : null,
        d.dir === 'received' ? cur(r) : null,
        fa,
        fc,
        fmtNum(r.value),
        r.currency,
        d.label,
        desc(r),
        r.tx,
      ])
    }
    // a fee whose transaction gave no Koinly line (rent-only setup): a cost of its own
    if (fee && !feeUsed && fee.feeAmount)
      lines.push([date(fee.time), fee.feeAmount, fee.feeSymbol, null, null, null, null, fmtNum(fee.feeValue), fee.currency, 'cost', `${fee.venue} · network fee`, fee.tx])
  }
  return toCsv(KOINLY_COLUMNS, lines)
}
