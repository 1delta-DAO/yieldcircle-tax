import { canonicalAsset } from './chains.js'
import type { IndexEvent, TxDetail } from './types.js'

/** How each index kind moves the wallet's own token balance. */
export const WALLET_EFFECT: Record<string, 1 | -1 | 0> = {
  deposit: -1,
  withdraw: 1,
  borrow: 1,
  repay: -1,
  redeemed: 1,
  claim: 1,
  // seized from the position, not from the wallet
  liquidated: 0,
}

/** The flows whose amount is the point of the row: a zero from the index is a hole, not a fact. */
const AMOUNT_KINDS = new Set(['deposit', 'withdraw', 'borrow', 'repay'])

/** An index event that carries no amount where one is due. */
export const lacksAmount = (e: IndexEvent) => AMOUNT_KINDS.has(e.kind) && !!e.asset && BigInt(e.amountRaw) === 0n

/**
 * Fills the amount of events the index booked with 0, from the transaction: the wallet's balance
 * change in that asset, less what the transaction's other events explain. Writes `amountRaw` (and
 * clears the index's USD value, which was computed on 0). Returns what it filled, what the chain
 * confirms as a real zero, and what it could not settle (two holes in one asset, or a change that
 * runs the wrong way), which stays 0.
 */
export function fillAmounts(detail: Pick<TxDetail, 'chain' | 'deltas'>, events: IndexEvent[]): { filled: Set<IndexEvent>; open: Set<IndexEvent> } {
  const filled = new Set<IndexEvent>()
  const open = new Set<IndexEvent>()
  const holes = events.filter(lacksAmount)
  if (!holes.length) return { filled, open }
  const c = detail.chain
  const rest = new Map<string, bigint>()
  for (const d of detail.deltas) {
    const a = canonicalAsset(c, d.asset)
    rest.set(a, (rest.get(a) ?? 0n) + d.raw)
  }
  for (const e of events) {
    const eff = WALLET_EFFECT[e.kind] ?? 0
    if (!eff || !e.asset) continue
    const a = canonicalAsset(c, e.asset)
    rest.set(a, (rest.get(a) ?? 0n) - BigInt(eff) * BigInt(e.amountRaw))
  }
  for (const e of holes) {
    const a = canonicalAsset(c, e.asset)
    const left = rest.get(a) ?? 0n
    if (left === 0n) continue // nothing moved: the zero is what happened
    const signed = left * BigInt(WALLET_EFFECT[e.kind]!)
    if (signed < 0n || holes.filter((h) => canonicalAsset(c, h.asset) === a).length > 1) {
      open.add(e)
      continue
    }
    e.amountRaw = signed.toString()
    e.amountUsd = null
    filled.add(e)
  }
  return { filled, open }
}

export interface SwapLeg {
  asset: string
  raw: bigint
  type: 'swap_out' | 'swap_in'
  /** one-sided: something moved that neither the index nor a swap explains */
  unmatched: boolean
}

/**
 * Swap legs (plan § M3): the wallet's balance changes minus what the index's events for the
 * transaction explain. A negative remainder is a `swap_out`, a positive one a `swap_in`. If the
 * remainder only goes one way (a share token minted, a transfer), each leg is flagged as unmatched.
 */
export function swapLegs(detail: Pick<TxDetail, 'chain' | 'deltas'>, events: IndexEvent[]): SwapLeg[] {
  const c = detail.chain
  const rest = new Map<string, bigint>()
  for (const d of detail.deltas) {
    const a = canonicalAsset(c, d.asset)
    rest.set(a, (rest.get(a) ?? 0n) + d.raw)
  }
  for (const e of events) {
    const eff = WALLET_EFFECT[e.kind] ?? 0
    if (!eff || !e.asset) continue
    const a = canonicalAsset(c, e.asset)
    rest.set(a, (rest.get(a) ?? 0n) - BigInt(eff) * BigInt(e.amountRaw))
  }
  const legs = [...rest].filter(([, v]) => v !== 0n)
  const hasOut = legs.some(([, v]) => v < 0n)
  const hasIn = legs.some(([, v]) => v > 0n)
  return legs
    .map(([asset, raw]) => ({
      asset,
      raw,
      type: raw < 0n ? ('swap_out' as const) : ('swap_in' as const),
      unmatched: !(hasOut && hasIn),
    }))
    .sort((a, b) => (a.type === b.type ? (a.asset < b.asset ? -1 : 1) : a.type === 'swap_out' ? -1 : 1))
}
